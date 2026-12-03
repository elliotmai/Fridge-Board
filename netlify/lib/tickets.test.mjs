import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanFields, cleanFilter, cleanTicket, cleanUploads, handle, newTicketEmail, ownerFromPass } from '../functions/tickets.mjs';
import { resolvedEmail } from './ticketsRun.mjs';

const post = (body, headers = {}) => new Request('https://hive.example/api/tickets', { method: 'POST', body: JSON.stringify(body), headers: { origin: 'https://tickets.flyingdoublemranch.com', ...headers } });
const OWNER = { id: 'o1', email: 'owner@example.com', name: 'Owner' };
const T = { ticketId: '261203-36', app: 'Our Den', type: 'bug', title: 'Zoom', details: 'Slides', email: 'sub@example.com', name: 'Sam', attachments: [] };

/** Fakes for everything outside: database, owner check, email, phone, storage. */
function world(answers = {}, extra = {}) {
  const calls = [], mails = [], buzzes = [], files = [];
  const deps = {
    app: () => null,
    call: async (fn, args) => { calls.push({ fn, args }); return fn in answers ? answers[fn] : fn === 'tickets_apps' ? ['Our Den', 'A'] : T; },
    owner: async () => null,
    people: async () => [OWNER],
    mail: async (m) => { mails.push(m); return 'id'; },
    send: async (to, note) => { buzzes.push({ to, note }); },
    who: async () => ({ user: 's1' }),
    upload: async (p) => `https://storage.example/upload/${p}?token=t`,
    read: async (p) => `https://storage.example/read/${p}?token=t`,
    uuid: () => '00000000-0000-4000-8000-000000000000',
    subjects: async () => [],
    build: async () => true,
    file: async (o) => { files.push(o); return 1; },
    elsewhere: async (t, o) => { files.push({ closed: t.ticketId, owner: o.owner }); },
    ...extra,
  };
  return { deps, calls, mails, buzzes, files };
}

test('the form can list apps, from Ticket Booth’s own address (CORS)', async () => {
  const w = world({ tickets_apps: ['Our Den'] });
  const res = await handle(post({ action: 'apps' }), w.deps);
  assert.equal(res.status, 200);
  assert.deepEqual((await res.json()).apps, [{ id: 'Our Den', name: 'Our Den' }]);
  const ll = world({}, { subjects: async () => [{ id: 'abc_1', name: 'Our Den' }] });
  assert.deepEqual((await (await handle(post({ action: 'apps' }), ll.deps)).json()).apps, [{ id: 'abc_1', name: 'Our Den' }]);
  assert.equal(res.headers.get('access-control-allow-origin'), 'https://tickets.flyingdoublemranch.com');
  const other = await handle(new Request('https://hive.example/api/tickets', { method: 'POST', body: '{"action":"apps"}', headers: { origin: 'https://evil.example' } }), w.deps);
  assert.equal(other.headers.get('access-control-allow-origin'), null);
  const pre = await handle(new Request('https://hive.example/api/tickets', { method: 'OPTIONS', headers: { origin: 'https://tickets.flyingdoublemranch.com' } }), w.deps);
  assert.equal(pre.status, 204);
});

test('a submitted ticket is saved; the owner gets one alert: a push, or the email when no push went', async () => {
  const w = world();
  const res = await handle(post({ action: 'submit', ticket: { app: 'Our Den', title: 'Zoom', details: 'Slides', email: 'sub@example.com', name: 'Sam' },
    files: ['incoming/00000000-0000-4000-8000-000000000000/1-shot.png'] }), w.deps);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ticketId, '261203-36');
  assert.deepEqual(w.calls.map((c) => c.fn), ['tickets_apps', 'tickets_list', 'tickets_create', 'tickets_update']);
  assert.equal(w.mails.length, 1);
  assert.equal(w.mails[0].to, 'owner@example.com');
  assert.equal(w.mails[0].replyTo, 'sub@example.com');
  assert.match(w.mails[0].subject, /\[Our Den\] New bug: Zoom/);
  assert.match(w.mails[0].text, /storage\.example\/read/);
  assert.deepEqual(w.buzzes[0].to, { user: 'o1' }, 'the push was tried first');
  const pushed = world({}, { send: async () => ({ sent: 1, failed: 0, queued: 0, skipped: 0 }) });
  await handle(post({ action: 'submit', ticket: { app: 'Our Den', title: 'Zoom', details: 'Slides', email: 'sub@example.com', name: 'Sam' } }), pushed.deps);
  assert.equal(pushed.mails.length, 0, 'a push that went means no email');
});

test('a failed email never loses the ticket', async () => {
  const w = world({}, { mail: async () => { throw new Error('Resend answered 500'); } });
  const res = await handle(post({ action: 'submit', ticket: { app: 'A', title: 't', details: 'd', email: 'a@b.co' } }), w.deps);
  assert.equal(res.status, 200);
});

