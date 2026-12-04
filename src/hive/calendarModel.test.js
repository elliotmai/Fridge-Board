import { conflictsIn, freeTogether, layoutDay, parseQuick, rangeFor, shifted, stepAnchor } from './calendarModel.js';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNT_COLORS, accountsIn, groupByDay, timeLabel, weekRange, weekStart, weekTitle } from './calendarModel.js';
const E = (v) => ({ toBe: (x) => assert.equal(v, x), toEqual: (x) => assert.deepEqual(v, x) });

test('a week starts on Sunday and covers seven days', () => {
  const s = weekStart(new Date(2026, 11, 3, 15)); // Thu Dec 3 2026
  assert.equal(s.getDay(), 0);
  assert.equal(s.getDate(), 29); // Nov 29
  const r = weekRange(s);
  assert.equal(r.days.length, 7);
  assert.equal(r.from, '2026-11-29');
  assert.equal(r.to, '2026-12-06');
});

test('events land on their day: all-day first, multi-day on each day', () => {
  const { days } = weekRange(weekStart(new Date(2026, 11, 3)));
  const ev = [
    { title: 'Dentist', allDay: false, start: '2026-12-03T15:00:00', end: '2026-12-03T16:00:00', accountId: 'a' },
    { title: 'Birthday', allDay: true, start: '2026-12-03', end: '2026-12-04', accountId: 'a' },
    { title: 'Trip', allDay: true, start: '2026-12-04', end: '2026-12-07', accountId: 'b' },
  ];
  const g = groupByDay(ev, days);
  const day = (k) => g.find((d) => d.key === k).events.map((e) => e.title);
  assert.deepEqual(day('2026-12-03'), ['Birthday', 'Dentist']);
  assert.deepEqual(day('2026-12-04'), ['Trip']);
  assert.deepEqual(day('2026-12-05'), ['Trip']);
});

test('time labels and the week title read plainly', () => {
  assert.equal(timeLabel({ allDay: true }), 'All day');
  assert.match(timeLabel({ allDay: false, start: '2026-12-03T15:30:00' }), /3:30/);
  assert.match(weekTitle(weekRange(weekStart(new Date(2026, 11, 3))).days), /Nov 29 to Dec 5/);
});

test('account legend: yours first, once each; no gold in the palette', () => {
  const a = accountsIn([
    { accountId: 'x', account: 'z@x.com', color: 'sky', mine: false, owner: 'Sam' },
    { accountId: 'y', account: 'a@x.com', color: 'leaf', mine: true, owner: 'Eli' },
    { accountId: 'y', account: 'a@x.com', color: 'leaf', mine: true, owner: 'Eli' },
  ]);
  assert.deepEqual(a.map((x) => x.id), ['y', 'x']);
  assert.ok(!Object.keys(ACCOUNT_COLORS).some((k) => /gold|brass|yellow/.test(k)));
});

import { formFor, payloadOf, toInput } from './calendarModel.js';

test('the event form starts sensibly and turns into what the server wants', () => {
  const now = new Date(2026, 11, 3, 14, 20);
  const today = formFor(null, now, now);
  assert.equal(today.start, '2026-12-03T15:00');
  assert.equal(today.end, '2026-12-03T16:00');
  const later = formFor(null, new Date(2026, 11, 8), now);
  assert.equal(later.start, '2026-12-08T09:00');
  const allDay = formFor({ title: 'Sale', allDay: true, start: '2026-12-04', end: '2026-12-06', location: '' });
  assert.deepEqual([allDay.allDay, allDay.startDay, allDay.endDay], [true, '2026-12-04', '2026-12-05']); // Google's end is exclusive
  const timed = formFor({ title: 'Dentist', allDay: false, start: new Date(2026, 11, 4, 15).toISOString(), end: new Date(2026, 11, 4, 16).toISOString(), location: 'Park' });
  assert.equal(timed.start, '2026-12-04T15:00');
  assert.deepEqual(payloadOf({ ...timed, title: ' Dentist ' }, 'America/Chicago'), { title: 'Dentist', location: 'Park', allDay: false, start: '2026-12-04T15:00', end: '2026-12-04T16:00', timeZone: 'America/Chicago' });
  assert.deepEqual(payloadOf(allDay, 'x'), { title: 'Sale', location: '', allDay: true, start: '2026-12-04', end: '2026-12-05' });
  assert.equal(toInput(new Date(2026, 0, 2, 3, 4)), '2026-01-02T03:04');
});


