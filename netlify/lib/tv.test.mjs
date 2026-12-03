import { test } from 'node:test';
import assert from 'node:assert/strict';
import { handle, ticketSummary } from '../functions/tv.mjs';

const get = () => new Request('https://hive.example/api/hive/tv');
const ROWS = [
  { ticketId: '261202-36', title: 'Failed reads show 0°', app: 'Weather Monitor', type: 'bug', status: 'Open', createdAt: '2026-12-02T10:00:00Z' },
  { ticketId: '261203-39', title: 'Sticky bars', app: 'LearnLeaf', type: 'feature', status: 'Open', createdAt: '2026-12-03T10:00:00Z', sessionUrl: 'https://claude.ai/code/x', email: 'secret@example.com' },
  { ticketId: '261201-1', title: 'Done', status: 'Complete' },
];

test('ticketSummary: open only, newest first, no submitter details', () => {
  const s = ticketSummary(ROWS);
  assert.equal(s.open, 2);
  assert.deepEqual(s.items[0], { id: '261203-39', title: 'Sticky bars', app: 'LearnLeaf', type: 'feature', agent: true });
  assert.ok(!JSON.stringify(s).includes('secret@'));
  assert.deepEqual(ticketSummary(null), { open: 0, items: [] });
});

const deps = (household, extra = {}) => ({
  gate: async () => ({ ok: true, household }),
  people: async () => [{ id: 'o1' }],
  homeOf: async () => 'h1',
  call: async () => ROWS,
  ...extra,
});

test('the owner’s household gets tickets', async () => {
  const r = await handle(get(), deps('h1'));
  assert.equal(r.status, 200);
  assert.equal((await r.json()).tickets.open, 2);
});

test('another household gets none', async () => {
  const r = await handle(get(), deps('h2'));
  assert.equal((await r.json()).tickets, null);
});

test('locked out when the gate says so', async () => {
  const r = await handle(get(), deps('h1', { gate: async () => ({ ok: false, response: new Response('no', { status: 401 }) }) }));
  assert.equal(r.status, 401);
});

test('a ticket lookup failure still answers', async () => {
  const r = await handle(get(), deps('h1', { call: async () => { throw new Error('down'); } }));
  assert.equal((await r.json()).tickets, null);
});

test('drinks: the pairing owner for a screen, the person otherwise', async () => {
  const { drinker, drinksOn } = await import('../functions/tv.mjs');
  const read = async (path, schema) => {
    if (schema === 'core') { assert.match(path, /user_id=eq\.scr/); return [{ created_by: 'eli' }]; }
    return [];
  };
  assert.equal(await drinker({ uid: 'scr', screen: 'h1' }, read), 'eli');
  assert.equal(await drinker({ uid: 'me' }, read), 'me');
  assert.equal(await drinker(null, read), null);
  const uid = '11111111-2222-3333-4444-555555555555';
  let asked = '';
  assert.equal(await drinksOn(uid, '2026-12-03', async (p) => { asked = p; return [{ key: 'a' }, { key: 'b' }]; }), 2);
  assert.match(asked, /value->>date=eq\.2026-12-03/);
  assert.equal(await drinksOn('x; drop', '2026-12-03', read), null);
});

test('drinks count rides along with tickets', async () => {
  const r = await handle(get(), deps('h1', { gate: async () => ({ ok: true, household: 'h1', user: { uid: 'me' } }), whose: async (u) => u.uid, count: async () => 3 }));
  assert.equal((await r.json()).drinks, 3);
});
