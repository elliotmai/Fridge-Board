import { useEffect, useState } from 'react';
import { supabase } from './account';
import { BRAIN_CLEARED, pages, eventPages, stampedNodes } from './brainData';
import { waitingCount, foldWaiting, needsYou, readableTitles, MOON } from './brainModel';

/**
 * The number on the Brain app's icon: the work waiting on this person plus
 * the messages sent to them they haven't read. Light enough for the home
 * screen (only their own work's rows), and kept current: any change to
 * the brain's events, nodes or messages counts again, as does coming back
 * into view and every minute in view. After the first read a look fetches
 * only what changed since the last one (a full read again every 15 minutes).
 */
const DAYS = 4; // every event this recent; older What's Next lines are read on their own (asks never expire)
const ASK_DAYS = 60;
const FULL_MS = 15 * 60_000; // read everything again this often, as a safety net under the changes
const SLACK_MS = 120_000;    // each look reaches this far back past the last, for clock skew
const COLS = 'id,node_id,at,type,next_owner,next_line';
const NODE_COLS = 'id,kind,parent_id,owner_id,status,attrs,last_seen_at';
const must = ({ data, error }) => { if (error) throw error; return data; };

/**
 * What the last look found, for the home screen's Needs you widget: { count, items }
 * where items are the asks waiting on this person (newest first). Published
 * here so the widget reads the look Hive already makes and asks nothing more.
 */
let asksNow = null;
const askListeners = new Set();
export const getAsks = () => asksNow;
export const subscribeAsks = (f) => { askListeners.add(f); return () => askListeners.delete(f); };
const publishAsks = (v) => { asksNow = v; askListeners.forEach((f) => f()); };

/** What the last look held, per person: { nodes, events, at }. */
let held = null;

/** Everything the count works from: the person's work and the last days of events. */
async function readAll(b, me) {
  const since = new Date(Date.now() - DAYS * 86_400_000).toISOString();
  const asks = new Date(Date.now() - ASK_DAYS * 86_400_000).toISOString();
  const [nodes, recent, owned] = await Promise.all([
    pages(() => b.from('nodes').select(NODE_COLS).eq('owner_id', me).in('kind', [...MOON]).gte('last_seen_at', asks).order('id'), 3),
    // Every kind of event lately: a chat reporting again, or the person's own prompt, clears what it asked.
    eventPages(() => b.from('events').select(COLS).gte('at', since), 4),
    // And every What's Next further back, so an old ask stays counted until it's answered or done.
    eventPages(() => b.from('events').select(COLS).not('next_owner', 'is', null).gte('at', asks), 3),
  ]);
  return { nodes, events: [...recent, ...owned] };
}

/**
 * Only what changed since the last look (its time minus a little slack): new
 * events, the person's work that moved, and work marked Done or put on hold
 * (those change only attrs). Null when too much changed to trust a short read.
 */
async function readChanges(b, me, sinceMs) {
  const since = new Date(sinceMs - SLACK_MS).toISOString();
  const mine = (q) => q.eq('owner_id', me).in('kind', [...MOON]);
  const [nodes, events, stamped] = await Promise.all([
    mine(b.from('nodes').select(NODE_COLS)).gte('last_seen_at', since).limit(500).then(must),
    b.from('events').select(COLS).gte('at', since).order('at', { ascending: false }).limit(1000).then(must),
    stampedNodes(b, NODE_COLS, since, mine),
  ]);
  if (events.length >= 1000 || nodes.length >= 500) return null;
  return { nodes: [...nodes, ...stamped], events };
}

async function count(me) {
  const sb = await supabase();
  const b = sb.schema('brain');
  const unread = b.from('messages').select('id,to_user,read_at').eq('to_user', me).is('read_at', null).limit(100);
  try {
    const started = Date.now();
    let add = null;
    if (held?.me === me && started - held.full < FULL_MS) add = await readChanges(b, me, held.at);
    if (add) held = { ...held, ...foldWaiting(held, add, started), at: started };
    else held = { me, ...foldWaiting(null, await readAll(b, me), started), at: started, full: started };
  } catch { held = null; return null; }
  const nodes = [...held.nodes.values()], events = [...held.events.values()], messages = (await unread).data ?? [];
  try {
    const items = needsYou(readableTitles(nodes, events), events, me).map((i) => ({ id: i.node.id, title: i.node.title || 'Claude session', line: i.line, at: i.at, stale: i.stale }));
    publishAsks({ items, messages: messages.length });
  } catch { /* the count still works */ }
  return waitingCount(nodes, events, messages, me);
}

export function useBrainBadge(me) {
  const [n, setN] = useState(0);
  useEffect(() => {
    if (!me) { setN(0); publishAsks(null); return undefined; }
    let alive = true;
    let sbRef = null;
    let channel = null;
    let soon = null;
    const again = () => count(me).then((c) => { if (alive && c != null) setN(c); }).catch(() => {});
    // Busy days bring an event every few seconds from every session: count at most every 3 seconds
    // (a look reads only what changed, so it is light).
    const later = () => { if (!soon) soon = setTimeout(() => { soon = null; again(); }, 3_000); };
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
