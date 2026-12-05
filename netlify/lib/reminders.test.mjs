import { test } from 'node:test';
import assert from 'node:assert/strict';
import { remindersDue, reminderNote, runReminders } from './reminders.mjs';

const NOW = Date.parse('2026-12-05T19:00:00Z'); // 1:00 PM in Chicago
const at = (min) => new Date(NOW + min * 60000).toISOString();

test('only timed, undeclined events about to start are due', () => {
  const ev = [
    { id: 'a', title: 'soon', start: at(15) }, { id: 'b', title: 'far', start: at(40) }, { id: 'c', title: 'started', start: at(-3) },
    { id: 'd', title: 'all day', allDay: true, start: '2026-12-05' }, { id: 'e', title: 'declined', start: at(10), declined: true },
  ];
  assert.deepEqual(remindersDue(ev, NOW).map((e) => e.id), ['a']);
});

test('the note has title, minutes, time and place, never the description', () => {
  const n = reminderNote({ title: 'Vet visit', start: at(15), location: 'Barn', description: 'secret' }, { now: NOW, tz: 'America/Chicago', hive: 'https://h' });
  assert.equal(n.title, 'Vet visit');
  assert.equal(n.message, 'in 15 min, 13:15, Barn');
  assert.equal(n.app, 'reminders');
  assert.ok(!JSON.stringify(n).includes('secret'));
});

test('each event is told once per person; asleep hours send nothing; one failing person does not stop the rest', async () => {
  const claimed = new Set(), got = [];
  const run = (over = {}) => runReminders({
    people: async () => [{ user_id: 'a' }, { user_id: 'b' }, { user_id: 'c' }],
    ctxFor: async (uid) => { if (uid === 'c') throw new Error('no account'); return { uid }; },
    events: async (ctx) => ({ events: [{ id: 'e1', key: `k-${ctx.uid}`, title: 'Vet visit', start: at(14) }] }),
    once: async (job) => (claimed.has(job) ? false : (claimed.add(job), true)),
    send: async (to, note) => { got.push([to.user, note.title]); return { sent: 1, queued: 0 }; },
    now: new Date(NOW), hive: 'https://h', ...over,
  });
  assert.deepEqual(await run(), { people: 3, sent: 2 });
  assert.deepEqual(await run(), { people: 3, sent: 0 });
  assert.deepEqual(got, [['a', 'Vet visit'], ['b', 'Vet visit']]);
  const night = await run({ now: new Date(Date.parse('2026-12-05T06:00:00Z')) }); // midnight in Chicago
  assert.deepEqual(night, { skipped: 'asleep' });
});
