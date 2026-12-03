import { test } from 'node:test';
import assert from 'node:assert/strict';
import { tidyHeadline, wantsHeadline, withHeadline, writeHeadline } from './brainHeadline.mjs';

const fake = (text, seen = []) => ({ messages: { create: async (req) => { seen.push(req); return { stop_reason: 'end_turn', content: [{ type: 'text', text }] }; } } });

test('tidyHeadline: one line, no quotes or end period, short', () => {
  assert.equal(tidyHeadline('"Merged orbit spacing fix."\nmore'), 'Merged orbit spacing fix');
  assert.equal(tidyHeadline('Headline: Linked bulls'), 'Linked bulls');
  assert.equal(tidyHeadline('Shipped feed summaries with Needs me work'), 'Shipped feed summaries');
  assert.equal(tidyHeadline('Shipped Hive #81, cleared 4 open items'), 'Shipped Hive #81');
  assert.ok(tidyHeadline('word '.repeat(40)).split(' ').length <= 4);
  assert.equal(tidyHeadline(null), '');
});

test('wantsHeadline: only public events with a summary and no headline yet', () => {
  assert.equal(wantsHeadline({ type: 'reply', summary: 'Did it' }), true);
  assert.equal(wantsHeadline({ type: 'reply', summary: '' }), false);
  assert.equal(wantsHeadline({ type: 'prompt', summary: 'secret' }), false);
  assert.equal(wantsHeadline({ type: 'reply', summary: 'x', private: true }), false);
  assert.equal(wantsHeadline({ type: 'reply', summary: 'x' }, { privateReport: true }), false);
  assert.equal(wantsHeadline({ type: 'reply', summary: 'x', payload: { headline: 'Has one' } }), false);
});

test('withHeadline: Claude writes one from the summary', async () => {
  const seen = [];
  const p = await withHeadline({ node: { key: 's' }, event: { type: 'reply', summary: 'PR #80 is merged, so the orbits have more room.' } }, { claude: fake('Merged orbit spacing fix.', seen) });
  assert.equal(p.event.payload.headline, 'Merged orbit spacing fix');
  assert.equal(seen[0].model, 'claude-haiku-5-5');
  assert.match(seen[0].messages[0].content, /PR #80/);
});

test('withHeadline: keeps the reporter’s own and never calls for private or prompts', async () => {
  const never = { messages: { create: async () => { throw new Error('should not call'); } } };
  const own = await withHeadline({ event: { type: 'reply', summary: 'x', payload: { headline: '  Linked bulls. ' } } }, { claude: never });
  assert.equal(own.event.payload.headline, 'Linked bulls');
  const prompt = { event: { type: 'prompt', summary: 'secret' } };
  assert.equal(await withHeadline(prompt, { claude: never }), prompt);
  const priv = { visibility: 'private', event: { type: 'reply', summary: 'x' } };
  assert.equal(await withHeadline(priv, { claude: never }), priv);
  const none = { node: { key: 's' } };
  assert.equal(await withHeadline(none, { claude: never }), none);
});

test('writeHeadline: a failure or refusal leaves no headline', async () => {
  assert.equal(await writeHeadline('x', { claude: { messages: { create: async () => { throw new Error('down'); } } } }), '');
  assert.equal(await writeHeadline('x', { claude: { messages: { create: async () => ({ stop_reason: 'refusal', content: [] }) } } }), '');
});
