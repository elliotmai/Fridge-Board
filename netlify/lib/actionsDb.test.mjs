/*
 * The chatbot's tools against a real database with every migration loaded:
 * acting as a person through `hive_actor`, drafts, confirming once, and the
 * apps' own guards. Skipped unless HIVE_TEST_DATABASE_URL names a superuser
 * connection to such a database (supabase/tests/run.sh's, kept), e.g.
 *   HIVE_TEST_DATABASE_URL=postgres://postgres@localhost/hive_test
 * The test sets hive_actor's password and logs in as it, the way the site does.
 */
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import postgres from 'postgres';
import { callAction, contextFor } from './actions/index.mjs';
import { commitWander } from './actions/wander.mjs';
import { makeKeys } from './hiveAssertion.mjs';

const URL_ = process.env.HIVE_TEST_DATABASE_URL;
const skip = !URL_ && 'set HIVE_TEST_DATABASE_URL to run against a database';

const ELI = 'c0c0c0c0-0000-0000-0000-000000000001';
const NATE = 'c0c0c0c0-0000-0000-0000-000000000002';
const OBI = 'c0c0c0c0-0000-0000-0000-000000000003';
const EVE = 'c0c0c0c0-0000-0000-0000-000000000004';
const HOME = 'c0c0c0c0-0000-0000-0000-0000000000aa';
const person = (uid, name) => ({ uid, email: `${name.toLowerCase()}@example.com`, email_verified: true, name });

let admin, actor;
async function setup() {
  admin = postgres(URL_, { onnotice: () => {} });
  await admin`alter role hive_actor password 'test-only-password'`;
  // hive_actor logs in with its password over TCP, as on the site.
  const [{ db }] = await admin`select current_database() as db`;
  actor = postgres({ host: process.env.HIVE_TEST_ACTOR_HOST || '127.0.0.1', port: 5432, database: db, username: 'hive_actor', password: 'test-only-password', prepare: false, onnotice: () => {} });
  await admin`delete from wander.docs where trip_id = 'chat-t1' or data ->> 'created_by' like 'c0c0c0c0-%' or data ->> 'trip_id' in (select id from wander.docs where collection = 'trips' and data ->> 'created_by' like 'c0c0c0c0-%') or (collection = 'profiles' and id like 'c0c0c0c0-%')`;
  await admin`delete from brain.drafts where user_id::text like 'c0c0c0c0-%'`;
  await admin`delete from kitchen.docs where household_id = ${HOME}`;
  await admin`delete from core.households where id = ${HOME}`;
  await admin`delete from auth.users where id::text like 'c0c0c0c0-%'`;
  for (const [id, name] of [[ELI, 'Eli'], [NATE, 'Nate'], [OBI, 'Obi'], [EVE, 'Eve']]) {
    await admin`insert into auth.users (id, email, email_confirmed_at) values (${id}, ${`${name.toLowerCase()}@example.com`}, now())`;
    await admin`insert into wander.docs (collection, id, data) values ('profiles', ${id}, ${admin.json({ full_name: name, email: `${name.toLowerCase()}@example.com` })})`;
  }
  const docs = [
    ['trips', 'chat-t1', { name: 'Lisbon', destination: 'Lisbon, Portugal', start_date: '2027-03-12', end_date: '2027-03-19', timezone: 'Europe/Lisbon', created_by: ELI }],
    ['trip_members', 'chat-m1', { trip_id: 'chat-t1', user_id: ELI, role: 'owner' }],
    ['trip_members', 'chat-m2', { trip_id: 'chat-t1', user_id: NATE, role: 'member' }],
    ['trip_observers', 'chat-o1', { trip_id: 'chat-t1', user_id: OBI, added_by: ELI, scope: {} }],
  ];
  for (const [c, id, d] of docs) await admin`insert into wander.docs (collection, id, data) values (${c}, ${id}, ${admin.json(d)})`;
  await admin`insert into core.households (id, name, created_by) values (${HOME}, 'Home', ${ELI})`;
  await admin`insert into core.household_members (household_id, user_id, role) values (${HOME}, ${ELI}, 'owner'), (${HOME}, ${NATE}, 'member')`;
  await admin`insert into kitchen.docs (household_id, path, data) values
    (${HOME}, 'recipes/r1', ${admin.json({ name: 'Garlic Butter Shrimp', tags: ['seafood', 'dinner'], ingredients: [{ name: 'shrimp' }] })}),
    (${HOME}, 'recipes/r2', ${admin.json({ name: 'Beef Chili', tags: ['beef'], ingredients: [{ name: 'ground beef' }] })})`;
}

