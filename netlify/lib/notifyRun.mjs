/*
 * The work behind netlify/functions/notify-run.mjs, every two minutes:
 *
 *   1. App events → notifications. Database triggers note what happened in
 *      an app (notify.events; supabase/migrations/20261202020000_notify_center.sql):
 *        wander     a trip or one of its events changed, a new poll, someone
 *                   added you to a trip                      → the trip's travelers
 *        den        your partner answered today's question  → the other partner
 *        sidequest  a friend invited you to a game          → that friend
 *        kitchenhub someone added to the shopping list      → the rest of the household
 *        pool       a sensor went offline                   → the pool's household
 *      Several of the same kind for one person in one run become one
 *      notification ("Eli added milk, eggs and 2 more to the shopping list").
 *   2. Held notifications that are due (the 9 AM batch, quiet hours ending),
 *      one per person.
 *   3. Once a morning, just before the batch: LearnLeaf work due tomorrow,
 *      today or overdue, and a freeze warning for the pool. Both join the batch.
 *
 * Notification text says what happened and who did it, never what someone
 * wrote: a Den answer's text never leaves Our Den.
 */
import { notify } from './notify.mjs';
import { combine, dayIn, nextDigest, rpc, wall } from './notifyCenter.mjs';
import { adminRead, householdMembers } from './household.mjs';
import { asUser, passHeader } from './hiveUser.mjs';
import { env, getJson, urls } from './shared.mjs';

export const SITES = {
  hive: () => env('URL', 'https://hive.flyingdoublemranch.com').replace(/\/$/, ''),
  wander: () => env('WANDER_URL', 'https://wander.flyingdoublemranch.com'),
  den: () => urls.ourden(),
  sidequest: () => env('SIDEQUEST_URL', 'https://sidequest.flyingdoublemranch.com'),
  kitchen: () => env('KITCHEN_APP_URL', 'https://kitchen.flyingdoublemranch.com'),
  pool: () => env('POOL_URL', 'https://pool.flyingdoublemranch.com'),
  learnleaf: () => urls.learnleaf(),
};

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const lowerFirst = (s) => (s ? s[0].toLowerCase() + s.slice(1) : s);
const list = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/* ------------------------------------------------------- 1. app events -- */

/**
 * The people an event is for, and what each should read. Returns items
 * { to, app, group, title, line, click, tags, priority?, merge? } where `group`
 * keys what may be merged for one person in one run.
 */
export async function itemsFor(ev, look) {
  const r = ev.ref || {};
  const not = (uid) => uid && uid !== ev.actor;
  if (ev.app === 'wander' && r.trip_id) {
    const trip = await look.trip(r.trip_id);
    const name = trip?.name || 'Your trip';
    const click = `${SITES.wander()}/trips/${encodeURIComponent(r.trip_id)}`;
    if (ev.kind === 'added') {
      if (!UUID.test(String(r.user_id))) return [];
      const who = ev.actor ? await look.name(ev.actor) : 'Someone';
      return [{ to: r.user_id, app: 'wander', group: `added:${r.trip_id}`, title: name, line: `${who} added you to ${name}`, click, tags: ['airplane'] }];
    }
    if (ev.kind === 'activity') {
      const who = r.actor_name || (ev.actor ? await look.name(ev.actor) : 'Someone');
      const line = r.entity === 'poll' ? `${who} started a poll: ${lowerFirst(r.summary || 'vote in Wander')}` : `${who} ${lowerFirst(r.summary || 'changed the trip')}`;
      return (trip?.members || []).filter(not).map((to) => ({ to, app: 'wander', group: `trip:${r.trip_id}`, title: name, line, click, tags: ['airplane'] }));
    }
  }
  if (ev.app === 'den' && ev.kind === 'answered' && r.couple_id) {
    const who = await look.name(ev.actor);
    return (await look.partners(r.couple_id)).filter(not).map((to) => ({
      to, app: 'den', group: `answered:${r.day}`, title: 'Our Den', line: `${who} answered today’s question. Answer yours to see it.`,
      click: `${SITES.den()}/`, tags: ['speech_balloon'],
    }));
  }
  if (ev.app === 'sidequest' && ev.kind === 'invite' && UUID.test(String(r.to))) {
    const who = r.from_name || 'A friend';
    return [{
      to: r.to, app: 'sidequest', group: `invite:${r.code}`, title: 'Side Quest', line: `${who} invited you to a game${r.pack ? ` (${r.pack})` : ''}`,
      click: `${SITES.sidequest()}/join/${encodeURIComponent(r.code || '')}`, tags: ['game_die'],
    }];
  }
  if (ev.app === 'kitchenhub' && ev.kind === 'shopping' && r.household_id) {
    const who = await look.name(ev.actor);
    return (await look.household(r.household_id)).filter(not).map((to) => ({
      to, app: 'kitchenhub', group: `shopping:${ev.actor}`, title: 'Shopping list', line: r.name || 'something',
      merge: (names) => `${who} added ${names.length > 4 ? `${names.slice(0, 3).join(', ')} and ${names.length - 3} more` : list(names)} to the shopping list`,
      click: `${SITES.kitchen()}/shopping-list`, tags: ['shopping_cart'],
    }));
  }
  if (ev.app === 'pool' && ev.kind === 'offline' && r.household_id) {
    return (await look.household(r.household_id)).map((to) => ({
      to, app: 'pool', group: 'offline', title: 'Pool', line: r.name || 'A sensor', priority: 4,
      merge: (names) => `${list(names)} ${names.length > 1 ? 'have' : 'has'} gone quiet for 20 minutes. Check the sensors and the Pi.`,
      click: `${SITES.pool()}/`, tags: ['warning'],
    }));
  }
  return [];
}

