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
