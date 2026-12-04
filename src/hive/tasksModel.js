import { parseQuick } from './calendarModel.js';
import { addDays } from './calendarModel.js';
import { iso, parseDate, startOf } from '../lib/dates.js';

/*
 * The Tasks tool's plain functions (tasksModel.test.js): typing a task,
 * grouping the list by when it is due, and how a due date reads.
 */

/** "buy hay tomorrow" → { title: 'buy hay', due: '2026-12-05' }. No day word, no due date. */
export function parseTaskLine(text, now = new Date()) {
  const q = parseQuick(text, now);
  if (!q.title) return { title: '', due: null };
  return q.dayGiven ? { title: q.title, due: iso(q.day) } : { title: String(text).trim(), due: null };
}

/** "Today", "Tomorrow", "Fri", "Dec 20", or "3 days late" for a due day, relative to `today` (YYYY-MM-DD). */
export function dueLabel(due, today) {
  if (!due) return '';
  const a = parseDate(today), b = parseDate(due);
  const n = Math.round((b - a) / 864e5);
  if (n === 0) return 'Today';
  if (n === 1) return 'Tomorrow';
  if (n === -1) return 'Yesterday';
  if (n < 0) return `${-n} days late`;
  if (n < 7) return b.toLocaleDateString(undefined, { weekday: 'short' });
  return b.toLocaleDateString(undefined, { month: 'short', day: 'numeric' });
}

/** Open tasks by when they're due, then finished ones: Late, Today, Soon (next 7 days), Later, No date, Done. */
export function groupTasks(tasks, today) {
  const soon = iso(addDays(parseDate(today), 7));
  const buckets = [['late', 'Late'], ['today', 'Today'], ['soon', 'This week'], ['later', 'Later'], ['none', 'No date'], ['done', 'Done']];
  const by = Object.fromEntries(buckets.map(([k]) => [k, []]));
  for (const t of tasks) {
    const k = t.done ? 'done' : !t.due ? 'none' : t.due < today ? 'late' : t.due === today ? 'today' : t.due < soon ? 'soon' : 'later';
    by[k].push(t);
  }
  for (const k of ['late', 'today', 'soon', 'later']) by[k].sort((x, y) => x.due.localeCompare(y.due) || x.title.localeCompare(y.title));
  by.none.sort((x, y) => x.title.localeCompare(y.title));
  by.done.sort((x, y) => String(y.done_at || '').localeCompare(String(x.done_at || '')));
  return buckets.map(([key, label]) => ({ key, label, tasks: by[key] })).filter((g) => g.tasks.length);
}

export const todayKey = (now = new Date()) => iso(startOf(now));
