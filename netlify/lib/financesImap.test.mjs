import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appPassword, icloudEmail, readIcloud, verifyIcloud, ImapAuthError, ICLOUD } from './financesImap.mjs';
import { pickFull, parsedText, runScan, seal } from './finances.mjs';
import { connectIcloud, handle } from '../functions/finances.mjs';

const UID = '11111111-2222-3333-4444-555555555555';
process.env.HIVE_SIGNING_KEY ||= 'test-signing-key-for-finances';
process.env.GOOGLE_CLIENT_SECRET ||= 'test-secret';
const PASS = 'abcd-efgh-ijkl-mnop';

const raw = (from, subject, body) => Buffer.from(
  `From: ${from}\r\nTo: me@icloud.com\r\nSubject: ${subject}\r\nDate: Fri, 14 Nov 2026 10:00:00 +0000\r\nMIME-Version: 1.0\r\nContent-Type: text/plain; charset=utf-8\r\n\r\n${body}\r\n`,
);

/** A stand-in IMAP server: records what was asked, so the test can check it stays read-only. */
function fakeImap({ fail, messages = [] } = {}) {
  const log = { opts: null, opened: null, fetched: [], loggedOut: false, writes: 0 };
  class Fake {
    constructor(opts) { log.opts = opts; }
    async connect() {
      if (fail === 'auth') throw Object.assign(new Error('Command failed'), { authenticationFailed: true });
      if (fail === 'net') throw new Error('ETIMEDOUT');
    }
    async mailboxOpen(path, o) { log.opened = { path, ...o }; }
    async search(q, o) { assert.ok(q.since instanceof Date); assert.equal(o.uid, true); return messages.map((m) => m.uid); }
    async *fetch(uids, q) {
      assert.equal(q.envelope, true);
      for (const m of messages) if (uids.includes(m.uid)) yield { uid: m.uid, envelope: { subject: m.subject, from: [{ name: m.name, address: m.address }] }, internalDate: new Date(m.date) };
    }
    async fetchOne(uid, q) { log.fetched.push(uid); assert.ok(q.source?.maxLength > 0); const m = messages.find((x) => String(x.uid) === uid); return { uid: m.uid, source: raw(`${m.name} <${m.address}>`, m.subject, m.body) }; }
    async logout() { log.loggedOut = true; }
    // Anything that could change the mailbox must never be called.
    messageFlagsAdd() { log.writes++; } messageDelete() { log.writes++; } messageMove() { log.writes++; } append() { log.writes++; }
  }
  return { Fake, log };
}

const MAIL = [
  { uid: 10, subject: 'Your receipt from Apple', name: 'Apple', address: 'no_reply@email.apple.com', date: '2026-11-14', body: 'iCloud+ 200 GB $2.99 per month. Renews December 14, 2026.' },
  { uid: 11, subject: 'Lunch on Friday?', name: 'Sam', address: 'sam@example.com', date: '2026-11-15', body: 'Want to grab lunch?' },
  { uid: 12, subject: 'Your Hulu subscription is renewing', name: 'Hulu', address: 'hulu@hulumail.com', date: '2026-11-20', body: 'Hulu (With Ads) $9.99 renews on Dec 20.' },
];

test('app-specific passwords and emails are checked and normalized', () => {
  assert.equal(appPassword('abcdefghijklmnop'), PASS);
  assert.equal(appPassword(' ABCD-EFGH-IJKL-MNOP '), PASS);
  assert.equal(appPassword('abcd efgh ijkl mnop'), PASS);
  assert.equal(appPassword('hunter2'), null);
  assert.equal(appPassword('abcd-efgh-ijkl-mno1'), null);
  assert.equal(icloudEmail(' Me@iCloud.com '), 'me@icloud.com');
  assert.equal(icloudEmail('nope'), null);
});

test('readIcloud opens the inbox read-only, keeps only charge-like mail, never writes, logs out', async () => {
  const { Fake, log } = fakeImap({ messages: MAIL });
  const out = await readIcloud({ email: 'me@icloud.com', password: PASS }, { pick: pickFull, textOf: parsedText, Client: Fake, now: new Date('2026-12-02') });
  assert.equal(log.opts.host, ICLOUD.host);
  assert.equal(log.opts.secure, true);
  assert.equal(log.opts.logger, false);
  assert.equal(log.opts.tls.rejectUnauthorized, true);
  assert.deepEqual(log.opened, { path: 'INBOX', readOnly: true });
  assert.equal(log.writes, 0);
  assert.equal(log.loggedOut, true);
  assert.deepEqual(out.heads.map((h) => h.subject), ['Your Hulu subscription is renewing', 'Your receipt from Apple']);
  assert.equal(out.heads[0].account, 'me@icloud.com');
  assert.equal(out.heads[1].date, '2026-11-14');
  assert.ok(!('uid' in out.heads[0]));
  assert.match(out.full.find((m) => m.subject.includes('Apple')).text, /\$2\.99 per month/);
  assert.ok(!log.fetched.includes('11'), 'personal mail is never read in full');
});

test('a wrong password is an ImapAuthError that never contains the password', async () => {
  const { Fake } = fakeImap({ fail: 'auth' });
  await assert.rejects(verifyIcloud({ email: 'me@icloud.com', password: PASS }, { Client: Fake }), (e) => e instanceof ImapAuthError && !e.message.includes(PASS));
  const { Fake: Down } = fakeImap({ fail: 'net' });
  await assert.rejects(verifyIcloud({ email: 'me@icloud.com', password: PASS }, { Client: Down }), (e) => !(e instanceof ImapAuthError) && !e.message.includes(PASS));
});

