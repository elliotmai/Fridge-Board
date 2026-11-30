import { test } from 'node:test';
import assert from 'node:assert/strict';
import { claimsFor } from './actions/person.mjs';
import { draftKey, draftText, ACTION_TOOLS } from './actions/index.mjs';
import { isDate, isLocalDateTime, isTime, isTimeZone, listOf, todayIn } from './actions/util.mjs';
import { commitRows, detailText, planEvent, planIdea, planStay, planTravel, planTrip, resolveTravellers, tripRows, tripsList } from './actions/wander.mjs';
import { recipeSummary } from './actions/kitchen.mjs';

const ELI = 'u-eli', NATE = 'u-nate', OBI = 'u-obi';
const trip = {
  id: 't1', name: 'Lisbon', destination: 'Lisbon, Portugal', start_date: '2027-03-12', end_date: '2027-03-19', timezone: 'Europe/Lisbon',
  travellers: [{ id: ELI, name: 'Eli Mai' }, { id: NATE, name: 'Nate' }], observers: [{ id: OBI, name: 'Obi' }],
};
const trips = [trip, { ...trip, id: 't0', name: 'Old', start_date: '2025-01-01', end_date: '2025-01-05' }];

test('checks for dates, times, zones and lists', () => {
  assert.ok(isDate('2027-02-28'));
  assert.ok(!isDate('2027-02-30'));
  assert.ok(isTime('07:05') && !isTime('24:00') && !isTime('7:05'));
  assert.ok(isLocalDateTime('2027-03-12T07:05'));
  assert.ok(!isLocalDateTime('2027-03-12 07:05') && !isLocalDateTime('2027-03-12T07:05:00Z'));
  assert.ok(isTimeZone('Europe/Lisbon') && !isTimeZone('Mars/Olympus'));
  assert.deepEqual(listOf('me'), ['me']);
  assert.deepEqual(listOf(undefined), []);
  assert.equal(todayIn('UTC', Date.UTC(2026, 10, 30, 1)), '2026-11-30');
});

test('a person acts with the claims Supabase would give them', () => {
  assert.deepEqual(claimsFor({ uid: ELI, email: 'e@x.com' }), { sub: ELI, role: 'authenticated', aud: 'authenticated', email: 'e@x.com', is_anonymous: false });
});

test('trips: upcoming first, past ones only when asked, filtered by words', () => {
  assert.deepEqual(tripsList(trips, { today: '2026-11-30' }).map((t) => t.id), ['t1']);
  assert.deepEqual(tripsList(trips, { today: '2026-11-30', includePast: true }).map((t) => t.id), ['t0', 't1']);
  assert.deepEqual(tripsList(trips, { today: '2026-11-30', query: 'portugal' }).map((t) => t.id), ['t1']);
});

test('travellers by first name, full name or "me"; unknown names are refused with the list', () => {
  assert.deepEqual(resolveTravellers(trip, ['me', 'nate'], ELI).ids, [ELI, NATE]);
  assert.deepEqual(resolveTravellers(trip, ['Eli Mai'], NATE).ids, [ELI]);
  assert.deepEqual(resolveTravellers(trip, [], NATE).ids, [NATE]);
  assert.match(resolveTravellers(trip, ['Zed'], ELI).error, /No traveller.*Eli Mai, Nate/);
});

const flight = { trip_id: 't1', travelers: ['me', 'Nate'], number: 'AA 1234', from: 'DFW', to: 'LIS', depart_at: '2027-03-12T07:05', depart_tz: 'America/Chicago', arrive_at: '2027-03-12T21:40', arrive_tz: 'Europe/Lisbon', notes: 'Record ABC123' };

test('a flight drafts in exactly the shape Wander writes', () => {
  const out = planTravel(flight, { trips, uid: ELI });
  assert.equal(out.error, undefined);
  assert.deepEqual(out.plan.data, {
    trip_id: 't1', traveler_ids: [ELI, NATE], transport: 'flight', number: 'AA 1234', from: 'DFW', to: 'LIS',
    depart_at: '2027-03-12T07:05', arrive_at: '2027-03-12T21:40', depart_tz: 'America/Chicago', arrive_tz: 'Europe/Lisbon', notes: 'Record ABC123',
  });
  assert.match(out.summary, /"Lisbon", travel for Eli Mai, Nate/);
  assert.match(out.summary, /Flight AA 1234: DFW → LIS/);
  assert.deepEqual(out.warnings, []);
});

