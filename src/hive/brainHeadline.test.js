import { test } from 'node:test';
import assert from 'node:assert/strict';
import { headline, shortSummary } from './brainHeadline.js';

test('shortSummary keeps the first clause, a few words', () => {
  assert.equal(shortSummary('PR #80 is merged, so the orbits have more room on both the TV and the Brain page.'), 'PR #80 is merged');
  assert.equal(shortSummary("I found I80 in the catalog. It's GOET I-80."), 'Found I80');
  assert.equal(shortSummary('Got your picks. Bloodline is linked.'), 'Got your picks');
  assert.equal(shortSummary('The request to Rooster closed before anything ran, so the name index still is not there'), 'The request to Rooster');
  assert.equal(shortSummary(''), '');
});

test('headline: the event’s own words first', () => {
  assert.equal(headline({ type: 'reply', headline: 'Merged orbit spacing fix', summary: 'Long text' }), 'Merged orbit spacing fix');
  assert.equal(headline({ type: 'done', payload: { headline: 'Linked 18 bulls' } }), 'Linked 18 bulls');
});

test('headline: derived from the session when the event has no words', () => {
  const node = { title: 'Plan cattle breedings' };
  assert.equal(headline({ type: 'start' }, { node }), 'Started Plan cattle breedings');
  assert.equal(headline({ type: 'reply', headline: 'Shipped Hive #81, cleared 4 open items' }), 'Shipped Hive #81');
  assert.equal(headline({ type: 'reply', headline: 'Shipped feed summaries with Needs me work' }), 'Shipped feed summaries');
  assert.equal(headline({ type: 'subagent_stop' }, { node: { title: 'Explore' } }), 'Subagent done: Explore');
  assert.equal(headline({ type: 'end' }, { node }), '');
  assert.equal(headline({ type: 'reply' }, { node }), '');
  assert.equal(headline({ type: 'prompt', summary: 'secret' }), 'New message');
});

test('headline: an answer names what it answered', () => {
  const events = [
    { node_id: 's', at: '2026-12-03T10:00:00Z', type: 'reply', next_owner: 'you', next_line: 'Pick a design' },
    { node_id: 'x', at: '2026-12-03T10:30:00Z', type: 'reply', next_owner: 'you', next_line: 'Other work' },
  ];
  assert.equal(headline({ node_id: 's', at: '2026-12-03T11:00:00Z', type: 'answered' }, { events }), 'Answered: Pick a design');
  assert.equal(headline({ node_id: 'q', at: '2026-12-03T11:00:00Z', type: 'answered' }, { events }), 'You answered');
});