/** Items for one person and group → one notification. */
export function mergeItems(items) {
  const first = items[0];
  const lines = [...new Set(items.map((i) => i.line))];
  let message;
  if (first.merge) message = first.merge(lines);
  else if (lines.length === 1) message = lines[0];
  else message = `${lines.slice(0, 5).map((l) => `• ${l}`).join('\n')}${lines.length > 5 ? `\n…and ${lines.length - 5} more` : ''}`;
  return { title: first.title, message, click: first.click, tags: first.tags, app: first.app, ...(first.priority ? { priority: first.priority } : {}) };
}

function lookups() {
  const names = new Map(), homes = new Map(), trips = new Map(), dens = new Map();
  const memo = (m, k, fn) => (m.has(k) ? m.get(k) : (m.set(k, fn().catch(() => null)), m.get(k)));
  return {
    name: (uid) => memo(names, uid, async () => {
      if (!UUID.test(String(uid))) return 'Someone';
      const [p] = await adminRead(`profiles?select=display_name,email&id=eq.${uid}`, 'core');
      return p?.display_name?.trim() || p?.email?.split('@')[0] || 'Someone';
    }).then((x) => x || 'Someone'),
    household: (hid) => memo(homes, hid, async () => (await householdMembers(hid)).map((m) => m.id)).then((x) => x || []),
    trip: (id) => memo(trips, id, () => rpc('notify_trip', { trip: id })),
    partners: (id) => memo(dens, id, () => rpc('notify_den_partners', { couple: id })).then((x) => x || []),
  };
}

export async function runEvents({ take = (n) => rpc('notify_take_events', { max_: n }), look = lookups(), send = notify } = {}) {
  const events = (await take(200)) || [];
  if (!events.length) return { events: 0, sent: 0 };
  const groups = new Map();
  for (const ev of events) {
    let items = [];
    try { items = await itemsFor(ev, look); } catch (e) { console.warn('[notify-run] an event was skipped:', e.message); }
    for (const it of items) {
      const k = `${it.to}|${it.app}|${it.group}`;
      if (!groups.has(k)) groups.set(k, []);
      groups.get(k).push(it);
    }
  }
  let sent = 0;
  for (const items of groups.values()) {
    try {
      const out = await send({ user: items[0].to }, mergeItems(items));
      sent += out.sent + out.queued;
    } catch (e) { console.warn('[notify-run] could not notify:', e.message); }
  }
  return { events: events.length, sent };
}

/* ------------------------------------------------- 2. held, now due -- */

export async function runDue({ take = (n) => rpc('notify_take_due', { max_: n }), publishTo = sendNow } = {}) {
  const due = (await take(500)) || [];
  const byPerson = new Map();
  for (const row of due) {
    if (!byPerson.has(row.user_id)) byPerson.set(row.user_id, []);
    byPerson.get(row.user_id).push(row);
  }
  let sent = 0;
  for (const [uid, rows] of byPerson) {
    const note = combine(rows.map((r) => r.note), { hive: SITES.hive(), morning: rows.some((r) => r.reason === 'digest') });
    try { sent += (await publishTo(uid, note)).sent; } catch (e) { console.warn('[notify-run] a held notification failed:', e.message); }
  }
  return { due: due.length, people: byPerson.size, sent };
}

/** Straight to the phone: it already waited for its time, and its app was checked when it was held. */
const sendNow = (uid, note) => notify({ user: uid }, note, { prefs: async (ids) => Object.fromEntries(ids.map((id) => [id, { apps_off: [], quiet_start: null, quiet_end: null }])) });

/* --------------------------------------------- 3. the morning checks -- */

const HOME_TZ = () => env('HOME_TZ', 'America/Chicago');

/** True in the few minutes before the 9:10 batch on the farm's clock, once a day per job. */
export async function morningSlot(job, now, { once = (j, d) => rpc('notify_once', { job_: j, day_: d }) } = {}) {
  const tz = HOME_TZ();
  const w = wall(now, tz);
  const minutes = w.h * 60 + w.mi;
  if (minutes < 8 * 60 + 45 || minutes > 9 * 60 + 6) return false;
  return Boolean(await once(job, dayIn(now, tz)));
}