test('a flight already on the trip, or far outside it, is flagged', () => {
  const existing = [{ number: 'AA1234', depart_at: '2027-03-12T07:05' }];
  assert.match(planTravel(flight, { trips, uid: ELI, existing }).warnings[0], /already has AA 1234/);
  assert.match(planTravel({ ...flight, depart_at: '2027-04-01T07:05' }, { trips, uid: ELI }).warnings[0], /after the trip ends/);
});

test('bad flight input is refused with a reason', () => {
  assert.match(planTravel({ ...flight, depart_at: '12 March 7am' }, { trips, uid: ELI }).error, /YYYY-MM-DDTHH:mm/);
  assert.match(planTravel({ ...flight, depart_tz: 'CST' }, { trips, uid: ELI }).error, /IANA/);
  assert.match(planTravel({ ...flight, depart_at: undefined }, { trips, uid: ELI }).error, /depart_at is needed/);
  assert.match(planTravel({ ...flight, trip_id: 'nope' }, { trips, uid: ELI }).error, /No trip/);
});

test('someone who only follows a trip cannot add to it, but can float an idea', () => {
  assert.match(planTravel(flight, { trips, uid: OBI }).error, /follow "Lisbon" but don't travel/);
  assert.match(planEvent({ trip_id: 't1', date: '2027-03-13', title: 'Tram 28' }, { trips, uid: OBI }).error, /don't travel/);
  assert.equal(planIdea({ trip_id: 't1', title: 'Fado night' }, { trips, uid: OBI }).error, undefined);
});

test('stays and events: dates checked, everyone by default, outside-the-trip flagged', () => {
  assert.match(planStay({ trip_id: 't1', name: 'Hotel', check_in: '2027-03-19', check_out: '2027-03-12' }, { trips, uid: ELI }).error, /before check_in/);
  const stay = planStay({ trip_id: 't1', name: 'Memmo Alfama', check_in: '2027-03-12', check_in_time: '15:00', check_out: '2027-03-19' }, { trips, uid: ELI });
  assert.deepEqual(stay.plan.data.traveler_ids, [ELI]);
  const ev = planEvent({ trip_id: 't1', date: '2027-03-25', title: 'Sintra', time: '09:00' }, { trips, uid: ELI });
  assert.deepEqual(ev.plan.data.assigned_to, ['__all__']);
  assert.equal(ev.plan.data.timezone, 'Europe/Lisbon');
  assert.match(ev.warnings[0], /outside the trip/);
  assert.deepEqual(planEvent({ trip_id: 't1', date: '2027-03-13', title: 'Surf', for: ['Nate'] }, { trips, uid: ELI }).plan.data.assigned_to, [NATE]);
});

test('a confirmed plan writes the record and a History entry that can undo it', () => {
  const { plan } = planTravel(flight, { trips, uid: ELI });
  const rows = commitRows(plan, { key: 'k'.repeat(20), uid: ELI, actorName: 'Eli Mai', now: 1000 });
  assert.equal(rows.record.collection, 'trip_legs');
  assert.equal(rows.record.id, 'k'.repeat(20));
  assert.deepEqual(rows.record.data.created_at, { $ts: 1000 });
  assert.equal(rows.record.data.created_by, ELI);
  assert.equal(rows.activity.collection, 'trip_activity');
  assert.deepEqual(rows.activity.data.undo, { ops: [{ op: 'delete', collection: 'trip_legs', docId: 'k'.repeat(20) }] });
  assert.match(rows.activity.data.summary, /Added Flight AA 1234 DFW → LIS \(via Hive chat\)/);
  const idea = commitRows(planIdea({ trip_id: 't1', title: 'Fado' }, { trips, uid: ELI }).plan, { key: 'i'.repeat(20), uid: ELI, now: 1 });
  assert.deepEqual(idea.record.data.liked_by, [ELI]);
});

test("a trip's detail lists every traveller's legs in order, legacy ones too", () => {
  const out = detailText(trip, [
    { collection: 'trip_legs', data: { transport: 'flight', number: 'TP2', from: 'LIS', to: 'DFW', depart_at: '2027-03-19T10:00', traveler_ids: [NATE] } },
    { collection: 'travel_details', data: { user_id: ELI, legs: [{ transport: 'flight', number: 'AA1', from: 'DFW', to: 'LIS', depart_at: '2027-03-12T07:05' }] } },
    { collection: 'itinerary_events', data: { date: '2027-03-13', title: 'Tram 28', time: '10:00' } },
  ]);
  assert.ok(out.indexOf('AA1') < out.indexOf('TP2'));
  assert.match(out, /AA1 DFW → LIS.*Eli Mai/);
  assert.match(out, /2027-03-13 10:00 · Tram 28/);
});

test('a recipe draft says what KitchenHub would save, and flags one it already has', () => {
  const r = { name: 'Garlic Shrimp', servings: 2, prepTime: 10, cookTime: 75, difficulty: 'easy', ingredients: [{ text: '1 lb shrimp' }], instructions: ['Cook.'], tags: ['seafood'], sourceUrl: 'https://instagram.com/reel/x' };
  const { summary, warnings } = recipeSummary(r, { id: 'a', name: 'Garlic shrimp' });
  assert.match(summary, /serves 2 · prep 10m, cook 1h 15m · easy/);
  assert.match(summary, /1 ingredient: 1 lb shrimp/);
  assert.match(warnings[0], /already has "Garlic shrimp"/);
});

test('drafts: a stable key per draft, and the text tells Claude to wait for a yes', () => {
  const id = '11111111-2222-3333-4444-555555555555';
  assert.equal(draftKey(id), draftKey(id));
  assert.match(draftKey(id), /^[0-9a-f]{20}$/);
  const t = draftText({ id }, { summary: 'Add X', warnings: ['Careful'] });
  assert.match(t, /Check: Careful/);
  assert.match(t, new RegExp(`Draft id: ${id}`));
  assert.match(t, /only after they say yes/);
  const writeTool = ACTION_TOOLS.find((x) => x.name === 'wander_add_travel');
  assert.match(writeTool.description, /only a draft/);
  assert.equal(ACTION_TOOLS.at(-1).name, 'confirm');
});

test('a new trip drafts as Wander makes one, with named friends as travellers', () => {
  const people = [{ id: NATE, name: 'Nate' }, { id: OBI, name: 'Obi Wan' }];
  const out = planTrip({ name: 'Austin', destination: 'Austin, TX', start_date: '2026-12-05', end_date: '2026-12-07', travelers: ['me', 'nate', 'Obi'] }, { uid: ELI, people, trips });
  assert.equal(out.error, undefined);
  assert.deepEqual(out.plan.member_ids, [NATE, OBI]);
  assert.equal(out.plan.data.timezone, 'America/Chicago');
  assert.match(out.summary, /Travellers: you \(owner\), Nate, Obi Wan/);
  assert.match(planTrip({ name: 'X', destination: 'Y', travelers: ['Zed'] }, { uid: ELI, people, trips }).error, /No Wander friend called "Zed".*Nate, Obi Wan/);
  assert.match(planTrip({ name: 'X', destination: 'Y', start_date: '2026-12-07', end_date: '2026-12-05' }, { uid: ELI }).error, /before start_date/);
  assert.match(planTrip({ name: 'X', destination: 'Y', timezone: 'CST' }, { uid: ELI }).error, /IANA/);
  assert.match(planTrip({ name: 'lisbon', destination: 'Lisbon', start_date: '2027-03-12' }, { uid: ELI, trips }).warnings[0], /already have a trip called "Lisbon"/);

  const rows = tripRows(out.plan, { key: 'k'.repeat(20), uid: ELI, actorName: 'Eli', now: 5 });
  assert.deepEqual(rows.map((r) => `${r.collection}/${r.id}`), ['trips/' + 'k'.repeat(20), `trip_members/${'k'.repeat(20)}m0`, `trip_members/${'k'.repeat(20)}m1`, `trip_members/${'k'.repeat(20)}m2`, `trip_activity/${'k'.repeat(20)}a`]);
  assert.equal(rows[0].data.created_by, ELI);
  assert.equal(rows[1].data.role, 'owner');
  assert.deepEqual(rows[2].data, { trip_id: 'k'.repeat(20), user_id: NATE, role: 'member', created_at: { $ts: 5 } });
});

import { changeActivity, planChange, summaryText } from './actions/wander.mjs';
import { mealChange, mealLine, mealsList } from './actions/kitchen.mjs';
import { choresText } from './actions/farm.mjs';
import { busyOf, freeSlots, zonedInstant } from './actions/calendar.mjs';
import { decisionsText } from './actions/decisions.mjs';
import { decisionFrom } from './brainMcp.mjs';

test('a change to a Wander record lists old → new and logs an undo of just those fields', () => {
  const item = { collection: 'itinerary_events', id: 'e1', data: { trip_id: 't1', date: '2027-03-13', title: 'Tram 28', time: '10:00' } };
  const out = planChange({ id: 'e1', changes: { time: '11:30', title: 'Tram 28 to Alfama' } }, { item, trip, uid: ELI });
  assert.deepEqual(out.plan.patch, { time: '11:30', title: 'Tram 28 to Alfama' });
  assert.deepEqual(out.plan.prev, { time: '10:00', title: 'Tram 28' });
  assert.match(out.summary, /time: 10:00 → 11:30/);
  const act = changeActivity(out.plan, { key: 'k'.repeat(20), uid: ELI, actorName: 'Eli', now: 9 });
  assert.deepEqual(act.data.undo, { ops: [{ op: 'update', collection: 'itinerary_events', docId: 'e1', data: { time: '10:00', title: 'Tram 28' } }] });
  assert.equal(act.data.action, 'update');

  assert.match(planChange({ id: 'e1', changes: { colour: 'red' } }, { item, trip, uid: ELI }).error, /isn't something the chat can change/);
  assert.match(planChange({ id: 'e1', changes: { time: '25:00' } }, { item, trip, uid: ELI }).error, /isn't valid/);
  assert.match(planChange({ id: 'e1', changes: { title: '' } }, { item, trip, uid: ELI }).error, /can't be cleared/);
  assert.match(planChange({ id: 'e1', changes: { time: '10:00' } }, { item, trip, uid: ELI }).error, /changes nothing/);
  assert.match(planChange({ id: 'e1', changes: { time: '11:00' } }, { item, trip, uid: OBI }).error, /don't travel/);
});

test('removing a record logs a set-back undo; a trip is only removed when empty', () => {
  const item = { collection: 'trip_accommodations', id: 's1', data: { trip_id: 't1', name: 'Memmo', check_in: '2027-03-12', check_out: '2027-03-19' } };
  const out = planChange({ id: 's1', remove: true }, { item, trip, uid: ELI });
  const act = changeActivity(out.plan, { key: 'k'.repeat(20), uid: ELI, now: 1 });
  assert.deepEqual(act.data.undo.ops[0], { op: 'set', collection: 'trip_accommodations', docId: 's1', data: item.data });
  const t = { collection: 'trips', id: 't1', data: { name: 'Lisbon' } };
  assert.match(planChange({ id: 't1', remove: true }, { item: t, trip, uid: ELI }).error, /still has travel/);
  assert.equal(planChange({ id: 't1', remove: true }, { item: t, trip, uid: ELI, empty: true }).plan.kind, 'item-remove');
  const legItem = { collection: 'trip_legs', id: 'l1', data: { trip_id: 't1', traveler_ids: [ELI], depart_at: '2027-03-12T07:05' } };
  assert.deepEqual(planChange({ id: 'l1', travelers: ['me', 'Nate'] }, { item: legItem, trip, uid: ELI }).plan.patch, { traveler_ids: [ELI, NATE] });
});

test('a trip summary shows arrivals, nights with no stay and empty days', () => {
  const t = { ...trip, start_date: '2027-03-12', end_date: '2027-03-15' };
  const out = summaryText(t, [
    { collection: 'trip_legs', data: { transport: 'flight', number: 'AA1', from: 'DFW', to: 'LIS', depart_at: '2027-03-11T18:00', arrive_at: '2027-03-12T09:00', traveler_ids: [ELI] } },
    { collection: 'trip_accommodations', data: { name: 'Memmo', check_in: '2027-03-12', check_out: '2027-03-14' } },
    { collection: 'itinerary_events', data: { date: '2027-03-13', title: 'Tram 28', time: '10:00' } },
    { collection: 'brainstorm_ideas', data: { title: 'Fado', liked_by: [ELI, NATE] } },
  ], { today: '2027-03-01' });
  assert.match(out, /3 nights, starts in 11 days/);
  assert.match(out, /Eli Mai: arrives with flight AA1 DFW → LIS at 2027-03-12 09:00; no return added yet/);
  assert.match(out, /Nate: no travel added yet/);
  assert.match(out, /Nights with no stay: 2027-03-14/);
  assert.match(out, /2027-03-12: nothing planned/);
  assert.match(out, /2027-03-13: 10:00 Tram 28/);
  assert.match(out, /Fado \(2\)/);
});

test('meals: in day and sitting order, and a change says what it does', () => {
  const ms = mealsList([{ id: 'b', date: '2026-12-02', mealType: 'dinner', recipeName: 'Chili' }, { id: 'a', date: '2026-12-02', mealType: 'lunch', recipeName: 'Soup' }]);
  assert.deepEqual(ms.map((m) => m.id), ['a', 'b']);
  assert.match(mealLine({ ...ms[1], servings: 4 }), /2026-12-02 Wed dinner: Chili \(serves 4\) · id b/);
  const c = mealChange({ date: '2026-12-02', mealType: 'dinner', servings: 4, status: 'planned' }, { date: '2026-12-03', servings: 6 });
  assert.deepEqual(c.patch, { date: '2026-12-03', servings: 6 });
  assert.match(c.said.join('; '), /move it from 2026-12-02 to 2026-12-03; serve 6 instead of 4/);
  assert.equal(mealChange({ date: '2026-12-02', mealType: 'dinner' }, { date: '2026-12-02' }), null);
});

test('chores by time of day', () => {
  const t = choresText([{ id: 'c1', title: 'Let the hens out', slot: 'morning', done: true }, { id: 'c2', title: 'Close the coop', slot: 'evening' }]);
  assert.match(t, /1 of 2 chores still to do/);
  assert.match(t, /Morning:\n- \[x\] Let the hens out · id c1/);
  assert.match(t, /Evening:\n- \[ \] Close the coop · id c2/);
});

test('free time together: waking hours, clear of both calendars', () => {
  const tz = 'America/Chicago';
  assert.equal(new Date(zonedInstant('2026-12-01', '08:00', tz)).toISOString(), '2026-12-01T14:00:00.000Z');
  assert.equal(new Date(zonedInstant('2027-07-01', '08:00', tz)).toISOString(), '2027-07-01T13:00:00.000Z');
  const busy = [
    ...busyOf([{ start: '2026-12-01T09:00:00-06:00', end: '2026-12-01T17:00:00-06:00' }], { tz }),
    ...busyOf([{ start: '2026-12-01T18:00:00-06:00', end: '2026-12-01T19:30:00-06:00' }, { allDay: true, start: '2026-12-02', end: '2026-12-03' }], { tz }),
  ];
  const slots = freeSlots(busy, { from: '2026-12-01', days: 2, tz, minutes: 60, now: Date.parse('2026-12-01T06:00:00Z') });
  assert.deepEqual(slots.map(([s, e]) => [new Date(s).toISOString(), new Date(e).toISOString()]), [
    ['2026-12-01T14:00:00.000Z', '2026-12-01T15:00:00.000Z'],
    ['2026-12-01T23:00:00.000Z', '2026-12-02T00:00:00.000Z'],
    ['2026-12-02T01:30:00.000Z', '2026-12-02T04:00:00.000Z'],
    ['2026-12-02T14:00:00.000Z', '2026-12-03T04:00:00.000Z'],
  ]);
  const allDay = busyOf([{ allDay: true, start: '2026-12-02', end: '2026-12-03' }], { tz, allDay: true });
  assert.equal(freeSlots(allDay, { from: '2026-12-02', days: 1, tz, now: 0 }).length, 0);
});

test('decisions: recorded ones first, then the moments; decide files under decision.<topic>', () => {
  assert.equal(decisionsText([], []), 'No decisions recorded yet.');
  assert.match(decisionsText([{ title: 'Two more goats', body: 'In spring', subject: 'decision.goats', at: '2026-11-30T00:00:00Z', who: 'Eli' }], []), /Two more goats \(2026-11-30, Eli\)/);
  const d = decisionFrom({ decision: 'Lisbon in March', topic: 'Lisbon Trip!' });
  assert.equal(d.subject, 'decision.lisbon-trip');
  assert.equal(d.p.event.type, 'decision');
  assert.deepEqual(d.p.knowledge[0], { subject: 'decision.lisbon-trip', title: 'Lisbon in March', body: 'Lisbon in March', source_url: undefined });
  assert.match(decisionFrom({ decision: 'x' }).error, /topic/);
});
