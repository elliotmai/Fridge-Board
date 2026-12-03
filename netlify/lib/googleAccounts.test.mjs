import { test } from 'node:test';
import assert from 'node:assert/strict';
import { makeState, readState, readStateClaims, seal, unseal } from './finances.mjs';
import { COLORS, SCOPES, authUrl, exchange, keepAlive, removeAccount, saveAccount, tokenFor, updateAccount } from './googleAccounts.mjs';
import { callback } from '../functions/finances.mjs';
import { finish, handle } from '../functions/google-accounts.mjs';

process.env.HIVE_SIGNING_KEY = 'test-signing-key-for-google';
process.env.GOOGLE_CLIENT_SECRET = 'test-secret';
const UID = '11111111-2222-3333-4444-555555555555';
const idToken = (email) => `x.${Buffer.from(JSON.stringify({ aud: process.env.GOOGLE_CLIENT_ID || '636066329408-onq8ss219iktkr21ni8t8mn749scgto1.apps.googleusercontent.com', email, email_verified: true })).toString('base64url')}.y`;

test('the consent URL asks for Calendar and Tasks, offline, and its state is for this flow only', () => {
  const u = new URL(authUrl(UID));
  assert.equal(u.searchParams.get('scope'), ['openid', 'email', ...SCOPES].join(' '));
  assert.equal(u.searchParams.get('access_type'), 'offline');
  assert.match(u.searchParams.get('redirect_uri'), /\/api\/finances\/google\/callback$/);
  const st = u.searchParams.get('state');
  assert.deepEqual(readStateClaims(st), { uid: UID, purpose: 'g' });
  assert.throws(() => readState(st), /broken/); // Finances can't finish a Google-accounts state
  assert.equal(readStateClaims(makeState(UID)).purpose, null);
});

test('the shared callback sends a Google-accounts return to Settings, and Finances\' to Finances', () => {
  const st = authUrl(UID).match(/state=([^&]+)/)[1];
  const g = callback(new URL(`https://hive.example/api/finances/google/callback?code=abcdefghijk&state=${st}`));
  const loc = new URL(g.headers.get('location'));
  assert.equal(loc.searchParams.get('gaccounts'), 'finish');
  assert.equal(loc.searchParams.get('fcode'), 'abcdefghijk');
  assert.equal(loc.hash, '');
  const denied = callback(new URL(`https://hive.example/api/finances/google/callback?error=access_denied&state=${st}`));
  assert.equal(new URL(denied.headers.get('location')).searchParams.get('gaccounts'), 'canceled');
  const f = callback(new URL(`https://hive.example/api/finances/google/callback?code=abcdefghijk&state=${makeState(UID)}`));
  assert.equal(new URL(f.headers.get('location')).searchParams.get('finances'), 'finish');
});

const grant = (over = {}) => ({ ok: true, data: { scope: ['openid', 'email', ...SCOPES].join(' '), refresh_token: 'r'.repeat(30), id_token: idToken('Me@Gmail.com'), ...over } });
const den = (g) => async () => ({ status: 200, body: g.data });

test('exchange keeps email, token and the scopes; refuses a grant missing Calendar or Tasks or a refresh token', async () => {
  delete process.env.GOOGLE_CLIENT_SECRET; // so the steps go through Our Den, as in production
  try {
    const ok = await exchange('abcdefghijk', { den: den(grant()) });
    assert.equal(ok.email, 'me@gmail.com');
    assert.equal(ok.refreshToken, 'r'.repeat(30));
    assert.deepEqual(ok.scopes.sort(), [...SCOPES].sort());
    await assert.rejects(exchange('abcdefghijk', { den: den(grant({ scope: 'openid email https://www.googleapis.com/auth/tasks' })) }), /Tick every box/);
    await assert.rejects(exchange('abcdefghijk', { den: den(grant({ refresh_token: undefined })) }), /lasting key/);
    await assert.rejects(exchange('short', { den: den(grant()) }), /code/);
  } finally { process.env.GOOGLE_CLIENT_SECRET = 'test-secret'; }
});

test('finish keeps the account only for the person the state names', async () => {
  const ctx = {};
  const saved = [];
  const deps = { ctx, exchangeCode: async () => ({ email: 'me@gmail.com', refreshToken: 'x', scopes: [] }), save: async (_c, g) => saved.push(g) };
  const st = authUrl(UID).match(/state=([^&]+)/)[1];
  const state = decodeURIComponent(st);
  assert.deepEqual(await finish({ uid: UID }, { code: 'abcdefghijk', state }, deps), { ok: true, email: 'me@gmail.com' });
  assert.equal(saved.length, 1);
  await assert.rejects(finish({ uid: '99999999-2222-3333-4444-555555555555' }, { code: 'abcdefghijk', state }, deps), /someone else/);
  await assert.rejects(finish({ uid: UID }, { code: 'abcdefghijk', state: makeState(UID) }, deps), /broken/);
});

/** A tiny stand-in for ctx.as: records queries, answers from a queue. */
function fakeCtx(answers = []) {
  const log = [];
  const tx = (strings, ...vals) => { log.push({ sql: strings.join('?'), vals }); return Promise.resolve(answers.length ? answers.shift() : []); };
  return { log, as: (fn) => fn(tx) };
}

