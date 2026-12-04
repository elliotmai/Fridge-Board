import { test } from 'node:test';
import assert from 'node:assert/strict';
import { counts, ideasToday, latestIdea, sections, tvPanel } from './workshopModel.js';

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

import { claudeNotes } from './workshopModel.js';
test('Claude’s notes are read from claude.* facts, newest journal first, superseded ignored', () => {
  const k = (subject, body, extra = {}) => ({ id: subject, subject, body, status: 'current', created_at: '2026-12-03T10:00:00Z', ...extra });
  const n = claudeNotes([
    k('claude.note', ' Curious about hay prices. '), k('claude.thinking', 'How a TV can feel calm\nsecond line'),
    k('claude.interests', '- cattle genetics\n* kitchen timers\n\n'), k('claude.unfinished', '- journal page'),
    k('claude.journal.2026-12-02', 'Quiet day.'), k('claude.journal.2026-12-03', 'Built the bench.'),
    k('claude.journal.2026-12-04', 'old', { status: 'superseded' }), k('decision.goats', 'ignored'),
  ]);
  assert.equal(n.note, 'Curious about hay prices.');
  assert.equal(n.thinking, 'How a TV can feel calm');
  assert.deepEqual(n.interests, ['cattle genetics', 'kitchen timers']);
  assert.deepEqual(n.unfinished, ['journal page']);
  assert.deepEqual(n.journal.map((j) => j.date), ['2026-12-03', '2026-12-02']);
  assert.deepEqual(claudeNotes([]), { note: '', thinking: '', interests: [], unfinished: [], journal: [] });
});

test('latestIdea is the newest added one the household has not turned down; ideasToday counts since local midnight', () => {
  const items = [
    w('old', 'shipped', { created_at: '2026-12-01T10:00:00Z', updated_at: '2026-12-03T11:00:00Z' }),
    w('new', 'brainstorming', { created_at: '2026-12-03T09:00:00Z', updated_at: '2026-12-03T09:00:00Z' }),
    w('no', 'brainstorming', { created_at: '2026-12-03T10:30:00Z', reaction: 'not_interested' }),
  ];
  assert.equal(latestIdea(items).key, 'new');
  assert.equal(latestIdea([]), null);
  const noon = new Date(2026, 11, 3, 12).getTime();
  const at = (h) => new Date(2026, 11, 3, h).toISOString();
  assert.equal(ideasToday([w('a', 'parked', { created_at: at(8) }), w('b', 'parked', { created_at: new Date(2026, 11, 2, 23).toISOString() })], noon), 1);
});
