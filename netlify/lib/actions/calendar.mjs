/*
 * The shared calendar through the chatbot: your Google Calendar, and when you
 * and someone at home are both free, from the Google link each of you made
 * in Our Den (ourden netlify/functions/board-google.mjs, two weeks ahead).
 *
 * For the other person only their busy times are used, never what the events
 * are: they can see each other's calendars in Our Den, but this chat is yours.
 */
import { clip, isTime, isTimeZone, listOf, todayIn } from './util.mjs';

const MIN = 60_000;

/** The UTC instant of a wall-clock time in a zone ("2026-12-01", "08:00", "America/Chicago"). */
export function zonedInstant(date, time, tz) {
  const guess = Date.parse(`${date}T${time}:00Z`);
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(guess).map((p) => [p.type, p.value]));
  const shown = Date.parse(`${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}:00Z`);
  const first = guess - (shown - guess);
  // Once more, for a guess that landed across a clock change.
  const again = Object.fromEntries(new Intl.DateTimeFormat('en-US', {
    timeZone: tz, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
  }).formatToParts(first).map((p) => [p.type, p.value]));
  const shown2 = Date.parse(`${again.year}-${again.month}-${again.day}T${again.hour}:${again.minute}:00Z`);
  return first - (shown2 - guess);
}

const addDays = (d, n) => {
  const t = new Date(`${d}T12:00:00Z`);
  t.setUTCDate(t.getUTCDate() + n);
  return t.toISOString().slice(0, 10);
};

/** "Tue 1 Dec 18:30" in a zone. */
export const localLabel = (ms, tz, withDay = true) => new Intl.DateTimeFormat('en-GB', {
  timeZone: tz, hourCycle: 'h23', ...(withDay ? { weekday: 'short', day: 'numeric', month: 'short' } : {}), hour: '2-digit', minute: '2-digit',
}).format(ms);

/** Timed events as [start, end] ms; all-day ones only when asked. */
export function busyOf(events, { tz, allDay = false } = {}) {
  const out = [];
  for (const e of events || []) {
    if (e.allDay) {
      if (!allDay) continue;
      out.push([zonedInstant(e.start, '00:00', tz), zonedInstant(e.end, '00:00', tz)]);
    } else {
      const s = Date.parse(e.start);
      const f = Date.parse(e.end);
      if (Number.isFinite(s) && Number.isFinite(f) && f > s) out.push([s, f]);
    }
  }
  return out;
}

/**
 * Free stretches of at least `minutes`, inside the waking hours of each day,
 * clear of every busy interval. Returns [start, end] ms, soonest first.
 */
