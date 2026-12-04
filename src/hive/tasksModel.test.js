import { test } from 'node:test';
import assert from 'node:assert/strict';
import { dueLabel, groupTasks, parseTaskLine } from './tasksModel.js';

const NOW = new Date(2026, 11, 4, 10, 0); // Friday Dec 4

test('a day word in a typed task becomes its due date', () => {
  assert.deepEqual(parseTaskLine('buy hay tomorrow', NOW), { title: 'buy hay', due: '2026-12-05' });
  assert.deepEqual(parseTaskLine('call the vet', NOW), { title: 'call the vet', due: null });
  assert.equal(parseTaskLine('renew tags Dec 20', NOW).due, '2026-12-20');
  assert.deepEqual(parseTaskLine('   ', NOW), { title: '', due: null });
});

test('due dates read plainly', () => {
  assert.equal(dueLabel('2026-12-04', '2026-12-04'), 'Today');
  assert.equal(dueLabel('2026-12-05', '2026-12-04'), 'Tomorrow');
  assert.equal(dueLabel('2026-12-01', '2026-12-04'), '3 days late');
  assert.equal(dueLabel('2026-12-20', '2026-12-04'), 'Dec 20');
  assert.equal(dueLabel(null, '2026-12-04'), '');
});

test('tasks group by when they are due, finished last', () => {
  const t = (id, due, done = false) => ({ id, title: id, due, done, done_at: done ? '2026-12-03T10:00:00Z' : null });
  const groups = groupTasks([t('a', '2026-12-01'), t('b', '2026-12-04'), t('c', '2026-12-08'), t('d', '2026-12-30'), t('e', null), t('f', '2026-12-04', true)], '2026-12-04');
  assert.deepEqual(groups.map((g) => g.key), ['late', 'today', 'soon', 'later', 'none', 'done']);
  assert.deepEqual(groups.find((g) => g.key === 'done').tasks.map((x) => x.id), ['f']);
});