const ready = skip ? null : setup();
after(async () => { await actor?.end(); await admin?.end(); });

const run = async (who, name, args) => {
  await ready;
  const out = await callAction(name, args, { person: who, context: (p) => contextFor(p, { db: () => actor }) });
  return { text: out.content[0].text, error: out.isError === true };
};
const draftId = (t) => /Draft id: ([0-9a-f-]{36})/.exec(t)?.[1];

const flight = { trip_id: 'chat-t1', travelers: ['me', 'Nate'], number: 'AA1234', from: 'DFW', to: 'LIS', depart_at: '2027-03-12T07:05', depart_tz: 'America/Chicago', arrive_at: '2027-03-12T21:40', arrive_tz: 'Europe/Lisbon' };

test('each person sees only their own trips', { skip }, async () => {
  assert.match((await run(person(ELI, 'Eli'), 'wander_trips', {})).text, /Lisbon.*you travel[\s\S]*travellers: Eli, Nate/);
  assert.match((await run(person(OBI, 'Obi'), 'wander_trips', {})).text, /you follow it/);
  assert.match((await run(person(EVE, 'Eve'), 'wander_trips', {})).text, /No upcoming/);
});

test('a flight is drafted, saved once on confirm, and logged with an undo', { skip }, async () => {
  const eli = person(ELI, 'Eli');
  const d = await run(eli, 'wander_add_travel', flight);
  assert.equal(d.error, false, d.text);
  const id = draftId(d.text);
  assert.ok(id, d.text);
  assert.equal((await admin`select count(*)::int as n from wander.docs where collection = 'trip_legs' and trip_id = 'chat-t1'`)[0].n, 0, 'nothing saved by a draft');

  // Someone else can't confirm Eli's draft.
  assert.match((await run(person(EVE, 'Eve'), 'confirm', { draft_id: id })).text, /No draft/);

  const c = await run(eli, 'confirm', { draft_id: id });
  assert.match(c.text, /Added to Wander: Flight AA1234 on "Lisbon"/);
  const legs = await admin`select data from wander.docs where collection = 'trip_legs' and trip_id = 'chat-t1'`;
  assert.equal(legs.length, 1);
  assert.deepEqual(legs[0].data.traveler_ids, [ELI, NATE]);
  assert.equal(legs[0].data.created_by, ELI);
  const [log] = await admin`select data from wander.docs where collection = 'trip_activity' and trip_id = 'chat-t1'`;
  assert.equal(log.data.actor_name, 'Eli');
  assert.equal(log.data.undo.ops[0].collection, 'trip_legs');

  const again = await run(eli, 'confirm', { draft_id: id });
  assert.match(again.text, /Added to Wander/, 'a second confirm answers with what it did');
  assert.equal((await admin`select count(*)::int as n from wander.docs where collection = 'trip_legs' and trip_id = 'chat-t1'`)[0].n, 1);
  const [draft] = await admin`select committed_at, result from brain.drafts where id = ${id}`;
  assert.ok(draft.committed_at && draft.result);

  // The same flight drafted again is flagged as already there.
  assert.match((await run(eli, 'wander_add_travel', flight)).text, /Check: "Lisbon" already has AA1234/);
  assert.match((await run(eli, 'wander_trip', { trip_id: 'chat-t1' })).text, /flight AA1234 DFW → LIS.*Eli, Nate/);
});