/** LearnLeaf: what is due tomorrow, today, or overdue, for everyone with a LearnLeaf account. */
export function learnleafNote(s) {
  const today = s?.today;
  if (!today) return null;
  const tomorrow = new Date(Date.UTC(+today.slice(0, 4), +today.slice(5, 7) - 1, +today.slice(8, 10) + 1)).toISOString().slice(0, 10);
  const names = (ts) => ts.map((t) => t.taskName || 'A task');
  const overdue = s.overdue || [], dueToday = s.dueToday || [], dueTomorrow = (s.upcoming || []).filter((t) => t.taskDueDate === tomorrow);
  const parts = [];
  if (overdue.length) parts.push(`Overdue: ${overdue.length > 3 ? `${overdue.length} tasks` : list(names(overdue))}`);
  if (dueToday.length) parts.push(`Due today: ${dueToday.length > 3 ? `${dueToday.length} tasks` : list(names(dueToday))}`);
  if (dueTomorrow.length) parts.push(`Due tomorrow: ${dueTomorrow.length > 3 ? `${dueTomorrow.length} tasks` : list(names(dueTomorrow))}`);
  if (!parts.length) return null;
  return { title: 'LearnLeaf', message: parts.join('\n'), click: `${SITES.learnleaf()}/`, tags: ['books'], app: 'learnleaf', digest: true };
}

export async function runLearnleaf({ people = () => rpc('notify_people', {}), fetchSummary, send = notify } = {}) {
  const everyone = [...new Map(((await people()) || []).filter((p) => p.email).map((p) => [p.user_id, p])).values()];
  const summary = fetchSummary || ((p) => getJson(`${urls.learnleaf()}/api/summary`, {
    headers: passHeader({ uid: p.user_id, email: p.email, email_verified: true, name: p.name }, 'learnleaf'),
  }, 12000));
  let sent = 0;
  for (const p of everyone) {
    let s;
    try { s = await summary(p); } catch { continue; } // no LearnLeaf account, or it's down: nothing to say
    const note = learnleafNote(s);
    if (!note) continue;
    try { const out = await send({ user: p.user_id }, note); sent += out.queued + out.sent; } catch (e) { console.warn('[notify-run] learnleaf:', e.message); }
  }
  return { people: everyone.length, sent };
}

/** Pool: freeze tonight, from the farm's forecast. */
export async function homePlace() {
  try {
    const r = await asUser(null, 'galaxyfarm', 'GALAXYFARM_TOKEN', (headers) => getJson(`${urls.galaxyfarm()}/api/board/v1`, { headers }));
    const p = r?.property;
    if (Number.isFinite(p?.lat) && Number.isFinite(p?.lon)) return { lat: p.lat, lon: p.lon, tz: p.timezone || HOME_TZ() };
  } catch { /* fall back to the env */ }
  const lat = parseFloat(env('HOME_LAT')), lon = parseFloat(env('HOME_LON'));
  return Number.isFinite(lat) && Number.isFinite(lon) ? { lat, lon, tz: HOME_TZ() } : null;
}

export const FREEZE_F = 32;

/** The lowest temperature in the next 24 hours (°F), or null. */
export async function lowNext24(place, { get = getJson } = {}) {
  const q = new URLSearchParams({ latitude: place.lat, longitude: place.lon, hourly: 'temperature_2m', temperature_unit: 'fahrenheit', timezone: 'UTC', forecast_hours: '24' });
  const w = await get(`https://api.open-meteo.com/v1/forecast?${q}`);
  const temps = (w?.hourly?.temperature_2m || []).filter(Number.isFinite);
  return temps.length ? Math.round(Math.min(...temps)) : null;
}

export async function runFreeze({ place = homePlace, low = lowNext24, pools = () => adminRead('sites?select=household_id', 'pool'), send = notify } = {}) {
  const where = await place();
  if (!where) return { skipped: 'no farm location' };
  const lo = await low(where);
  if (lo === null || lo > FREEZE_F) return { low: lo, sent: 0 };
  let sent = 0;
  for (const { household_id: hid } of (await pools()) || []) {
    const out = await send({ household: hid }, {
      title: 'Pool: freeze tonight', message: `Low near ${lo}°F in the next day. Keep the pool pump running overnight.`,
      click: `${SITES.pool()}/`, tags: ['snowflake'], app: 'pool', digest: true,
    });
    sent += out.queued + out.sent;
  }
  return { low: lo, sent };
}

/* ---------------------------------------------------------------- run -- */

export async function runAll(now = new Date(), deps = {}) {
  const out = {};
  const step = async (name, fn) => { try { out[name] = await fn(); } catch (e) { out[name] = { error: e.message }; console.error(`[notify-run] ${name}:`, e.message); } };
  await step('events', () => (deps.runEvents || runEvents)());
  if (await morningSlot('learnleaf', now, deps).catch(() => false)) await step('learnleaf', () => (deps.runLearnleaf || runLearnleaf)());
  if (await morningSlot('pool-freeze', now, deps).catch(() => false)) await step('freeze', () => (deps.runFreeze || runFreeze)());
  await step('due', () => (deps.runDue || runDue)());
  return out;
}

export { nextDigest };
