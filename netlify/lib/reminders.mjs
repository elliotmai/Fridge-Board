/*
 * Event reminders: a phone note about 15 minutes before a calendar event
 * starts, from the Google accounts linked in Hive (netlify/lib/googleCalendar.mjs),
 * as each person (their own accounts only). Runs inside notify-run every two
 * minutes, in waking hours on the farm's clock. Each event is told once per
 * person: the claim is a notify.runs row keyed by person and event
 * (core.notify_once), so a rerun, or two overlapping runs, never repeat it.
 * All-day events and declined ones don't remind. The note carries the title,
 * time and place, never the description. Switch off per person in Hive
 * Account > Phone notifications ("Event reminders").
 */
import { contextFor } from './actions/index.mjs';
import { personById } from './actions/person.mjs';
import { localLabel } from './actions/calendar.mjs';
import { load } from './googleCalendar.mjs';
import { notify } from './notify.mjs';
import { dayIn, rpc, wall } from './notifyCenter.mjs';
import { env } from './shared.mjs';

export const LEAD_MIN = 16;
const WAKING = [6, 22];

/** Timed, not declined events that start within `lead` minutes from `now` (ms) and haven't started yet. */
export function remindersDue(events, now, lead = LEAD_MIN) {
  return (events || []).filter((e) => {
    if (e.allDay || e.declined) return false;
    const s = Date.parse(e.start);
    return Number.isFinite(s) && s > now && s - now <= lead * 60000;
  });
}

/** The note for one event: "Vet visit" / "in 15 min, 1:00 PM, Barn". */
export function reminderNote(e, { now, tz, hive }) {
  const mins = Math.max(1, Math.round((Date.parse(e.start) - now) / 60000));
  const message = [`in ${mins} min`, localLabel(Date.parse(e.start), tz, false), e.location].filter(Boolean).join(', ');
  return { title: e.title || 'Event', message, click: `${hive}/`, tags: ['alarm_clock'], app: 'reminders' };
}

export async function runReminders({
  people = () => rpc('notify_people', {}), ctxFor = async (uid, tz) => contextFor(await personById(uid), { tz }), send = notify,
  once = (job, day) => rpc('notify_once', { job_: job, day_: day }), events = (ctx, from, to) => load(ctx, { from, to }),
  now = new Date(), tz = env('HOME_TZ', 'America/Chicago'), hive = env('URL', 'https://hive.flyingdoublemranch.com').replace(/\/$/, ''),
} = {}) {
  const hour = wall(now, tz).h;
  if (hour < WAKING[0] || hour >= WAKING[1]) return { skipped: 'asleep' };
  const everyone = [...new Set(((await people()) || []).map((p) => p.user_id))];
  const ms = now.getTime();
  const today = dayIn(now, tz), tomorrow = dayIn(new Date(ms + 864e5), tz);
  let sent = 0;
  for (const uid of everyone) {
    try {
      const ctx = await ctxFor(uid, tz);
      const { events: list } = await events({ ...ctx, now: () => ms }, today, tomorrow);
      for (const e of remindersDue(list, ms)) {
        if (!(await once(`remind:${uid}:${e.key || `${e.id}:${e.start}`}`.slice(0, 200), dayIn(new Date(Date.parse(e.start)), tz)))) continue;
        const out = await send({ user: uid }, reminderNote(e, { now: ms, tz, hive }));
        sent += out.queued + out.sent;
      }
    } catch (e) { console.warn('[notify-run] event reminders for a person failed:', e.message); }
  }
  return { people: everyone.length, sent };
}

