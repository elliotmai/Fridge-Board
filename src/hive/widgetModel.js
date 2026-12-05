import { addDays } from './calendarModel.js';
import { iso, parseDate, startOf } from '../lib/dates.js';
import { groupTasks } from './tasksModel.js';
import { bodyLines, progressOf, sortNotes } from './notesModel.js';

/*
 * What the Calendar, Tasks, Notes and Workbench widgets show, as plain
 * functions (widgetModel.test.js). The widgets (widgetsHive.jsx) only draw it.
 */

/** Open tasks that are late, due today or due this week, in that order; `more` counts the rest. */
export function focusTasks(tasks, today) {
  const groups = groupTasks((tasks || []).filter((t) => !t.done), today);
  const pick = (k) => groups.find((g) => g.key === k)?.tasks || [];
  const late = pick('late'), due = pick('today'), soon = pick('soon');
  const rest = ['later', 'none'].reduce((n, k) => n + pick(k).length, 0);
  return { late, today: due, soon, list: [...late, ...due, ...soon], rest, open: late.length + due.length + soon.length + rest };
}

const startMs = (e) => (e.allDay ? parseDate(e.start).getTime() : new Date(e.start).getTime());
const endMs = (e) => (e.end ? (e.allDay ? parseDate(e.end).getTime() : new Date(e.end).getTime()) : startMs(e) + 36e5);

/** Today's events that haven't ended: all-day first, then timed ones by start. */
export function todayAgenda(events, now = new Date()) {
  const a = startOf(now).getTime(), b = addDays(now, 1).getTime();
  return (events || [])
    .filter((e) => !e.declined && startMs(e) < b && endMs(e) > Math.max(a, e.allDay ? a : now.getTime()))
    .sort((x, y) => Number(y.allDay) - Number(x.allDay) || startMs(x) - startMs(y));
}

/** The timed event that is on now or starts next (looking up to a week ahead), or null. */
export function nextEvent(events, now = new Date()) {
  const limit = now.getTime() + 7 * 864e5;
  const t = (events || []).filter((e) => !e.allDay && !e.declined && endMs(e) > now.getTime() && startMs(e) < limit)
    .sort((x, y) => startMs(x) - startMs(y))[0];
  if (!t) return null;
  const mins = Math.round((startMs(t) - now.getTime()) / 60000);
  return { event: t, mins, now: mins <= 0 };
}

/** "in 20 min", "in 2 hr", "Tomorrow", "Now". */
export function untilLabel(mins, startAt, now = new Date()) {
  if (mins <= 0) return 'Now';
  if (mins < 60) return `in ${mins} min`;
  const same = iso(startOf(new Date(startAt))) === iso(startOf(now));
  if (same) { const h = Math.round(mins / 6) / 10; return `in ${h % 1 ? h : h.toFixed(0)} hr`; }
  return iso(startOf(new Date(startAt))) === iso(addDays(now, 1)) ? 'Tomorrow' : new Date(startAt).toLocaleDateString(undefined, { weekday: 'long' });
}

/** One line of a note for a card: the first line with words, or how far a checklist is. */
export function notePreview(note) {
  const prog = progressOf(note.body);
  if (prog) return prog;
  return bodyLines(note.body).find((l) => !l.box && l.text.trim())?.text.trim().slice(0, 140) || '';
}

/** Notes for a widget: pinned first, newest first, not archived. */
export function widgetNotes(notes) {
  return sortNotes((notes || []).filter((n) => !n.archived));
}

/** "$0.42 of $1.50", the share of the day's target (capped at 100 for the bar), and whether it is over. */
export function spendBar(spend) {
  if (!spend) return null;
  const f = (n) => `$${n.toFixed(2)}`;
  return { label: `${f(spend.today)} of ${f(spend.target)}`, pct: Math.min(100, Math.round((spend.today / Math.max(0.01, spend.target)) * 100)), over: spend.today > spend.target, cap: f(spend.cap) };
}
