import test from 'node:test';
import assert from 'node:assert/strict';
import { eventPages, pages } from './paging.js';

// 2300 events, newest first; ids count down, a few share one timestamp.
const rows = Array.from({ length: 2300 }, (_, i) => ({ id: 2300 - i, at: `2026-12-03T10:${String(59 - Math.floor(i / 40)).padStart(2, '0')}:00+00:00` }));

/** A stand-in for the query builder: understands the position filter, range and limit. */
function fake({ refuseOr = false } = {}) {
  const calls = [];
  const make = () => {
    let from = null;
    let range = null;
    let lim = null;
    const q = {
      or(f) {
        const m = /at\.lt\.(.+?),and\(at\.eq\.(.+?),id\.lt\.(\d+)\)/.exec(f);
        from = { at: m[1], id: Number(m[3]) };
        return q;
      },
      order: () => q,
      limit(n) { lim = n; return q; },
      range(a, b) { range = [a, b]; return q; },
      then(res, rej) {
        calls.push({ from, range, lim });
        if (refuseOr && from) return Promise.resolve({ data: null, error: { message: 'refused' } }).then(res, rej);
        let out = rows;
        if (from) out = rows.filter((r) => r.at < from.at || (r.at === from.at && r.id < from.id));
        out = range ? out.slice(range[0], range[1] + 1) : out.slice(0, lim);
        return Promise.resolve({ data: out, error: null }).then(res, rej);
      },
    };
    return q;
  };
  return { make, calls };
}

test('eventPages reads every page by position, never skipping rows with OFFSET', async () => {
  const f = fake();
  const out = await eventPages(f.make, 5);
  assert.equal(out.length, 2300);
  assert.equal(new Set(out.map((r) => r.id)).size, 2300, 'no row twice, none missed');
  assert.equal(f.calls.length, 3);
  assert.ok(f.calls.every((c) => !c.range), 'no OFFSET paging');
});

test('eventPages falls back to OFFSET paging if the position filter is refused', async () => {
  const f = fake({ refuseOr: true });
  const out = await eventPages(f.make, 5);
  assert.equal(out.length, 2300);
  assert.equal(new Set(out.map((r) => r.id)).size, 2300);
});

test('eventPages stops at max pages', async () => {
  assert.equal((await eventPages(fake().make, 2)).length, 2000);
});

test('pages reads on until a short page', async () => {
  const make = () => ({ range: (a, b) => Promise.resolve({ data: rows.slice(a, b + 1), error: null }) });
  assert.equal((await pages(make, 5)).length, 2300);
});
