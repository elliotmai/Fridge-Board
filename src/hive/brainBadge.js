import { useEffect, useState } from 'react';
import { supabase } from './account';
import { BRAIN_CLEARED } from './brainData';
import { waitingCount, MOON } from './brainModel';

/**
 * The number on the Brain app's icon: the work waiting on this person plus
 * the messages sent to them they haven't read. Light enough for the home
 * screen (only their own work's rows), and kept current: any change to
 * the brain's events, nodes or messages counts again, as does coming back
 * into view and every minute in view.
 */
const DAYS = 4; // every event this recent; older What's Next lines are read on their own (asks never expire)
const ASK_DAYS = 60;

async function count(me) {
  const sb = await supabase();
  const b = sb.schema('brain');
  const since = new Date(Date.now() - DAYS * 86_400_000).toISOString();
  const asks = new Date(Date.now() - ASK_DAYS * 86_400_000).toISOString();
  const cols = 'id,node_id,at,type,next_owner,next_line';
  const [nodes, recent, owned, unread] = await Promise.all([
    b.from('nodes').select('id,kind,parent_id,owner_id,status,attrs,last_seen_at').eq('owner_id', me).in('kind', [...MOON]).gte('last_seen_at', asks).limit(2000),
    // Every kind of event lately: a chat reporting again, or the person's own prompt, clears what it asked.
    b.from('events').select(cols).gte('at', since).order('at', { ascending: false }).limit(4000),
    // And every What's Next further back, so an old ask stays counted until it's answered or done.
    b.from('events').select(cols).not('next_owner', 'is', null).gte('at', asks).order('at', { ascending: false }).limit(4000),
    b.from('messages').select('id,to_user,read_at').eq('to_user', me).is('read_at', null).limit(100),
  ]);
  if (nodes.error || recent.error || owned.error) return null;
  const seen = new Set();
  const events = [...(recent.data ?? []), ...(owned.data ?? [])].filter((e) => !seen.has(e.id) && seen.add(e.id));
  return waitingCount(nodes.data ?? [], events, unread.data ?? [], me);
}

export function useBrainBadge(me) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!me) { setN(0); return undefined; }
    let alive = true;
    let sbRef = null;
    let channel = null;
    let soon = null;
    const again = () => count(me).then((c) => { if (alive && c != null) setN(c); }).catch(() => {});
    // Busy days bring an event every few seconds from every session: count at most every 10 seconds.
    const later = () => { if (!soon) soon = setTimeout(() => { soon = null; again(); }, 10_000); };
    again();
    supabase().then((sb) => {
      if (!alive) return;
      sbRef = sb;
      channel = sb.channel(`brain-badge-${Math.random().toString(36).slice(2)}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'brain', table: 'events' }, later)
        .on('postgres_changes', { event: '*', schema: 'brain', table: 'nodes' }, later)
        .on('postgres_changes', { event: '*', schema: 'brain', table: 'messages' }, later)
        .subscribe();
    }).catch(() => {});
    const onShow = () => { if (document.visibilityState !== 'hidden') again(); };
    const poll = setInterval(onShow, 60_000);
    document.addEventListener('visibilitychange', onShow);
    window.addEventListener('online', onShow);
    window.addEventListener(BRAIN_CLEARED, again); // Done on Brain: count again now, not in 10 seconds
    return () => {
      window.removeEventListener(BRAIN_CLEARED, again);
      alive = false; clearTimeout(soon); clearInterval(poll);
      document.removeEventListener('visibilitychange', onShow);
      window.removeEventListener('online', onShow);
      if (channel && sbRef) sbRef.removeChannel(channel);
    };
  }, [me]);
  return n;
}
