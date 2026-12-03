/*
 * GET /api/hive/tv — what Hive TV (src/hive/TV.jsx) can't read for itself.
 *
 * The TV reads the brain, the board and House Sensors as whoever is signed in
 * there (usually a household screen). Tickets are kept for the site's owner
 * and only the service role reads them, so this hands the TV a short summary:
 *
 *   { tickets: { open, items: [{ id, title, app, type, agent }] } | null,
 *     drinks: <number> | null, prompts: <number> | null, me: <uid> | null }
 *
 * Only for a screen or person in the owner's household (boardGate, then the
 * household check): anyone can start a household, and ticket titles are the
 * owner's business. Anyone else gets `tickets: null`.
 *
 * `drinks` is how many drinks one person logged in Drink Tracker today (in
 * the TV's time zone, ?tz=): the person who paired the screen, or the person
 * signed in. Only the count, never what or when. Eli asked for it on the TV
 * (2026-12-03); it is their own number on screens they paired.
 *
 * `prompts` is how many prompts the household's people sent their Claudes
 * since `?since=` (the TV's local midnight). Prompts are private in the
 * brain, so the TV can't count them itself: only the number leaves here.
 *
 * Environment: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY.
 */
import { localDateTime, safeZone } from '../lib/drinks.mjs';
import { adminRead, boardGate, householdMembers, householdOf } from '../lib/household.mjs';
import { isScreen } from '../lib/screens.mjs';
import { rpc } from '../lib/notifyCenter.mjs';
import { json } from '../lib/shared.mjs';
import { owners } from './tickets.mjs';

export const config = { path: '/api/hive/tv' };

/** The few things a TV shows about open tickets, newest first. */
export function ticketSummary(rows, max = 5) {
  const open = (Array.isArray(rows) ? rows : []).filter((t) => t && t.status !== 'Complete');
  open.sort((a, b) => String(b.createdAt || b.ticketId || '').localeCompare(String(a.createdAt || a.ticketId || '')));
  return {
    open: open.length,
    items: open.slice(0, max).map((t) => ({
      id: String(t.ticketId || ''), title: String(t.title || '').slice(0, 120), app: String(t.app || '').slice(0, 60),
      type: t.type === 'feature' ? 'feature' : 'bug', agent: Boolean(t.sessionUrl),
    })),
  };
}

/** Whose drinks a TV shows: whoever paired the screen, or the person signed in. */
export async function drinker(user, read = adminRead) {
  if (!user?.uid) return null;
  if (!isScreen(user)) return user.uid;
  const rows = await read(`screens?select=created_by&user_id=eq.${encodeURIComponent(user.uid)}&limit=1`, 'core');
  return rows[0]?.created_by || null;
}

/** How many drinks `uid` logged on `day` ('YYYY-MM-DD'). */
export async function drinksOn(uid, day, read = adminRead) {
  if (!/^[0-9a-f-]{36}$/i.test(String(uid)) || !/^\d{4}-\d{2}-\d{2}$/.test(day)) return null;
  const rows = await read(`tree?select=key&path=cs.%7Busers,${uid},drinks%7D&value->>date=eq.${day}&limit=200`, 'drinks');
  return rows.filter(Boolean).length;
}

/** How many prompts the household's people sent since `since` (an ISO time within the last two days). */
export async function promptsSince(hid, since, { read = adminRead, members = householdMembers, now = Date.now() } = {}) {
  const t = Date.parse(since);
  if (!hid || !(t > now - 48 * 3600_000 && t <= now)) return null;
  const ids = (await members(hid, read)).map((m) => m.id).filter((id) => /^[0-9a-f-]{36}$/i.test(String(id)));
  if (!ids.length) return null; // can't tell who is in the household: say "unknown", never "none"
  const rows = await read(`events?select=id&type=eq.prompt&at=gte.${encodeURIComponent(new Date(t).toISOString())}&owner_id=in.(${ids.join(',')})&limit=5000`, 'brain');
  return rows.length;
}

const DEFAULTS = { gate: boardGate, people: owners, homeOf: householdOf, call: rpc, whose: drinker, count: drinksOn, prompts: promptsSince };

export async function handle(req, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  if (req.method !== 'GET') return json(405, { error: 'GET only' });
  const gate = await d.gate(req);
  if (!gate.ok) return gate.response;
  let tickets = null;
  try {
    const [owner] = await d.people();
    const ownersHome = owner ? await d.homeOf(owner.id) : null;
    if (ownersHome && gate.household === ownersHome) tickets = ticketSummary(await d.call('tickets_list', { f: { status: 'Open' } }));
  } catch (e) { console.warn('[tv] tickets:', e.message); }
  let drinks = null, me = null;
  try {
    const uid = gate.viaKey ? null : await d.whose(gate.user);
    me = uid; // whose Needs you the TV counts: the person who paired it
    const tz = safeZone(new URL(req.url).searchParams.get('tz'));
    if (uid) drinks = await d.count(uid, localDateTime(new Date(), tz).date);
  } catch (e) { console.warn('[tv] drinks:', e.message); }
  let prompts = null;
  try {
    const since = new URL(req.url).searchParams.get('since');
    if (gate.household && since) prompts = await d.prompts(gate.household, since);
  } catch (e) { console.warn('[tv] prompts:', e.message); }
  return json(200, { tickets, drinks, prompts, me }, { 'cache-control': 'no-store' });
}

export default (req) => handle(req);
