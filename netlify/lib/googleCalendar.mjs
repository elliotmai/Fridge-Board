/*
 * Google Calendar across every linked account (netlify/lib/googleAccounts.mjs),
 * for the Calendar tool (src/hive/Calendar.jsx) and, later, Hive Brain.
 *
 * Reads, for each account that has its calendar switched on, every calendar
 * Google shows in that account's list, and merges the events. Your own
 * accounts are always yours; another household member's accounts appear only
 * when they turned on "Household can see this account", and are read as them
 * (their own row security), so a switch that is off hides it for real.
 *
 * Outside calls take `f` (fetch) for the tests.
 */
import { tokenFor } from './googleAccounts.mjs';

const API = 'https://www.googleapis.com/calendar/v3';
const DAY_RE = /^\d{4}-\d{2}-\d{2}$/;
export const MAX_DAYS = 62;

export class CalendarError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}

async function gget(f, token, url) {
  const res = await f(url, { headers: { authorization: `Bearer ${token}` }, signal: AbortSignal.timeout(12000) });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw Object.assign(new CalendarError(res.status === 401 ? 409 : 502, `Google answered ${res.status}`), { google: res.status, reason: body?.error?.message || '' });
  return body;
}

/** The calendars this account shows in Google's own list (the ones ticked there), minus ones it can't read. */
export async function calendarsOf(token, { f = fetch } = {}) {
  const body = await gget(f, token, `${API}/users/me/calendarList?minAccessRole=reader&maxResults=100`);
  return (body.items || [])
    .filter((c) => c.selected !== false && !c.deleted && !c.hidden)
    .map((c) => ({ id: c.id, name: c.summaryOverride || c.summary || c.id, primary: Boolean(c.primary), canWrite: ['owner', 'writer'].includes(c.accessRole), tz: c.timeZone || null }));
}

/** [from, to) as RFC 3339 instants, a day wide each side so a viewer in any zone sees their whole days. */
export function windowOf(from, to) {
  const start = new Date(`${from}T00:00:00Z`); start.setUTCDate(start.getUTCDate() - 1);
  const end = new Date(`${to}T00:00:00Z`); end.setUTCDate(end.getUTCDate() + 1);
  return { timeMin: start.toISOString(), timeMax: end.toISOString() };
}

/** Events of one calendar in the window, single occurrences, in start order. */
export async function eventsOf(token, calendarId, { from, to }, { f = fetch } = {}) {
  const { timeMin, timeMax } = windowOf(from, to);
  const out = [];
  let page = '';
  for (let i = 0; i < 5; i++) {
    const q = new URLSearchParams({ timeMin, timeMax, singleEvents: 'true', orderBy: 'startTime', maxResults: '250' });
    if (page) q.set('pageToken', page);
    const body = await gget(f, token, `${API}/calendars/${encodeURIComponent(calendarId)}/events?${q}`);
    out.push(...(body.items || []));
    if (!body.nextPageToken) break;
    page = body.nextPageToken;
  }
  return out.filter((e) => e.status !== 'cancelled' && e.start).map((e) => ({
    id: e.id,
    title: e.summary || '(No title)',
    allDay: Boolean(e.start.date),
    start: e.start.date || e.start.dateTime,
    end: e.end?.date || e.end?.dateTime || e.start.date || e.start.dateTime,
    location: e.location || '',
    link: e.htmlLink || '',
    declined: (e.attendees || []).some((a) => a.self && a.responseStatus === 'declined'),
  }));
}

/** Check the day range the page asked for. */
export function range(from, to) {
  if (!DAY_RE.test(from || '') || !DAY_RE.test(to || '')) throw new CalendarError(400, 'Say which days: from and to, as YYYY-MM-DD.');
  const days = (Date.parse(`${to}T00:00:00Z`) - Date.parse(`${from}T00:00:00Z`)) / 864e5;
  if (!(days > 0) || days > MAX_DAYS) throw new CalendarError(400, `Ask for between one and ${MAX_DAYS} days at a time.`);
  return { from, to };
}

/**
 * One owner's accounts, read: `ctx` acts as that person. `only` limits it to
 * accounts they share with the household. Returns { events, problems } where
 * each event carries its account, colour, calendar and owner.
 */
export async function readOwner(ctx, owner, days, { f = fetch, den, only = false } = {}) {
  const accounts = await ctx.as((tx) => (only
    ? tx`select id, email, color from google.accounts where status = 'ok' and calendar_on and share_household order by created_at`
    : tx`select id, email, color from google.accounts where status = 'ok' and calendar_on order by created_at`));
  const events = [], problems = [];
  await Promise.all(accounts.map(async (a) => {
    try {
      const token = await tokenFor(ctx, a.id, { f, den });
      const cals = await calendarsOf(token, { f });
      const lists = await Promise.all(cals.map(async (c) => (await eventsOf(token, c.id, days, { f })).map((e) => ({ ...e, calendar: c.name, calendarId: c.id, canWrite: c.canWrite }))));
      for (const e of lists.flat()) events.push({ ...e, key: `${a.id}:${e.calendarId}:${e.id}:${e.start}`, accountId: a.id, account: a.email, color: a.color, owner: owner.name || '', mine: Boolean(owner.me) });
    } catch (e) {
      problems.push({ account: a.email, owner: owner.name || '', error: e.status === 409 ? 'Link this account again in Settings.' : 'Google didn’t answer.' });
    }
  }));
  events.sort((x, y) => x.start.localeCompare(y.start) || x.title.localeCompare(y.title));
  return { events, problems, accounts: accounts.length };
}

/**
 * Your accounts' events, plus the household's shared ones when `household` is
 * set. `members(uid)` lists the household (people only); `contextOf(person)`
 * acts as one of them.
 */
export async function load(ctx, { from, to, household = false }, { f = fetch, den, members, contextOf } = {}) {
  const days = range(from, to);
  const me = { name: ctx.person.name || '', me: true };
  const jobs = [readOwner(ctx, me, days, { f, den })];
  if (household && members && contextOf) {
    for (const m of await members(ctx.person.uid)) {
      if (m.id === ctx.person.uid) continue;
      const mctx = contextOf({ uid: m.id, email: m.email, email_verified: true, name: m.name });
      jobs.push(readOwner(mctx, { name: m.name, me: false }, days, { f, den, only: true }).catch(() => ({ events: [], problems: [] })));
    }
  }
  const parts = await Promise.all(jobs);
  const events = parts.flatMap((p) => p.events).sort((x, y) => x.start.localeCompare(y.start) || x.title.localeCompare(y.title));
  return { events, problems: parts.flatMap((p) => p.problems), accounts: parts[0].accounts };
}
