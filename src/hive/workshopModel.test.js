import { test } from 'node:test';
import assert from 'node:assert/strict';
import { counts, sections, tvPanel } from './workshopModel.js';

const w = (key, status, extra = {}) => ({ id: key, key, title: key, pitch: '', status, reaction: null, updated_at: '2026-12-03T10:00:00Z', ...extra });

test('sections group by status, promoted then liked first, turned-down last', () => {
  const s = sections([
    w('a', 'brainstorming', { updated_at: '2026-12-03T09:00:00Z' }),
    w('b', 'brainstorming', { reaction: 'like', updated_at: '2026-12-01T09:00:00Z' }),
    w('c', 'brainstorming', { reaction: 'promote', updated_at: '2026-11-30T09:00:00Z' }),
    w('d', 'shipped'), w('e', 'prototyping'), w('f', 'parked', { reaction: 'not_interested' }),
  ]);
  assert.deepEqual(s.map((x) => x.status), ['prototyping', 'brainstorming', 'shipped', 'declined']);
  assert.deepEqual(s[1].items.map((x) => x.key), ['c', 'b', 'a']);
  assert.deepEqual(s[3].items.map((x) => x.key), ['f']);
});

test('counts ignore turned-down ideas', () => {
  const c = counts([w('a', 'parked'), w('b', 'parked', { reaction: 'not_interested' }), w('c', 'shipped', { reaction: 'like' }), w('d', 'prototyping', { reaction: 'promote' })]);
  assert.deepEqual(c, { prototyping: 1, brainstorming: 0, parked: 1, shipped: 1, promote: 1, like: 1 });
});

test('the TV panel shows moving ideas only, promoted first, capped', () => {
  const items = [w('p1', 'prototyping'), w('b1', 'brainstorming', { reaction: 'promote' }), w('b2', 'brainstorming'), w('x', 'parked'), w('y', 'brainstorming', { reaction: 'not_interested' }), w('b3', 'brainstorming'), w('b4', 'brainstorming')];
  const t = tvPanel(items, 3);
  assert.deepEqual(t.rows.map((r) => r.key), ['b1', 'p1', 'b2']);
  assert.equal(t.more, 2);
  assert.equal(tvPanel([]).any, false);
  assert.equal(tvPanel([w('x', 'parked')]).any, true);
});
