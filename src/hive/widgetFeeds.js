import { useSyncExternalStore } from 'react';
import { callApi } from '@/data/api';
import { USER_CHANGED, supabase } from './account';
import { BRAIN_PING } from './brainData';
import { iso, startOf } from '@/lib/dates';
import { addDays } from './calendarModel';
import { claudeNotes } from './workshopModel';
import { sensorRows } from './widgetModel';

/*
 * The data behind the Calendar, Tasks, Notes and Workbench widgets.
 *
 * One feed per source, shared by every widget that reads it (so a stack of
 * three Tasks widgets asks once), refreshed while any of them is on screen:
 * every minute, when the app comes back to the front, when the signed-in
 * person changes, and (Workbench) when Brain pings. A feed is
 * { loading, error, signedIn, ...data }. Nothing is stored on the device.
 */
function makeFeed(load, { every = 60_000, pings = [] } = {}) {
  let state = { loading: true };
  let users = 0, timer = null, running = false;
  const subs = new Set();
  const set = (next) => { state = next; subs.forEach((f) => f()); };
  const refresh = async () => {
    if (running) return;
    running = true;
    try {
      const r = await load();
      set(r.ok ? { loading: false, ready: true, ...r.data } : { ...(state.ready ? state : {}), loading: false, error: r.error, signedIn: r.signedIn });
    } catch { set({ ...state, loading: false, error: state.ready ? undefined : 'Couldn’t load.' }); } finally { running = false; }
  };
  const onShow = () => { if (document.visibilityState !== 'hidden') refresh(); };
  const start = () => {
    refresh();
    timer = setInterval(onShow, every);
    document.addEventListener('visibilitychange', onShow);
    [USER_CHANGED, ...pings].forEach((e) => window.addEventListener(e, refresh));
  };
  const stop = () => {
    clearInterval(timer);
    document.removeEventListener('visibilitychange', onShow);
    [USER_CHANGED, ...pings].forEach((e) => window.removeEventListener(e, refresh));
  };
  const subscribe = (f) => {
    subs.add(f);
    if (++users === 1) start();
    return () => { subs.delete(f); if (--users === 0) stop(); };
  };
  // A different person must never see the last person's things.
  if (typeof window !== 'undefined') window.addEventListener(USER_CHANGED, () => { if (!users) state = { loading: true }; });
  const useIt = () => {
    const s = useSyncExternalStore(subscribe, () => state, () => state);
    return s;
  };
  return { use: useIt, refresh, patch: (fn) => set(fn(state)) };
}

/** An /api call as a feed result: ok, or why not (signed out, or a screen rather than a person). */
async function api(path, pick) {
  const r = await callApi(path);
  if (r.ok) return { ok: true, data: pick(r.data) };
  const error = !r.signedIn ? 'Sign in to Hive to see this.'
    : r.status === 403 ? 'This is only on your own signed-in Hive, not a shared screen.'
      : r.data?.error || 'Couldn’t load. It will try again.';
  return { ok: false, error, signedIn: r.signedIn };
}

export const tasksFeed = makeFeed(() => api('/api/tasks?household=1', (d) => ({ tasks: d.tasks || [], accounts: d.accounts || [] })));
export const notesFeed = makeFeed(() => api('/api/notes', (d) => ({ notes: d.notes || [] })), { every: 90_000 });
export const calendarFeed = makeFeed(() => {
  const from = iso(startOf(new Date())), to = iso(addDays(new Date(), 8));
  return api(`/api/calendar?from=${from}&to=${to}&household=1`, (d) => ({ events: d.events || [], problems: d.problems || [] }));
}, { every: 120_000 });
export const workbenchFeed = makeFeed(async () => {
  try {
    const sb = await supabase();
    const { data, error } = await sb.schema('brain').from('knowledge').select('id,subject,body,status,created_at')
      .in('subject', ['claude.thinking', 'claude.spend', 'claude.stream']).neq('status', 'superseded').order('created_at', { ascending: false }).limit(12);
    if (error) throw error;
    const n = claudeNotes(data || []);
    return { ok: true, data: { thinking: n.thinking, spend: n.spend, stream: n.stream } };
  } catch { return { ok: false, error: 'Sign in to Hive to see this.', signedIn: false }; }
}, { every: 60_000, pings: [BRAIN_PING] });

/** House Sensors: the latest snapshot and each sensor's settings, read as the signed-in person (row security shows members the house). */
export const sensorsFeed = makeFeed(async () => {
  try {
    const sb = await supabase();
    const pool = sb.schema('pool');
    const site = await pool.from('sites').select('household_id').limit(1).maybeSingle();
    if (site.error || !site.data) return { ok: false, error: 'House Sensors isn’t set up for you.', signedIn: true };
    const hid = site.data.household_id;
    const [live, cfg] = await Promise.all([
      pool.from('state').select('data').eq('household_id', hid).eq('key', 'live').maybeSingle(),
      pool.from('sensors').select('id,data').eq('household_id', hid),
    ]);
    if (live.error || cfg.error) throw live.error || cfg.error;
    const config = Object.fromEntries((cfg.data || []).map((r) => [r.id, r.data || {}]));
    return { ok: true, data: { sensors: sensorRows(live.data?.data ?? null, config) } };
  } catch { return { ok: false, error: 'Sign in to Hive to see this.', signedIn: false }; }
}, { every: 60_000 });

export const useSensorsFeed = sensorsFeed.use;
export const useTasksFeed = tasksFeed.use;
export const useNotesFeed = notesFeed.use;
export const useCalendarFeed = calendarFeed.use;
export const useWorkbenchFeed = workbenchFeed.use;