test('connectIcloud checks with Apple first, keeps the password sealed, starts a scan', async () => {
  const calls = [];
  const deps = {
    ctx: {},
    verifyMail: async (a) => { calls.push(['verify', a.email, a.password]); },
    save: async (_ctx, email, secret, provider) => { calls.push(['save', email, secret, provider]); },
    start: async () => 'scan-1',
    kick: async (uid, scan) => { calls.push(['kick', uid, scan]); return true; },
  };
  const out = await connectIcloud({ uid: UID }, { email: 'Me@iCloud.com', password: 'abcdefghijklmnop' }, deps);
  assert.deepEqual(out, { ok: true, email: 'me@icloud.com' });
  assert.deepEqual(calls, [['verify', 'me@icloud.com', PASS], ['save', 'me@icloud.com', PASS, 'icloud'], ['kick', UID, 'scan-1']]);
  assert.ok(!JSON.stringify(out).includes(PASS));

  const bad = { ...deps, verifyMail: async () => { throw new ImapAuthError('no'); }, save: async () => assert.fail('must not save') };
  await assert.rejects(connectIcloud({ uid: UID }, { email: 'me@icloud.com', password: PASS }, bad), /didn’t accept/);
  await assert.rejects(connectIcloud({ uid: UID }, { email: 'me@icloud.com', password: 'my-apple-id-password' }, bad), /app-specific/);
});

test('the iCloud route needs a signed-in person and refuses household screens', async () => {
  const req = new Request('https://hive.test/api/finances/icloud', { method: 'POST', body: JSON.stringify({ email: 'me@icloud.com', password: PASS }), headers: { authorization: 'Bearer t' } });
  assert.equal((await handle(req.clone(), {}, { verify: async () => { throw new Error('no'); } })).status, 401);
  assert.equal((await handle(req.clone(), {}, { verify: async () => ({ uid: UID, screen: 'h1' }) })).status, 403);
  const ok = await handle(req.clone(), {}, { verify: async () => ({ uid: UID }), context: () => ({}), verifyMail: async () => {}, save: async () => {}, start: async () => null });
  assert.equal(ok.status, 200);
  assert.ok(!(await ok.text()).includes(PASS));
});

test('end to end: a scan reads an iCloud account and a Gmail account together', async () => {
  const { Fake, log } = fakeImap({ messages: MAIL });
  let saved;
  const answers = [
    [{ id: 'a1', provider: 'icloud', email: 'me@icloud.com', token_cipher: seal(PASS) }, { id: 'a2', provider: 'gmail', email: 'me@gmail.com', token_cipher: seal('refresh-1') }],
    [], [], // clear last_error for each
    (v) => { saved = v; return []; },
  ];
  const tx = (s, ...v) => { const a = answers.shift(); return Promise.resolve(typeof a === 'function' ? a(v) : a ?? []); };
  tx.json = (v) => v;
  const ctx = { person: { uid: UID }, as: (fn) => fn(tx) };
  const f = async (url) => {
    const u = String(url);
    if (u.includes('oauth2.googleapis.com/token')) return new Response(JSON.stringify({ access_token: 'at' }));
    if (u.includes('/messages?')) return new Response(JSON.stringify({ messages: [] }));
    throw new Error(`unexpected ${u}`);
  };
  let digest;
  const claude = { beta: { messages: { create: async (r) => { digest = r.messages[0].content; return { stop_reason: 'tool_use', content: [{ type: 'tool_use', name: 'record_findings', input: {
    recurring: [{ merchant: 'iCloud+', amount: 2.99, currency: 'USD', cadence: 'monthly', status: 'active', account: 'me@icloud.com' }, { merchant: 'Hulu', amount: 9.99, currency: 'USD', cadence: 'monthly', status: 'active' }],
    ideas: [{ kind: 'duplicate', title: 'Two streaming plans', detail: 'Pick one.', merchants: ['Hulu', 'Netflix'] }],
  } }] }; } } } };
  const out = await runScan(ctx, 'scan-1', { claude, f, imapClient: Fake, now: new Date('2026-12-02T12:00:00Z') });
  assert.deepEqual(out, { ok: true, found: { recurring: 2, ideas: 1 } });
  assert.match(digest, /iCloud\+ 200 GB \$2\.99/);
  assert.doesNotMatch(digest, /grab lunch/);
  assert.equal(log.writes, 0);
  const result = saved.find((x) => x && typeof x === 'object' && x.recurring);
  assert.deepEqual(result.accounts, ['me@icloud.com', 'me@gmail.com']);
  assert.equal(JSON.stringify(result).includes(PASS), false);
});

test('an iCloud password Apple stops accepting marks the account Reconnect', async () => {
  const { Fake } = fakeImap({ fail: 'auth' });
  const updates = [];
  const answers = [[{ id: 'a1', provider: 'icloud', email: 'me@icloud.com', token_cipher: seal(PASS) }], (v) => { updates.push(v); return []; }, (v) => { updates.push(v); return []; }];
  const tx = (s, ...v) => { const a = answers.shift(); return Promise.resolve(typeof a === 'function' ? a(v) : a ?? []); };
  const out = await runScan({ person: { uid: UID }, as: (fn) => fn(tx) }, 'scan-1', { claude: null, imapClient: Fake });
  assert.equal(out.ok, false);
  assert.equal(updates[0][0], 'reconnect');
  assert.match(updates[0][1], /app-specific password/);
  assert.ok(!JSON.stringify(updates).includes(PASS));
});