test('only listed apps, and only files uploaded here', async () => {
  const w = world();
  assert.equal((await handle(post({ action: 'submit', ticket: { app: 'elliotmai/secret-repo', title: 't', details: 'd', email: 'a@b.co' } }), w.deps)).status, 400, 'an app not on the list');
  const ll = world({}, { subjects: async () => [{ id: 'abc_1', name: 'Our Den' }] });
  await handle(post({ action: 'submit', subjectId: 'abc_1', ticket: { app: 'Anything', title: 't', details: 'd', email: 'a@b.co' } }), ll.deps);
  assert.equal(ll.calls.find((c) => c.fn === 'tickets_create').args.t.app, 'Our Den', 'the name comes from the list');
  assert.deepEqual(ll.calls.find((c) => c.fn === 'tickets_update').args.t.subjectId, 'abc_1');
  w.calls.length = 0;
  for (const files of [['https://evil.example/x.png'], ['incoming/../../secrets'], ['other/00000000-0000-4000-8000-000000000000/1-a.png']]) {
    assert.equal((await handle(post({ action: 'submit', ticket: { app: 'A', title: 't', details: 'd', email: 'a@b.co' }, files }), w.deps)).status, 400);
  }
  assert.equal(w.calls.length, 0);
});

test('upload links: photos and video only, 20 MB each, names made safe', async () => {
  assert.throws(() => cleanUploads([{ name: 'a.exe', type: 'application/x-msdownload', size: 10 }]), /photos and videos/);
  assert.throws(() => cleanUploads([{ name: 'a.mp4', type: 'video/mp4', size: 21 * 1048576 }]), /20 MB/);
  assert.equal(cleanUploads([{ name: '../../my shot.PNG', type: 'image/png', size: 5 }])[0].safe, 'my_shot.PNG');
  const w = world();
  const out = await (await handle(post({ action: 'uploads', files: [{ name: 'a.png', type: 'image/png', size: 5 }] }), w.deps)).json();
  assert.equal(out.uploads[0].path, 'incoming/00000000-0000-4000-8000-000000000000/1-a.png');
});

test('admin actions need the owner’s Hive pass', async () => {
  const w = world();
  assert.equal((await handle(post({ action: 'admin' }), w.deps)).status, 401);
  assert.equal((await handle(post({ action: 'resolve', ticketId: '261203-36' }), w.deps)).status, 401);
  assert.equal(w.calls.length, 0);
  const none = await ownerFromPass(post({}), { verify: () => ({ sub: 'o1' }), list: async () => [OWNER] });
  assert.equal(none, null, 'no pass header');
  const bad = await ownerFromPass(post({}, { 'x-hive-pass': 'x' }), { verify: () => { throw new Error('bad signature'); }, list: async () => [OWNER] });
  assert.equal(bad, null);
  const member = await ownerFromPass(post({}, { 'x-hive-pass': 'x' }), { verify: () => ({ sub: 'm1' }), list: async () => [OWNER] });
  assert.equal(member, null, 'a member who is not an owner');
  const owner = await ownerFromPass(post({}, { 'x-hive-pass': 'x' }), { verify: (p, app) => { assert.equal(app, 'feedback'); return { sub: 'o1' }; }, list: async () => [OWNER] });
  assert.equal(owner.id, 'o1');
});

test('resolving emails the submitter once; quiet sends nothing', async () => {
  const first = world({ tickets_complete: { changed: true, ticket: T } }, { owner: async () => OWNER });
  await handle(post({ action: 'resolve', ticketId: '261203-36' }), first.deps);
  assert.equal(first.mails.length, 1);
  assert.equal(first.mails[0].to, 'sub@example.com');
  assert.deepEqual(first.buzzes[0].to, { user: 's1' });
  const again = world({ tickets_complete: { changed: false, ticket: T } }, { owner: async () => OWNER });
  await handle(post({ action: 'resolve', ticketId: '261203-36' }), again.deps);
  assert.equal(again.mails.length, 0);
  const quiet = world({ tickets_complete: { changed: true, ticket: T } }, { owner: async () => OWNER });
  await handle(post({ action: 'resolve', ticketId: '261203-36', quiet: true }), quiet.deps);
  assert.equal(quiet.mails.length, 0);
  for (const w of [first, again, quiet]) assert.deepEqual(w.files, [{ closed: T.ticketId, owner: OWNER }], 'the issue and task close too');
  const hive = world({ tickets_complete: { changed: true, ticket: T } }, { owner: async () => OWNER, send: async () => ({ sent: 1, failed: 0, queued: 0, skipped: 0 }) });
  await handle(post({ action: 'resolve', ticketId: '261203-36' }), hive.deps);
  assert.equal(hive.mails.length, 0, 'a submitter on Hive gets the push only');
  const mine = world({ tickets_complete: { changed: true, ticket: { ...T, email: 'Owner@example.com' } } }, { owner: async () => OWNER });
  await handle(post({ action: 'resolve', ticketId: '261203-36' }), mine.deps);
  assert.equal(mine.mails.length + mine.buzzes.length, 0, 'nothing to an owner about their own ticket');
});

