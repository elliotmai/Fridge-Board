import { DAY, iso, parseDate, startOf } from '../lib/dates.js';
import { eventDays } from '../lib/agenda.js';

/*
 * The Calendar tool's plain functions (calendarModel.test.js): which days a
 * week covers, which events fall on which day, and how an event's time reads.
 */

/** One colour per linked account, set in Settings. None is gold or brass. */
export const ACCOUNT_COLORS = { sky: '#4a8fc7', leaf: '#5a9a57', plum: '#8a5fa8', coral: '#d2664d', teal: '#389793', rose: '#c0577b', slate: '#68788a', clay: '#a56f50' };
export const colorOf = (name) => ACCOUNT_COLORS[name] || ACCOUNT_COLORS.sky;

/** The Sunday on or before a date, at local midnight. */
export function weekStart(d) {
  const x = startOf(d);
  x.setDate(x.getDate() - x.getDay());
  return x;
}

export const addDays = (d, n) => { const x = startOf(d); x.setDate(x.getDate() + n); return x; };

/** The seven days of the week starting `start`, and the `from`/`to` (exclusive) the server is asked for. */
export function weekRange(start) {
  const days = Array.from({ length: 7 }, (_, i) => addDays(start, i));
  return { days, from: iso(days[0]), to: iso(addDays(start, 7)) };
}

/** Events by day for the given days: all-day first, then by start. A multi-day event shows on each day it covers. */
export function groupByDay(events, days) {
  const byKey = new Map(days.map((d) => [iso(d), []]));
  for (const e of events) {
    const { first, last } = eventDays(e);
    for (let t = first.getTime(); t <= last.getTime(); t += DAY) {
      const k = iso(new Date(t));
      byKey.get(k)?.push(e);
    }
  }
  const order = (a, b) => (b.allDay - a.allDay) || a.start.localeCompare(b.start) || a.title.localeCompare(b.title);
  return days.map((d) => ({ date: d, key: iso(d), events: byKey.get(iso(d)).sort(order) }));
}

const clock = (d) => d.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' }).replace(':00', '').replace(/\s/g, ' ');

/** "All day", or "9 AM" (start only), for the list. */
export function timeLabel(e) {
  if (e.allDay) return 'All day';
  return clock(new Date(e.start));
}

/** "9 AM to 10:30 AM", or "All day", for a detail line. */
export function spanLabel(e) {
  if (e.allDay) return 'All day';
  return `${clock(new Date(e.start))} to ${clock(new Date(e.end))}`;
}

/** "Dec 6 to Dec 12" or "Dec 6 to Jan 2" for a week. */
export function weekTitle(days) {
  const f = (d, o) => d.toLocaleDateString(undefined, o);
  const a = days[0], b = days[6];
  const same = a.getMonth() === b.getMonth();
  return `${f(a, { month: 'short', day: 'numeric' })} to ${f(b, same ? { day: 'numeric' } : { month: 'short', day: 'numeric' })}`;
}

/** The accounts that appear in these events, once each, with their colour: for the legend and the filter. */
export function accountsIn(events) {
  const seen = new Map();
  for (const e of events) if (!seen.has(e.accountId)) seen.set(e.accountId, { id: e.accountId, email: e.account, color: e.color, owner: e.owner, mine: e.mine });
  return [...seen.values()].sort((a, b) => (b.mine - a.mine) || a.email.localeCompare(b.email));
}

export { parseDate };