export function freeSlots(busy, { from, days, tz, dayStart = '08:00', dayEnd = '22:00', minutes = 60, now = Date.now(), max = 8 }) {
  const merged = [...busy].sort((a, b) => a[0] - b[0]).reduce((acc, [s, e]) => {
    const last = acc[acc.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else acc.push([s, e]);
    return acc;
  }, []);
  const out = [];
  for (let i = 0; i < days && out.length < max; i++) {
    const d = addDays(from, i);
    let start = Math.max(zonedInstant(d, dayStart, tz), Math.ceil(now / (15 * MIN)) * 15 * MIN);
    const end = zonedInstant(d, dayEnd, tz);
    for (const [s, e] of merged) {
      if (e <= start || s >= end) continue;
      if (s - start >= minutes * MIN) out.push([start, s]);
      start = Math.max(start, e);
      if (out.length >= max) break;
    }
    if (end - start >= minutes * MIN && out.length < max) out.push([start, end]);
  }
  return out.slice(0, max);
}

export async function eventsFor(ctx, who) {
  const r = await ctx.fetchApp('ourden', `/api/board/google?tz=${encodeURIComponent(ctx.tz)}`, { as: who });
  if (r.status === 409) return { error: 'has not linked Google in Our Den yet' };
  if (r.status === 401) return { error: "couldn't be reached as them (Hive sign-in)" };
  if (r.status !== 200) return { error: `Our Den answered ${r.status}${r.body?.error ? `: ${r.body.error}` : ''}` };
  return { events: r.body?.events || [] };
}

/** The people at home this person may plan with: their den partner first, then the household. */
async function homePeople(ctx) {
  return ctx.as((tx) => tx`
    with den as (
      select m.user_id, 0 as rank from den.members m
      where m.couple_id in (select couple_id from den.members where user_id = ${ctx.person.uid}) and m.user_id <> ${ctx.person.uid}
    ), home as (
      select m.user_id, 1 as rank from core.household_members m
      where m.household_id in (select household_id from core.household_members where user_id = ${ctx.person.uid}) and m.user_id <> ${ctx.person.uid}
    )
    select p.id::text as id, coalesce(nullif(p.display_name, ''), split_part(p.email, '@', 1)) as name, min(x.rank) as rank
    from (select * from den union all select * from home) x join core.profiles p on p.id = x.user_id
    group by p.id, p.display_name, p.email
    order by min(x.rank), 2`);
}

const tzOf = (a, ctx) => (a.timezone && isTimeZone(a.timezone) ? a.timezone : ctx.tz);

export const actions = [
  {
    name: 'calendar_events',
    title: 'Your calendar',
    description: "What's on your Google Calendar (through your Google link in Our Den) for the next days, up to two weeks.",
    inputSchema: {
      type: 'object',
      properties: {
        days: { type: 'integer', minimum: 1, maximum: 14, default: 7 },
        timezone: { type: 'string', description: 'IANA zone to show times in. Default Central time.' },
      },
    },
    async run(ctx, a) {
      const tz = tzOf(a, ctx);
      const days = Number.isInteger(a.days) ? Math.min(Math.max(a.days, 1), 14) : 7;
      const mine = await eventsFor({ ...ctx, tz }, ctx.person);
      if (mine.error) return { error: `Your calendar ${mine.error}.` };
      const from = zonedInstant(todayIn(tz, ctx.now()), '00:00', tz);
      const to = from + days * 1440 * MIN;
      const evs = mine.events.filter((e) => {
        const s = e.allDay ? zonedInstant(e.start, '00:00', tz) : Date.parse(e.start);
        const f = e.allDay ? zonedInstant(e.end, '00:00', tz) : Date.parse(e.end);
        return f > from && s < to;
      });
      if (!evs.length) return `Nothing on your calendar in the next ${days} days.`;
      return evs.map((e) => (e.allDay
        ? `- ${e.start}${e.end && addDays(e.start, 1) !== e.end ? ` to ${addDays(e.end, -1)}` : ''} (all day) · ${e.title}`
        : `- ${localLabel(Date.parse(e.start), tz)}–${localLabel(Date.parse(e.end), tz, false)} · ${e.title}${e.location ? ` @ ${e.location}` : ''}`)).join('\n');
    },
  },
  {
    name: 'calendar_free_together',
    title: 'When are we both free?',
    description: 'Find times in the next two weeks when you and someone at home (your Our Den partner by default) are both free, from both Google Calendars. Only their busy times are used, not what their events are.',
    inputSchema: {
      type: 'object',
      properties: {
        with: { type: 'array', items: { type: 'string' }, description: 'Who else, by first name. Default: your Our Den partner.' },
        minutes: { type: 'integer', minimum: 15, maximum: 1440, default: 60, description: 'How long the free time must be.' },
        days: { type: 'integer', minimum: 1, maximum: 14, default: 14 },
        day_start: { type: 'string', default: '08:00', description: 'Earliest time of day to count, HH:MM.' },
        day_end: { type: 'string', default: '22:00', description: 'Latest time of day to count, HH:MM.' },
        include_all_day: { type: 'boolean', default: false, description: 'Count all-day events (trips, days off) as busy too.' },
        timezone: { type: 'string', description: 'IANA zone. Default Central time.' },
        max: { type: 'integer', minimum: 1, maximum: 20, default: 8 },
      },
    },
    async run(ctx, a) {
      const tz = tzOf(a, ctx);
      const dayStart = isTime(a.day_start) ? a.day_start : '08:00';
      const dayEnd = isTime(a.day_end) ? a.day_end : '22:00';
      if (dayEnd <= dayStart) return { error: 'day_end must be after day_start.' };
      const people = await homePeople(ctx);
      let others;
      const want = listOf(a.with).map((n) => clip(n, 60).toLowerCase()).filter(Boolean);
      if (want.length) {
        others = [];
        for (const n of want) {
          const hit = people.find((p) => p.name.toLowerCase() === n || p.name.toLowerCase().split(/\s+/)[0] === n);
          if (!hit) return { error: `No one at home called "${n}". You can plan with: ${people.map((p) => p.name).join(', ') || 'nobody yet'}.` };
          others.push(hit);
        }
      } else {
        const partner = people.find((p) => p.rank === 0);
        if (!partner) return { error: `You have no partner in Our Den. Say who: ${people.map((p) => p.name).join(', ') || 'nobody at home yet'}.` };
        others = [partner];
      }
      const c = { ...ctx, tz };
      const mine = await eventsFor(c, ctx.person);
      if (mine.error) return { error: `Your calendar ${mine.error}.` };
      const busy = busyOf(mine.events, { tz, allDay: a.include_all_day === true });
      for (const o of others) {
        const them = await eventsFor(c, await ctx.personById(o.id));
        if (them.error) return { error: `${o.name}'s calendar ${them.error}, so Hive can't see when they're busy.` };
        busy.push(...busyOf(them.events, { tz, allDay: a.include_all_day === true }));
      }
      const minutes = Number.isInteger(a.minutes) ? a.minutes : 60;
      const days = Number.isInteger(a.days) ? Math.min(Math.max(a.days, 1), 14) : 14;
      const slots = freeSlots(busy, { from: todayIn(tz, ctx.now()), days, tz, dayStart, dayEnd, minutes, now: ctx.now(), max: Number.isInteger(a.max) ? a.max : 8 });
      const names = ['you', ...others.map((o) => o.name)].join(' and ');
      if (!slots.length) return `No time when ${names} are ${others.length > 1 ? 'all' : 'both'} free for ${minutes} minutes between ${dayStart} and ${dayEnd} in the next ${days} days.`;
      return [`Times ${names} are ${others.length > 1 ? 'all' : 'both'} free (${dayStart}–${dayEnd}, at least ${minutes} min, ${tz}):`,
        ...slots.map(([s, e]) => `- ${localLabel(s, tz)}–${localLabel(e, tz, false)} (${Math.round((e - s) / 60000 / 15) / 4} h)`)].join('\n');
    },
  },
];
