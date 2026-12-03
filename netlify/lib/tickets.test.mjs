import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanFields, cleanFilter, cleanTicket, handle } from '../functions/tickets.mjs';

const post = (body) => new Request('https://hive.example/api/tickets', { method: 'POST', body: JSON.stringify(body) });
const asTb = () => 'ticketbooth';

function fakeDb(answers = {}) {
  const calls = [];
  const call = async (fn, args) => { calls.push({ fn, args }); return fn in answers ? answers[fn] : { ticketId: '261203-36' }; };
  return { call, calls };
}

test('only Ticket Booth’s key gets in', async () => {
  const db = fakeDb();
  assert.equal((await handle(post({ action: 'apps' }), { app: () => null, call: db.call })).status, 401);
  assert.equal((await handle(post({ action: 'apps' }), { app: () => 'kitchenhub', call: db.call })).status, 401);
  assert.equal((await handle(new Request('https://hive.example/api/tickets'), { app: asTb, call: db.call })).status, 405);
  assert.equal(db.calls.length, 0);
});

test('a new ticket needs app, title, details and email', async () => {
  assert.throws(() => cleanTicket({ app: 'x', title: 't', details: '' , email: 'a@b.c' }), /needed/);
  assert.deepEqual(cleanTicket({ app: ' Our Den ', title: 'Zoom', details: 'Slides', email: 'a@b.c' }),
    { app: 'Our Den', type: 'bug', title: 'Zoom', details: 'Slides', email: 'a@b.c', name: '' });
  const db = fakeDb();
  const res = await handle(post({ action: 'create', ticket: { app: 'Our Den', title: 'Zoom', details: 'Slides', email: 'a@b.c' } }), { app: asTb, call: db.call });
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ticket.ticketId, '261203-36');
  assert.equal(db.calls[0].fn, 'tickets_create');
  assert.equal((await handle(post({ action: 'create', ticket: { app: 'x' } }), { app: asTb, call: db.call })).status, 400);
});

test('updates keep to the fields Ticket Booth fills in, and links must be https', () => {
  assert.deepEqual(cleanFields({ taskId: 'TB-1', status: 'Complete', email: 'x' }), { taskId: 'TB-1' });
  assert.throws(() => cleanFields({ attachments: ['javascript:alert(1)'] }), /https/);
  assert.deepEqual(cleanFields({ attachments: ['https://drive.google.com/a'], pipeline: ' Building ' }), { attachments: ['https://drive.google.com/a'], pipeline: 'Building' });
});

test('ticket ids are checked; a missing ticket is a 404', async () => {
  const db = fakeDb({ tickets_complete: null });
  assert.equal((await handle(post({ action: 'complete', ticketId: "1' or 1=1" }), { app: asTb, call: db.call })).status, 400);
  assert.equal((await handle(post({ action: 'complete', ticketId: '261203-99' }), { app: asTb, call: db.call })).status, 404);
});

test('complete says whether it changed, so the email goes once', async () => {
  const db = fakeDb({ tickets_complete: { changed: true, ticket: { ticketId: '261203-36', status: 'Complete' } } });
  const out = await (await handle(post({ action: 'complete', ticketId: '261203-36' }), { app: asTb, call: db.call })).json();
  assert.equal(out.changed, true);
  assert.equal(out.ticket.status, 'Complete');
});

test('list filters are checked', () => {
  assert.deepEqual(cleanFilter({ status: 'Open', unpicked: true, since: 'nope', limit: 5, extra: 1 }), { status: 'Open', unpicked: true, limit: 5 });
  assert.deepEqual(cleanFilter({ status: 'Deleted', since: '2026-12-01T00:00:00Z' }), { since: '2026-12-01T00:00:00.000Z' });
});

test('a database failure is a 502 without details', async () => {
  const res = await handle(post({ action: 'list' }), { app: asTb, call: async () => { throw new Error('tickets_list answered 500'); } });
  assert.equal(res.status, 502);
  assert.doesNotMatch((await res.json()).error, /500/);
});