test('the admin list signs attachment links and keeps old Drive links', async () => {
  const w = world({ tickets_list: [{ ...T, attachments: ['https://drive.google.com/x', 'incoming/00000000-0000-4000-8000-000000000000/1-a.png'] }] }, {
    owner: async () => OWNER,
    read: async (p) => (p.startsWith('https://') ? p : `https://signed/${p}`),
  });
  const out = await (await handle(post({ action: 'admin' }), w.deps)).json();
  assert.deepEqual(out.tickets[0].attachments, ['https://drive.google.com/x', 'https://signed/incoming/00000000-0000-4000-8000-000000000000/1-a.png']);
});

test('automation actions still need Ticket Booth’s app key', async () => {
  const w = world();
  assert.equal((await handle(post({ action: 'list' }), w.deps)).status, 401);
  assert.equal((await handle(post({ action: 'list' }), { ...w.deps, app: () => 'kitchenhub' })).status, 401);
  assert.equal((await handle(post({ action: 'list' }), { ...w.deps, app: () => 'ticketbooth' })).status, 200);
  assert.equal((await handle(post({ action: 'complete', ticketId: "1' or 1=1" }), { ...w.deps, app: () => 'ticketbooth' })).status, 400);
});

test('field checks', () => {
  assert.throws(() => cleanTicket({ app: 'x', title: 't', details: '', email: 'a@b.co' }), /needed/);
  assert.throws(() => cleanTicket({ app: 'x', title: 't', details: 'd', email: 'nope' }), /email/);
  assert.deepEqual(cleanFields({ taskId: 'TB-1', status: 'Complete' }), { taskId: 'TB-1' });
  assert.throws(() => cleanFields({ attachments: ['javascript:alert(1)'] }), /https/);
  assert.deepEqual(cleanFilter({ status: 'Open', unpicked: true, since: 'nope', limit: 5 }), { status: 'Open', unpicked: true, limit: 5 });
});

test('email wording', () => {
  assert.match(newTicketEmail(T, []).text, /Ticket 261203-36\nApp: Our Den/);
  assert.equal(resolvedEmail(T).subject, 'Your bug is done: Zoom');
  assert.match(resolvedEmail(T).text, /^Hey Sam,/);
});

test('a database failure is a 502 without details', async () => {
  const w = world({}, { call: async () => { throw new Error('tickets_apps answered 500'); } });
  const res = await handle(post({ action: 'apps' }), w.deps);
  assert.equal(res.status, 502);
  assert.doesNotMatch((await res.json()).error, /500/);
});

test('a retried submit finds the ticket the first try made and files nothing new', async () => {
  const w = world({ tickets_list: [T] });
  const res = await handle(post({ action: 'submit', ticket: { app: 'Our Den', title: 'Zoom', details: 'Slides', email: 'sub@example.com', name: 'Sam' } }), w.deps);
  assert.equal(res.status, 200);
  assert.equal((await res.json()).ticketId, '261203-36');
  assert.ok(!w.calls.some((c) => c.fn === 'tickets_create'), 'no second ticket');
  assert.equal(w.mails.length, 0, 'no second email');
  const since = Date.parse(w.calls.find((c) => c.fn === 'tickets_list').args.f.since);
  assert.ok(Date.now() - since <= 15 * 60000 + 1000);
  const other = world({ tickets_list: [{ ...T, details: 'Something else' }] });
  await handle(post({ action: 'submit', ticket: { app: 'Our Den', title: 'Zoom', details: 'Slides', email: 'sub@example.com' } }), other.deps);
  assert.ok(other.calls.some((c) => c.fn === 'tickets_create'), 'a different ticket is still filed');
});

test('an answer restarts the build and saves the new session on the ticket', async () => {
  const w = world({ tickets_list: [{ ...T, issueUrl: 'https://github.com/elliotmai/ourden/issues/9' }] }, {
    owner: async () => OWNER, reply: async () => {}, build: async () => 'https://claude.ai/code/session_new',
  });
  const res = await handle(post({ action: 'answer', repo: 'elliotmai/ourden', issue: 9, answer: 'Yes' }), w.deps);
  assert.equal(res.status, 200);
  assert.deepEqual(w.calls.find((c) => c.fn === 'tickets_update').args, { id: '261203-36', t: { sessionUrl: 'https://claude.ai/code/session_new' } });
});

test('a new ticket is filed and given its agent at once, after the answer when the platform allows', async () => {
  const w = world();
  let later = null;
  const res = await handle(post({ action: 'submit', ticket: { app: 'Our Den', title: 'Zoom', details: 'Slides', email: 'sub@example.com' } }), w.deps, { waitUntil: (p) => { later = p; } });
  assert.equal(res.status, 200);
  assert.ok(later, 'filing handed to waitUntil');
  await later;
  assert.deepEqual(w.files, [{ owner: OWNER }]);
  const broken = world({}, { file: async () => { throw new Error('GitHub down'); } });
  assert.equal((await handle(post({ action: 'submit', ticket: { app: 'Our Den', title: 'Zoom', details: 'Slides', email: 'sub@example.com' } }), broken.deps)).status, 200, 'a filing failure never fails the submit');
});
