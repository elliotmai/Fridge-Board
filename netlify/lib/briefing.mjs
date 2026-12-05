/*
 * The morning briefing: once a morning, one line each for what is on today,
 * joined to the 9:10 phone batch. Farm chores still to do, tonight's planned
 * meal, and your Google Calendar. Each part is left out when there is nothing
 * to say or the app can't be reached for that person, and a person with no
 * parts gets no notification at all. LearnLeaf and the freeze warning have
 * their own morning notes; this one adds nothing to them.
 *
 * Runs through the same tools the chatbot uses, as the person, so it sees
 * exactly what they would (netlify/lib/actions). Switch it off per person in
 * Hive Account > Phone notifications ("Morning briefing").
 */
import { contextFor } from './actions/index.mjs';
import { personById } from './actions/person.mjs';
import { loadMeals } from './actions/kitchen.mjs';
import { eventsFor, localLabel, zonedInstant } from './actions/calendar.mjs';
import { todayIn } from './actions/util.mjs';
import { load as loadHiveTasks } from './hiveTasks.mjs';
import { load as loadHiveEvents } from './googleCalendar.mjs';
import { notify } from './notify.mjs';
import { rpc } from './notifyCenter.mjs';
import { env } from './shared.mjs';

const list = (names) => (names.length <= 1 ? names.join('') : `${names.slice(0, -1).join(', ')} and ${names[names.length - 1]}`);

/** "5 chores to do" from the farm board's chores, or null when none are left. */
export function choresLine(chores) {
  const left = (chores || []).filter((c) => !c.done);
  if (!left.length) return null;
  const titles = left.slice(0, 3).map((c) => c.title);
  return `${left.length} chore${left.length > 1 ? 's' : ''} to do: ${list(titles)}${left.length > 3 ? ` and ${left.length - 3} more` : ''}`;
}

/** Tonight's planned dinner (or the day's meals), or null. Cooked and skipped ones are done with. */
export function mealLine(meals) {
  const open = (meals || []).filter((m) => m.recipeName && !['cooked', 'skipped'].includes(m.status));
  if (!open.length) return null;
  const dinner = open.filter((m) => (m.mealType || 'dinner') === 'dinner');
  const pick = dinner.length ? dinner : open;
  return `${dinner.length ? 'Dinner' : 'On the menu'}: ${list(pick.map((m) => m.recipeName))}`;
}

/** Today's calendar events in time order, all-day ones first. Null when there are none. */
export function calendarLine(events, { tz, today }) {
  const dayStart = zonedInstant(today, '00:00', tz);
  const dayEnd = dayStart + 86_400_000;
  const mine = (events || []).filter((e) => {
    if (e.allDay) return e.start <= today && e.end > today;
    const s = Date.parse(e.start), f = Date.parse(e.end);
    return Number.isFinite(s) && f > dayStart && s < dayEnd;
  });
  if (!mine.length) return null;
  const parts = [
    ...mine.filter((e) => e.allDay).map((e) => e.title),
    ...mine.filter((e) => !e.allDay).sort((a, b) => Date.parse(a.start) - Date.parse(b.start)).map((e) => `${localLabel(Date.parse(e.start), tz, false)} ${e.title}`),
  ];
  const shown = parts.slice(0, 4);
  return `Today: ${shown.join(' · ')}${parts.length > 4 ? ` · and ${parts.length - 4} more` : ''}`;
}

/** "Tasks: 1 late, 2 due today (Order hay, Vet call)" from the person's own Hive tasks, or null. */
export function tasksLine(tasks, today) {
  const open = (tasks || []).filter((t) => t.mine !== false && !t.done && /^\d{4}-\d{2}-\d{2}$/.test(t.due || '') && t.due <= today);
  if (!open.length) return null;
  const late = open.filter((t) => t.due < today), due = open.filter((t) => t.due === today);
  const named = [...late, ...due].slice(0, 3).map((t) => t.title);
  const counts = [late.length && `${late.length} late`, due.length && `${due.length} due today`].filter(Boolean).join(', ');
  return `Tasks: ${counts} (${list(named)}${open.length > 3 ? ` and ${open.length - 3} more` : ''})`;
}

/** Both calendars' events as one list: Our Den's Google link and the accounts linked in Hive, the same event once. */
export function mergeEvents(...lists) {
  const seen = new Set();
  return lists.flat().filter((e) => { const k = `${e.title}|${e.start}`; return !seen.has(k) && seen.add(k); });
}

/** The notification for the parts that exist, or null. */
export function briefingNote(lines, hive) {
  const have = lines.filter(Boolean);
  if (!have.length) return null;
  return { title: 'Good morning', message: have.join('\n'), click: `${hive}/`, tags: ['sunrise'], app: 'briefing', digest: true };
}

/** One person's parts; a part that fails or has nothing to say is left out. */
export async function briefingFor(ctx, {
  today = todayIn(ctx.tz, ctx.now()), hive = env('URL', 'https://hive.flyingdoublemranch.com').replace(/\/$/, ''),
  tasks = async (c) => (await loadHiveTasks(c)).tasks,
  hiveEvents = async (c, day) => (await loadHiveEvents(c, { from: day, to: day })).events,
} = {}) {
  const part = async (fn) => { try { return await fn(); } catch { return null; } };
  const [chores, meal, cal, todo] = await Promise.all([
    part(async () => {
      const r = await ctx.fetchApp('galaxyfarm', '/api/board/v1');
      return r.status === 200 ? choresLine(r.body?.chores) : null;
    }),
    part(async () => mealLine(await loadMeals(ctx, today, today))),
    part(async () => {
      const [den, mine] = await Promise.all([part(async () => (await eventsFor(ctx, ctx.person)).events || []), part(() => hiveEvents(ctx, today))]);
      return calendarLine(mergeEvents(den || [], mine || []), { tz: ctx.tz, today });
    }),
    part(async () => tasksLine(await tasks(ctx), today)),
  ]);
  return briefingNote([cal, todo, meal, chores], hive);
}

export async function runBriefing({
  people = () => rpc('notify_people', {}), ctxFor = async (uid, tz) => contextFor(await personById(uid), { tz }), send = notify,
  now = new Date(), tz = env('HOME_TZ', 'America/Chicago'),
} = {}) {
  const everyone = [...new Set(((await people()) || []).map((p) => p.user_id))];
  let sent = 0;
  for (const uid of everyone) {
    try {
      const ctx = await ctxFor(uid, tz);
      const note = await briefingFor({ ...ctx, now: () => now.getTime() });
      if (!note) continue;
      const out = await send({ user: uid }, note);
      sent += out.queued + out.sent;
    } catch (e) { console.warn('[notify-run] briefing for a person failed:', e.message); }
  }
  return { people: everyone.length, sent };
}
