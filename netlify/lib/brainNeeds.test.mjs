import { test } from 'node:test';
import assert from 'node:assert/strict';
import { linksIn, loadNeeds, needsFrom } from './brainNeeds.mjs';
import { callTool, TOOLS } from './brainMcp.mjs';

const ME = '11111111-1111-1111-1111-111111111111';
const node = (id, extra = {}) => ({ id, key: id, kind: 'session', title: id, parent_id: 'p1', owner_id: ME, status: 'waiting', visibility: 'household', attrs: {}, last_seen_at: '2026-12-03T19:00:00Z', ...extra });
const ev = (node_id, at, extra = {}) => ({ id: `${node_id}-${at}`, node_id, at, type: 'reply', summary: null, next_owner: null, next_line: null, private: false, ...extra });
const NOW = Date.parse('2026-12-03T19:30:00Z');

const NODES = [
  { ...node('p1', { kind: 'repo', title: 'elliotmai/cattle-graph', parent_id: null, status: null }) },
  node('ask', { title: 'Fix crawler errors', attrs: { url: 'https://claude.ai/code/project/chan_x?thread=cmsg_aaaaaaaaaaaa' } }),
  node('held', { title: 'Chicken RFID page', attrs: { held_at: '2026-12-03T10:00:00Z' } }),
  node('done', { title: 'Answered thing' }),
];
const EVENTS = [
  ev('ask', '2026-12-03T19:10:00Z', { summary: 'I need the AWS connector signed in again. See https://claude.ai/settings/connectors.', next_owner: 'you', next_line: 'Sign in to the AWS connector again in claude.ai settings.' }),
  ev('held', '2026-12-02T10:00:00Z', { next_owner: 'you', next_line: 'Test the coop screen' }),
  ev('done', '2026-12-03T18:00:00Z', { next_owner: 'you', next_line: 'Pick a color' }),
  ev('done', '2026-12-03T18:05:00Z', { type: 'prompt', summary: 'blue', next_owner: 'claude', private: true }),
];

test('needs_you lists open asks with their links, and held ones apart', () => {
  const { open, held } = needsFrom(NODES, EVENTS, ME, NOW);
  assert.equal(open.length, 1);
  assert.equal(open[0].title, 'Fix crawler errors');
  assert.equal(open[0].where, 'cattle-graph');
  assert.equal(open[0].link, 'https://claude.ai/code/project/chan_x?thread=cmsg_aaaaaaaaaaaa');
  assert.deepEqual(open[0].links, ['https://claude.ai/settings/connectors']);
  assert.match(open[0].said, /AWS connector/);
  assert.equal(held.length, 1);
  assert.equal(held[0].title, 'Chicken RFID page');
  assert.ok(held[0].held_at);
});

test('links are read out of text without trailing punctuation', () => {
  assert.deepEqual(linksIn('Review PR https://github.com/a/b/pull/4.', '(https://x.dev/y)'), ['https://github.com/a/b/pull/4', 'https://x.dev/y']);
});

test('reads only the key person’s rows and answers through the tool', async () => {
  const seen = [];
  const call = async (path) => {
    seen.push(path);
    if (path.startsWith('/rest/v1/rpc/key_user')) return new Response(JSON.stringify(ME), { status: 200 });
    if (path.startsWith('/rest/v1/nodes') && path.includes('owner_id=eq.')) return new Response(JSON.stringify(NODES.slice(1)));
    if (path.startsWith('/rest/v1/nodes')) return new Response(JSON.stringify(NODES.slice(0, 1)));
    if (path.startsWith('/rest/v1/events')) return new Response(JSON.stringify(EVENTS));
    return new Response('{}', { status: 404 });
  };
  const r = await loadNeeds(call, 'h', NOW);
  assert.equal(r.status, 200);
  assert.ok(seen.filter((p) => p.startsWith('/rest/v1/') && !p.includes('/rpc/') && !p.includes('id=in.')).every((p) => p.includes(`owner_id=eq.${ME}`)));
  assert.ok(TOOLS.some((t) => t.name === 'needs_you' && t.annotations.readOnlyHint));
  const out = await callTool('needs_you', {}, { call, h: 'h' });
  assert.equal(out.structuredContent.open.length, 1);
  assert.equal(JSON.parse(out.content[0].text).held.length, 1);
});
