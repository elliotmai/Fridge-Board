import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ACCOUNT_COLORS, accountsIn, groupByDay, timeLabel, weekRange, weekStart, weekTitle } from './calendarModel.js';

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
