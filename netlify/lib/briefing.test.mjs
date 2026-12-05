import { test } from 'node:test';
import assert from 'node:assert/strict';
import { briefingFor, briefingNote, calendarLine, choresLine, mealLine, mergeEvents, runBriefing, tasksLine } from './briefing.mjs';

const TZ = 'America/Chicago';

test('chores: only what is left, three named', () => {
  assert.equal(choresLine([]), null);
  assert.equal(choresLine([{ title: 'Feed', done: true }]), null);
  const c = ['Feed cows', 'Water pens', 'Eggs', 'Hay', 'Cats'].map((title) => ({ title, done: false }));
  assert.equal(choresLine(c), '5 chores to do: Feed cows, Water pens and Eggs and 2 more');
  assert.equal(choresLine([{ title: 'Eggs', done: false }]), '1 chore to do: Eggs');
});

test('meals: dinner first, cooked and skipped ones left out', () => {
  assert.equal(mealLine([]), null);
  assert.equal(mealLine([{ recipeName: 'Tacos', mealType: 'dinner', status: 'cooked' }]), null);
  assert.equal(mealLine([{ recipeName: 'Oats', mealType: 'breakfast' }, { recipeName: 'Tacos', mealType: 'dinner' }]), 'Dinner: Tacos');
  assert.equal(mealLine([{ recipeName: 'Oats', mealType: 'breakfast' }]), 'On the menu: Oats');
});

test('calendar: today only, all-day first, timed in order on the home clock', () => {
  const events = [
    { title: 'Call', start: '2026-12-04T20:30:00Z', end: '2026-12-04T21:00:00Z' },
    { title: 'Dentist', start: '2026-12-04T15:00:00Z', end: '2026-12-04T16:00:00Z' },
    { title: 'Birthday', allDay: true, start: '2026-12-04', end: '2026-12-05' },
    { title: 'Tomorrow', start: '2026-12-05T16:00:00Z', end: '2026-12-05T17:00:00Z' },
    { title: 'Last week', allDay: true, start: '2026-11-20', end: '2026-11-21' },
  ];
  assert.equal(calendarLine(events, { tz: TZ, today: '2026-12-04' }), 'Today: Birthday · 09:00 Dentist · 14:30 Call');
  assert.equal(calendarLine([], { tz: TZ, today: '2026-12-04' }), null);
});

test('no parts, no notification', () => {
  assert.equal(briefingNote([null, null], 'https://h'), null);
  const n = briefingNote(['Today: x', null, '1 chore to do: a'], 'https://h');
  assert.equal(n.message, 'Today: x\n1 chore to do: a');
  assert.equal(n.app, 'briefing');
  assert.equal(n.digest, true);
});

function ctxWith({ chores = { status: 200, body: { chores: [{ title: 'Eggs', done: false }] } }, events = { status: 200, body: { events: [] } } } = {}) {
  return {
    person: { uid: 'u1' }, tz: TZ, now: () => Date.parse('2026-12-04T14:00:00Z'),
    as: async (fn) => fn(async () => [{ id: 'm1', date: '2026-12-04', mealType: 'dinner', recipeName: 'Tacos', status: 'planned' }]),
    fetchApp: async (app) => (app === 'galaxyfarm' ? chores : events),
  };
}

test('one person: all three parts, a failing app just drops out', async () => {
  const ctx = ctxWith({ events: { status: 409, body: null } });
  const n = await briefingFor(ctx, { hive: 'https://h' });
  assert.equal(n.message, 'Dinner: Tacos\n1 chore to do: Eggs');
  const down = ctxWith({ chores: { status: 500, body: null } });
  down.fetchApp = async () => { throw new Error('down'); };
  down.as = async () => { throw new Error('db down'); };
  assert.equal(await briefingFor(down, { hive: 'https://h' }), null);
});

test('runBriefing sends one per person who has something, and survives one failing', async () => {
  const got = [];
  const out = await runBriefing({
    people: async () => [{ user_id: 'a' }, { user_id: 'a' }, { user_id: 'b' }, { user_id: 'c' }],
    ctxFor: async (uid) => { if (uid === 'c') throw new Error('no account'); return ctxWith(); },
    send: async (to, note) => { got.push([to.user, note.title]); return { sent: 1, queued: 0 }; },
    now: new Date('2026-12-04T14:00:00Z'),
  });
  assert.deepEqual(got, [['a', 'Good morning'], ['b', 'Good morning']]);
  assert.deepEqual(out, { people: 3, sent: 2 });
});

test('tasks line: late and due today, yours only, done and future ones left out', () => {
  const t = [
    { title: 'Order hay', due: '2026-12-05' }, { title: 'Vet call', due: '2026-12-03' }, { title: 'Later', due: '2026-12-09' },
    { title: 'Done', due: '2026-12-05', done: true }, { title: 'Dad task', due: '2026-12-05', mine: false }, { title: 'No date', due: null },
  ];
  assert.equal(tasksLine(t, '2026-12-05'), 'Tasks: 1 late, 1 due today (Vet call and Order hay)');
  assert.equal(tasksLine([], '2026-12-05'), null);
  assert.equal(tasksLine(Array.from({ length: 5 }, (_, i) => ({ title: `t${i}`, due: '2026-12-05' })), '2026-12-05'), 'Tasks: 5 due today (t0, t1 and t2 and 2 more)');
});

test('the same event from both calendars shows once', () => {
  const a = [{ title: 'Vet', start: '2026-12-05T19:00:00Z' }], b = [{ title: 'Vet', start: '2026-12-05T19:00:00Z' }, { title: 'Dentist', start: '2026-12-05T21:00:00Z' }];
  assert.equal(mergeEvents(a, b).length, 2);
});

test('the briefing includes Hive tasks and Hive calendar events', async () => {
  const ctx = ctxWith({ chores: { status: 500, body: null }, events: { status: 409, body: null } });
  const n = await briefingFor(ctx, {
    hive: 'https://h', today: '2026-12-04',
    tasks: async () => [{ title: 'Order hay', due: '2026-12-04' }],
    hiveEvents: async () => [{ title: 'Vet visit', start: '2026-12-04T19:00:00Z', end: '2026-12-04T20:00:00Z' }],
  });
  assert.equal(n.message, 'Today: 13:00 Vet visit\nTasks: 1 due today (Order hay)\nDinner: Tacos');
});
