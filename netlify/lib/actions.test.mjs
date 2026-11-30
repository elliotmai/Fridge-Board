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