test('a new account gets the next unused colour', async () => {
  const ctx = fakeCtx([[{ color: 'sky' }, { color: 'leaf' }], [{ id: 'a', email: 'e', color: 'plum' }]]);
  const row = await saveAccount(ctx, { email: 'e@x.com', refreshToken: 'tok', scopes: SCOPES });
  assert.equal(row.color, 'plum');
  const insert = ctx.log[1];
  assert.equal(insert.vals.includes('tok'), false); // sealed, never stored plain
  assert.equal(insert.vals[2].includes('tok'), false);
  assert.equal(unseal(insert.vals[1]), 'tok');
});

test('updateAccount takes only known switches and colours', async () => {
  const ctx = fakeCtx([[{ id: 'a', share_household: true }]]);
  assert.equal((await updateAccount(ctx, 'a', { share_household: true })).share_household, true);
  await assert.rejects(updateAccount(ctx, 'a', {}), /Nothing/);
  await assert.rejects(updateAccount(ctx, 'a', { color: 'gold' }), /colour/);
  assert.ok(!COLORS.includes('gold'));
  assert.equal(await updateAccount(fakeCtx([[]]), 'a', { calendar_on: false }), null);
});

test('removing an account asks Google to drop the token', async () => {
  const calls = [];
  const f = async (url, init) => { calls.push([url, init.body]); return { ok: true, json: async () => ({}) }; };
  const ctx = fakeCtx([[{ token_cipher: seal('1//abc') }]]);
  assert.equal(await removeAccount(ctx, 'a', { f }), true);
  assert.match(calls[0][0], /revoke/);
  assert.match(calls[0][1], /1%2F%2Fabc/);
  assert.equal(await removeAccount(fakeCtx([[]]), 'a', { f }), false);
});

const googleOk = async () => ({ ok: true, json: async () => ({ access_token: 'at' }) });
const googleGone = async () => ({ ok: false, json: async () => ({ error: 'invalid_grant' }) });
const googleDown = async () => ({ ok: false, json: async () => ({ error: 'backend_error' }) });

test('tokenFor marks an account reconnect when Google no longer accepts it', async () => {
  const row = { id: 'a', email: 'e', status: 'ok', token_cipher: seal('r'.repeat(30)) };
  const ok = fakeCtx([[row], []]);
  assert.equal(await tokenFor(ok, 'a', { f: googleOk }), 'at');
  assert.match(ok.log[1].sql, /last_ok_at = now\(\)/);
  const gone = fakeCtx([[row], []]);
  await assert.rejects(tokenFor(gone, 'a', { f: googleGone }), /stopped accepting/);
  assert.match(gone.log[1].sql, /status = 'reconnect'/);
  const down = fakeCtx([[row]]);
  await assert.rejects(tokenFor(down, 'a', { f: googleDown }));
  assert.equal(down.log.length, 1); // an outage doesn't give the account up
  await assert.rejects(tokenFor(fakeCtx([[{ ...row, status: 'reconnect' }]]), 'a', { f: googleOk }), /Connect it again/);
});

test('keepAlive refreshes every working account and reports the ones that need a reconnect', async () => {
  const mk = (id, email) => ({ id, email, status: 'ok', token_cipher: seal('r'.repeat(30)) });
  let n = 0;
  const f = async () => (++n === 2 ? googleGone() : googleOk());
  // list; then per account: select + update (or select + status update)
  const ctx = fakeCtx([[{ id: 'a', email: 'a@x.com' }, { id: 'b', email: 'b@x.com' }], [mk('a', 'a@x.com')], [], [mk('b', 'b@x.com')], []]);
  const r = await keepAlive(ctx, { f });
  assert.deepEqual(r, { ok: 1, reconnect: ['b@x.com'], errors: 0 });
});

test('the API needs your own session and refuses household screens', async () => {
  const req = (method, path, body, auth = 'Bearer t') => new Request(`https://hive.example${path}`, { method, headers: { authorization: auth }, ...(body ? { body: JSON.stringify(body) } : {}) });
  const bad = await handle(req('GET', '/api/google/accounts'), {}, { verify: async () => { throw new Error('no'); } });
  assert.equal(bad.status, 401);
  const screen = await handle(req('GET', '/api/google/accounts'), {}, { verify: async () => ({ uid: UID, screen: true }), context: () => ({}) });
  assert.equal(screen.status, 403);
  const ctx = fakeCtx([[{ id: 'a', email: 'e' }]]);
  const list = await handle(req('GET', '/api/google/accounts'), {}, { verify: async () => ({ uid: UID }), context: () => ctx });
  assert.deepEqual((await list.json()).accounts, [{ id: 'a', email: 'e' }]);
  const connect = await handle(req('POST', '/api/google/accounts/connect', {}), {}, { verify: async () => ({ uid: UID }), context: () => ctx });
  assert.match((await connect.json()).url, /^https:\/\/accounts\.google\.com\//);
  const notMine = await handle(req('DELETE', '/api/google/accounts/not-an-id'), { id: 'not-an-id' }, { verify: async () => ({ uid: UID }), context: () => ctx });
  assert.equal(notMine.status, 404);
});
