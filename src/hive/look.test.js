import { test } from 'node:test';
import assert from 'node:assert/strict';
import { gridFor } from './look.js';

const look = { cols: 'auto', iconSize: 'm', labels: true, density: 'comfortable' };

test('rows and columns depend on the size class, not exact pixels', () => {
  const a = gridFor(390, 700, look), b = gridFor(390, 640, look), c = gridFor(430, 760, look);
  assert.deepEqual([a.cols, a.rows], [4, 6]);
  assert.deepEqual([b.cols, b.rows], [4, 6]);
  assert.deepEqual([c.cols, c.rows], [4, 6]);
  assert.ok(b.icon <= a.icon); // a shorter screen shrinks icons, not rows
});

test('a chosen column count wins; a very short screen drops rows', () => {
  assert.equal(gridFor(390, 700, { ...look, cols: '5' }).cols, 5);
  assert.ok(gridFor(800, 200, look).rows < 5);
});