test("Wander's own guard stops what the person couldn't do in the app", { skip }, async () => {
  // An observer is refused at the draft…
  assert.match((await run(person(OBI, 'Obi'), 'wander_add_event', { trip_id: 'chat-t1', date: '2027-03-13', title: 'Tram' })).text, /don't travel/);
  // …and, if a plan got past that, by the database itself.
  const plan = { kind: 'event', trip_id: 'chat-t1', trip_name: 'Lisbon', label: 'Tram', data: { trip_id: 'chat-t1', date: '2027-03-13', title: 'Tram' } };
  await ready;
  await assert.rejects(commitWander(contextFor(person(OBI, 'Obi'), { db: () => actor }), plan, 'forgedkey00000000000'), (e) => e.code === '42501');
  assert.equal((await admin`select count(*)::int as n from wander.docs where id = 'forgedkey00000000000'`)[0].n, 0);
});

test("recipes: the household's library, and nobody else's", { skip }, async () => {
  assert.match((await run(person(NATE, 'Nate'), 'kitchen_find_recipes', { query: 'shrimp' })).text, /Garlic Butter Shrimp/);
  assert.match((await run(person(NATE, 'Nate'), 'kitchen_find_recipes', { tags: ['beef'] })).text, /Beef Chili/);
  assert.match((await run(person(EVE, 'Eve'), 'kitchen_find_recipes', { query: 'shrimp' })).text, /No recipes/);
});

test('a recipe is checked by KitchenHub on draft, then saved once with the draft as its key', { skip }, async () => {
  process.env.HIVE_SIGNING_KEY ||= makeKeys().signingKey;
  const calls = [];
  const fetchImpl = async (url, init) => {
    const body = JSON.parse(init.body);
    calls.push({ url, auth: init.headers.authorization, body });
    const recipe = { name: 'Garlic Shrimp', servings: 2, ingredients: [{ text: '1 lb shrimp' }], instructions: ['Cook.'], tags: [] };
    return Response.json(body.dryRun ? { recipe } : { id: `hive_${body.key}`, name: 'Garlic Shrimp', created: true });
  };
  await ready;
  const eli = person(ELI, 'Eli');
  const ctx = (p) => contextFor(p, { db: () => actor, fetchImpl });
  const d = await callAction('kitchen_add_recipe', { markdown: '# Garlic Shrimp\n## Ingredients\n* 1 lb shrimp' }, { person: eli, context: ctx });
  const id = draftId(d.content[0].text);
  assert.ok(id, d.content[0].text);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].body.dryRun, true);
  assert.match(calls[0].auth, /^Hive /, 'KitchenHub is called as the person, with a pass');
  const c = await callAction('confirm', { draft_id: id }, { person: eli, context: ctx });
  assert.match(c.content[0].text, /Added "Garlic Shrimp"/);
  assert.equal(calls.length, 2);
  assert.match(calls[1].body.key, /^[0-9a-f]{20}$/);
  assert.equal(calls[1].body.dryRun, undefined);
});

test('a trip is created by the person, with a friend on it, once', { skip }, async () => {
  await admin`insert into wander.docs (collection, id, data) values ('friendships', 'chat-f1', ${admin.json({ users: [ELI, EVE], status: 'accepted' })}) on conflict do nothing`;
  const eli = person(ELI, 'Eli');
  // Eve is a friend; Nate travels with Eli already; Zed is nobody.
  assert.match((await run(eli, 'wander_create_trip', { name: 'Austin', destination: 'Austin, TX', travelers: ['Zed'] })).text, /No Wander friend called "Zed"/);
  const d = await run(eli, 'wander_create_trip', { name: 'Austin', destination: 'Austin, TX', start_date: '2026-12-05', end_date: '2026-12-07', travelers: ['Eve', 'Nate'] });
  const id = draftId(d.text);
  assert.ok(id, d.text);
  const c = await run(eli, 'confirm', { draft_id: id });
  const tripKey = /trip id is ([0-9a-f]{20})/.exec(c.text)?.[1];
  assert.ok(tripKey, c.text);
  const members = await admin`select data ->> 'user_id' as u, data ->> 'role' as r from wander.docs where collection = 'trip_members' and data ->> 'trip_id' = ${tripKey} order by id`;
  assert.deepEqual(members.map((m) => [m.u, m.r]), [[ELI, 'owner'], [EVE, 'member'], [NATE, 'member']]);
  assert.match((await run(person(EVE, 'Eve'), 'wander_trips', {})).text, /Austin/);
  assert.match((await run(eli, 'confirm', { draft_id: id })).text, /Created the Wander trip/);
  assert.equal((await admin`select count(*)::int as n from wander.docs where collection = 'trips' and data ->> 'name' = 'Austin' and data ->> 'created_by' = ${ELI}`)[0].n, 1);
  await admin`delete from wander.docs where id = 'chat-f1'`;
});
