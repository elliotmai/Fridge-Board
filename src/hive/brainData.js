import { useEffect, useRef, useState } from 'react';
import { supabase } from './account';

/**
 * Hive Brain's rows, read as the signed-in person: row-level security means
 * each person sees their own work, their household's, and nothing private
 * to anyone else. New events and node changes arrive live.
 */

const must = ({ data, error }) => { if (error) throw error; return data; };
const NODE_COLS = 'id,key,kind,title,parent_id,owner_id,status,visibility,attrs,first_seen_at,last_seen_at';
const EVENT_COLS = 'id,node_id,to_node_id,at,type,summary,next_owner,next_line,tokens,cost_usd,private';
const KNOW_COLS = 'id,node_id,subject,title,body,source_url,status,superseded_by,verified_at,created_at,visibility';
const DAYS = 14;

export async function loadBrain() {
  const sb = await supabase();
  const b = sb.schema('brain');
  const since = new Date(Date.now() - DAYS * 86_400_000).toISOString();
  const [nodes, events, knowledge, edges] = await Promise.all([
    b.from('nodes').select(NODE_COLS).order('last_seen_at', { ascending: false }).limit(2000).then(must),
    b.from('events').select(EVENT_COLS).gte('at', since).order('at', { ascending: false }).limit(5000).then(must),
    b.from('knowledge').select(KNOW_COLS).order('created_at', { ascending: false }).limit(2000).then(must),
    b.from('edges').select('src,dst,rel').limit(5000).then(must),
  ]);
  return { nodes, events, knowledge, edges };
}

/** Search what the brain knows (current facts first). */
export async function searchBrain(q) {
  const sb = await supabase();
  return must(await sb.schema('brain').rpc('search', { q, max_rows: 50 }));
}

/** Mark a fact as disputed: it stays, flagged, until someone corrects it. */
export async function disputeFact(id) {
  const sb = await supabase();
  must(await sb.schema('brain').rpc('dispute', { kid: id }));
}

/**
 * The brain, kept current: loads once, then folds in realtime changes.
 * `fresh` holds the ids of events that arrived live, for the solar view's
 * firings. Returns { data, error, loading, reload, fresh }.
 */
export function useBrain(enabled = true) {
  const [data, setData] = useState(null);
  const [error, setError] = useState(null);
  const [fresh, setFresh] = useState([]);
  const [tick, setTick] = useState(0);
  const alive = useRef(true);

  useEffect(() => {
    if (!enabled) return undefined;
    alive.current = true;
    let channel = null;
    let sbRef = null;
    loadBrain().then((d) => { if (alive.current) { setData(d); setError(null); } }).catch((e) => alive.current && setError(e));
    supabase().then((sb) => {
      if (!alive.current) return;
      sbRef = sb;
      channel = sb.channel(`brain-${Math.random().toString(36).slice(2)}`)
        .on('postgres_changes', { event: 'INSERT', schema: 'brain', table: 'events' }, ({ new: e }) => {
          setData((d) => (d ? { ...d, events: [e, ...d.events.filter((x) => x.id !== e.id)] } : d));
          setFresh((f) => [...f.slice(-40), { ...e, seenAt: Date.now() }]);
        })
        .on('postgres_changes', { event: '*', schema: 'brain', table: 'nodes' }, ({ new: n, old }) => {
          setData((d) => {
            if (!d) return d;
            if (!n?.id) return { ...d, nodes: d.nodes.filter((x) => x.id !== old?.id) };
            const has = d.nodes.some((x) => x.id === n.id);
            return { ...d, nodes: has ? d.nodes.map((x) => (x.id === n.id ? { ...x, ...n } : x)) : [n, ...d.nodes] };
          });
        })
        .subscribe();
    }).catch(() => {});
    return () => { alive.current = false; if (channel && sbRef) sbRef.removeChannel(channel); };
  }, [enabled, tick]);

  return { data, error, loading: enabled && !data && !error, reload: () => setTick((t) => t + 1), fresh };
}

const MSG_COLS = 'id,from_user,to_user,from_node,reply_to,body,created_at,read_at';

/**
 * Messages between household members' Claudes, for the signed-in person:
 * only the ones they sent or were sent (row-level security). New ones arrive
 * live. Until the database has messages, `ready` stays false and nothing
 * else breaks. Returns { ready, messages, mates, send, markRead }.
 */
export function useMessages(enabled = true) {
  const [state, setState] = useState({ ready: false, messages: [], mates: [] });
  useEffect(() => {
    if (!enabled) return undefined;
    let alive = true;
    let channel = null;
    let sbRef = null;
    (async () => {
      const sb = await supabase();
      const b = sb.schema('brain');
      const [msgs, mates] = await Promise.all([
        b.from('messages').select(MSG_COLS).order('created_at', { ascending: false }).limit(100),
        b.rpc('housemates'),
      ]);
      if (!alive || msgs.error) return;
      setState({ ready: true, messages: msgs.data ?? [], mates: mates.data ?? [] });
      sbRef = sb;
      channel = sb.channel(`brain-msg-${Math.random().toString(36).slice(2)}`)
        .on('postgres_changes', { event: '*', schema: 'brain', table: 'messages' }, ({ new: m, old }) => {
          setState((s) => {
            if (!m?.id) return { ...s, messages: s.messages.filter((x) => x.id !== old?.id) };
            const has = s.messages.some((x) => x.id === m.id);
            return { ...s, messages: has ? s.messages.map((x) => (x.id === m.id ? { ...x, ...m } : x)) : [m, ...s.messages] };
          });
        })
        .subscribe();
    })().catch(() => {});
    return () => { alive = false; if (channel && sbRef) sbRef.removeChannel(channel); };
  }, [enabled]);

  const send = async (to, body, replyTo = null) => {
    const sb = await supabase();
    const out = must(await sb.schema('brain').rpc('message', { who: to, body, reply: replyTo }));
    return out;
  };
  const markRead = async (ids) => {
    if (!ids.length) return;
    const sb = await supabase();
    must(await sb.schema('brain').rpc('mark_read', { ids }));
    const at = new Date().toISOString();
    setState((s) => ({ ...s, messages: s.messages.map((m) => (ids.includes(m.id) && !m.read_at ? { ...m, read_at: at } : m)) }));
  };
  return { ...state, send, markRead };
}