const ev = (key, start, end, owner = '') => ({ key, title: key, start, end, allDay: false, owner });
test('month range covers whole weeks', () => {
    const r = rangeFor('month', new Date(2026, 11, 3));
    E(r.days.length % 7).toBe(0);
    E(r.days[0].getDay()).toBe(0);
    E(r.from <= '2026-12-01' && r.to > '2026-12-31').toBe(true);
});
test('steps by view', () => {
    E(stepAnchor('week', new Date(2026, 11, 3), 1).getDate()).toBe(10);
    E(stepAnchor('month', new Date(2026, 11, 3), 1).getMonth()).toBe(0);
});
test('puts overlapping events in side by side columns', () => {
    const d = new Date(2026, 11, 3);
    const out = layoutDay([ev('a', '2026-12-03T09:00:00', '2026-12-03T10:00:00'), ev('b', '2026-12-03T09:30:00', '2026-12-03T10:30:00'), ev('c', '2026-12-03T11:00:00', '2026-12-03T12:00:00')], d);
    const by = Object.fromEntries(out.map((x) => [x.event.key, x]));
    E(by.a.cols).toBe(2);
    E(by.b.col).toBe(1);
    E(by.c.cols).toBe(1);
    E(by.a.top).toBe(540);
});
test('flags double bookings per person', () => {
    const hit = conflictsIn([ev('a', '2026-12-03T09:00:00', '2026-12-03T10:00:00'), ev('b', '2026-12-03T09:30:00', '2026-12-03T10:30:00'), ev('c', '2026-12-03T09:30:00', '2026-12-03T10:30:00', 'Mom')]);
    E([...hit].sort()).toEqual(['a', 'b']);
});
test('moves and resizes', () => {
    const e = { ...ev('a', '2026-12-03T09:00:00', '2026-12-03T10:00:00'), location: '' };
    E(shifted(e, { dMin: 30 }).start.endsWith('09:30')).toBe(true);
    E(shifted(e, { dMin: 30, resize: true }).end.endsWith('10:30')).toBe(true);
    E(shifted(e, { dDays: 1 }).start.startsWith('2026-12-04')).toBe(true);
});
test('finds free time together', () => {
    const d = new Date(2026, 11, 3);
    const evs = [ev('a', '2026-12-03T09:00:00', '2026-12-03T12:00:00', 'Eli'), ev('b', '2026-12-03T13:00:00', '2026-12-03T14:00:00', 'Mom')];
    const free = freeTogether(evs, d, ['Eli', 'Mom'], { minutes: 60 });
    E(free[0]).toEqual({ start: 480, end: 540 });
    E(free.some((g) => g.start === 720 && g.end === 780)).toBe(true);
});

const now = new Date(2026, 11, 3, 10, 0); // Thursday
test('reads "lunch Fri 12 with Mom"', () => {
    const q = parseQuick('lunch Fri 12 with Mom', now);
    E(q.title).toBe('lunch with Mom');
    E(q.day.getDate()).toBe(4);
    E(q.startMin).toBe(720);
    E(q.endMin).toBe(780);
});
test('reads times and ranges', () => {
    E(parseQuick('dentist tomorrow 3pm', now).startMin).toBe(900);
    const r = parseQuick('Team call today 2-3:30pm', now);
    E([r.startMin, r.endMin]).toEqual([840, 930]);
    E(parseQuick('call at 9 for 30 min', now).endMin).toBe(570);
});
test('reads dates and all day', () => {
    const q = parseQuick('Dad birthday Dec 25', now);
    E(q.allDay).toBe(true);
    E(q.day.getMonth()).toBe(11);
    E(q.title).toBe('Dad birthday');
    E(parseQuick('vet 12/30 all day', now).allDay).toBe(true);
});
test('keeps a plain title', () => {
    const q = parseQuick('buy hay', now);
    E(q.title).toBe('buy hay');
    E(q.startMin).toBe(null);
});
