import { test } from 'node:test';
import assert from 'node:assert/strict';
import { central, closeFinished, digests, fileNew, mailQuestions } from './ticketsRun.mjs';

const OWNER = { id: 'o1', email: 'owner@example.com', name: 'Owner' };
const T = { ticketId: '261203-36', app: 'Our Den', type: 'bug', title: 'Zoom', details: 'd', email: 'sub@example.com', name: 'Sam', status: 'Open', attachments: ['incoming/u/1-shot.png'] };

function db(answers) {
  const calls = [];
  const call = async (fn, args) => { calls.push({ fn, args }); const a = answers[fn]; return typeof a === 'function' ? a(args) : a; };
  return { calls, call };
}
const fakeWork = (over = {}) => ({
  githubReady: () => true,
  learnleafTask: async () => 'TB-261203-36',
  fileIssue: async (t, images) => { fakeWork.images = images; return 'https://github.com/elliotmai/ourden/issues/9'; },
  closedTicketIds: async () => [],
  learnleafStatus: async () => 'In Progress',
  learnleafDone: async () => {},
  closeIssue: async () => true,
  openQuestions: async () => [],
  dashboard: async () => ({ failing: [], needsInfo: [], inReview: [], backlog: [], later: [] }),
  startBuild: async (text) => { fakeWork.started = text; return 'https://claude.ai/code/session_run1'; },
  ...over,
});

test('central time: day, hour and weekday in Chicago', () => {
  assert.deepEqual(central(new Date('2026-12-07T14:30:00Z')), { day: '2026-12-07', hour: 8, weekday: 'Mon' });
  assert.equal(central(new Date('2026-12-08T03:00:00Z')).day, '2026-12-07');
});

test('a new ticket is claimed, then gets its task, issue and agent session', async () => {
  const d = db({ tickets_unfiled: [T], tickets_update: T, tickets_claim: true });
  const n = await fileNew({ call: d.call, owner: OWNER, image: async () => 'QUJD', w: fakeWork() });
  assert.equal(n, 1);
  assert.deepEqual(d.calls.map((c) => c.fn), ['tickets_unfiled', 'tickets_claim', 'tickets_update', 'tickets_update']);
  assert.deepEqual(d.calls[3].args, { id: T.ticketId, t: { sessionUrl: 'https://claude.ai/code/session_run1' } }, 'the run’s session is saved on the ticket');
  assert.deepEqual(d.calls[2].args.t, { taskId: 'TB-261203-36', issueUrl: 'https://github.com/elliotmai/ourden/issues/9' });
  assert.deepEqual(fakeWork.images, [{ name: '1-shot.png', base64: 'QUJD' }]);
  assert.match(fakeWork.started, /Our Den: Zoom https:\/\/github\.com\/elliotmai\/ourden\/issues\/9/, 'the build routine starts at once');
  const taken = db({ tickets_unfiled: [T], tickets_claim: false });
  assert.equal(await fileNew({ call: taken.call, owner: OWNER, w: fakeWork() }), 0, 'one the form already claimed is skipped');
  assert.deepEqual(taken.calls.map((c) => c.fn), ['tickets_unfiled', 'tickets_claim']);
});

test('a failing step does not stop the ticket being filed (tried once)', async () => {
  const d = db({ tickets_unfiled: [T], tickets_claim: true });
  fakeWork.started = null;
  const w = fakeWork({ learnleafTask: async () => { throw new Error('down'); }, fileIssue: async () => { throw new Error('down'); } });
  assert.equal(await fileNew({ call: d.call, owner: OWNER, image: async () => null, w }), 1);
  assert.deepEqual(d.calls.map((c) => c.fn), ['tickets_unfiled', 'tickets_claim']);
  assert.equal(fakeWork.started, null, 'no issue, no build run');
});

test('a closed issue or a Completed task closes its ticket, emailing once', async () => {
  const a = { ...T, ticketId: 'A', taskId: 'TB-A' }, b = { ...T, ticketId: 'B', taskId: 'TB-B', issueUrl: 'https://github.com/elliotmai/ourden/issues/2' }, c = { ...T, ticketId: 'C', taskId: 'TB-C', issueUrl: 'https://github.com/elliotmai/ourden/issues/3' };
  const done = [];
  const d = db({ tickets_list: [a, b, c], tickets_complete: ({ id }) => ({ changed: id !== 'C', ticket: { ...T, ticketId: id } }) });
  const mails = [];
  const shut = [];
  const w = fakeWork({ closedTicketIds: async () => ['A'], learnleafDone: async (o, id) => done.push(id), closeIssue: async (u) => shut.push(u), learnleafStatus: async (o, id) => (id === 'TB-A' ? 'In Progress' : 'Completed') });
  const n = await closeFinished({ call: d.call, owner: OWNER, w, mail: async (m) => mails.push(m) });
  assert.equal(n, 2, 'C was already closed');
  assert.deepEqual(done, ['TB-A']);
  assert.equal(shut.length, 2, 'a task finished in LearnLeaf closes its issue too');
  assert.deepEqual(d.calls.filter((x) => x.fn === 'tickets_complete').map((x) => x.args.id), ['A', 'B', 'C']);
  assert.deepEqual(mails.map((m) => m.subject), ['Your bug is done: Zoom', 'Your bug is done: Zoom']);
});

test('a build question is emailed to the owner only the first time', async () => {
  const q = { key: 'q:elliotmai/ourden#9', app: 'Our Den', title: 'Zoom', question: 'Which page?', url: 'https://github.com/x' };
  const d = db({ tickets_first_seen: ({ keys }) => keys.filter((k) => k !== 'q:old') });
  const mails = [];
  const n = await mailQuestions({ call: d.call, owner: OWNER, mail: async (m) => mails.push(m), w: fakeWork({ openQuestions: async () => [q, { ...q, key: 'q:old' }] }) });
  assert.equal(n, 1);
  assert.match(mails[0].subject, /Question on Our Den: Zoom/);
  assert.match(mails[0].text, /Which page\?/);
});

test('digests: nothing before 8 AM Central; daily only with something to do; weekly on Mondays', async () => {
  const mails = [];
  const d = db({ notify_once: true, tickets_list: [T] });
  const mail = async (m) => mails.push(m);
  assert.deepEqual(await digests({ call: d.call, owner: OWNER, mail, now: new Date('2026-12-07T13:00:00Z'), w: fakeWork() }), []);
  assert.deepEqual(await digests({ call: d.call, owner: OWNER, mail, now: new Date('2026-12-08T15:00:00Z'), w: fakeWork() }), [], 'Tuesday, nothing waiting');
  const busy = fakeWork({ dashboard: async () => ({ failing: [], needsInfo: [{ app: 'A', title: 'q', url: 'u' }], inReview: [], backlog: [], later: [] }) });
  assert.deepEqual(await digests({ call: d.call, owner: OWNER, mail, now: new Date('2026-12-07T15:00:00Z'), w: busy }), ['daily', 'weekly']);
  assert.match(mails[1].text, /New tickets this week: 1/);
  const ran = db({ notify_once: false });
  assert.deepEqual(await digests({ call: ran.call, owner: OWNER, mail, now: new Date('2026-12-07T15:00:00Z'), w: busy }), [], 'already sent today');
});

test('the build routine is fired with its token, or not at all without one', async () => {
  const { startBuild } = await import('./ticketsWork.mjs');
  const sent = [];
  const f = async (url, init) => { sent.push({ url, init }); return { ok: true, json: async () => ({ type: 'routine_fire', claude_code_session_url: 'https://claude.ai/code/session_01abc' }) }; };
  delete process.env.TICKETS_BUILD_TOKEN;
  assert.equal(await startBuild('x', { f }), false);
  process.env.TICKETS_BUILD_TOKEN = 'tok';
  assert.equal(await startBuild('New issues', { f }), 'https://claude.ai/code/session_01abc');
  assert.equal(await startBuild('x', { f: async () => ({ ok: true, json: async () => ({}) }) }), '');
  assert.equal(await startBuild('x', { f: async () => ({ ok: true, json: async () => ({ claude_code_session_id: 'cse_01B6G4iASHP2yf5XHTkB3DiS' }) }) }), 'https://claude.ai/code/session_01B6G4iASHP2yf5XHTkB3DiS', 'a cse_ id makes the session link');
  assert.match(sent[0].url, /\/v1\/claude_code\/routines\/trig_[A-Za-z0-9]+\/fire$/);
  assert.equal(sent[0].init.headers.authorization, 'Bearer tok');
  assert.equal(sent[0].init.headers['anthropic-beta'], 'experimental-cc-routine-2026-04-01');
  assert.deepEqual(JSON.parse(sent[0].init.body), { text: 'New issues' });
  await assert.rejects(startBuild('x', { f: async () => ({ ok: false, status: 401 }) }), /401/);
  delete process.env.TICKETS_BUILD_TOKEN;
});

test('the build board picks up the Claude session link from the PR', async () => {
  const { dashboard } = await import('./ticketsWork.mjs');
  process.env.TICKETS_GITHUB_TOKEN = 'tok';
  const issue = { number: 9, title: 'Zoom', html_url: 'https://github.com/elliotmai/ourden/issues/9', repository_url: 'https://api.github.com/repos/elliotmai/ourden', labels: [{ name: 'in-progress' }] };
  const pr = { number: 12, html_url: 'https://github.com/elliotmai/ourden/pull/12', repository_url: 'https://api.github.com/repos/elliotmai/ourden', draft: true,
    body: 'Fixes #9\n\nhttps://claude.ai/code/session_01XYZ' };
  const call = async (path) => ({ items: path.includes('type%3Apr') ? [pr] : [issue] });
  const board = await dashboard({ call });
  assert.equal(board.inReview[0].sessionUrl, 'https://claude.ai/code/session_01XYZ');
  assert.equal(board.inReview[0].pr, 12);
  delete process.env.TICKETS_GITHUB_TOKEN;
});

test('closing a ticket closes its issue and LearnLeaf task, and a failure there never throws', async () => {
  const { closeElsewhere } = await import('./ticketsRun.mjs');
  const did = [];
  const t = { ...T, issueUrl: 'https://github.com/elliotmai/ourden/issues/9', taskId: 'TB-261203-36' };
  await closeElsewhere(t, { owner: OWNER, w: fakeWork({ closeIssue: async (u) => did.push(u), learnleafDone: async (o, id) => did.push(id) }) });
  assert.deepEqual(did, [t.issueUrl, 'TB-261203-36']);
  await closeElsewhere(t, { owner: OWNER, w: fakeWork({ closeIssue: async () => { throw new Error('down'); }, learnleafDone: async () => { throw new Error('down'); } }) });
});

test('closeIssue closes the issue as completed, and only GitHub issue links', async () => {
  const { closeIssue } = await import('./ticketsWork.mjs');
  const sent = [];
  const call = async (path, init) => sent.push({ path, init });
  assert.equal(await closeIssue('https://github.com/elliotmai/ourden/issues/9', { call }), true);
  assert.deepEqual(sent[0], { path: '/repos/elliotmai/ourden/issues/9', init: { method: 'PATCH', body: { state: 'closed', state_reason: 'completed' } } });
  assert.equal(await closeIssue('https://github.com/someone/else/issues/1', { call }), false);
  assert.equal(await closeIssue('', { call }), false);
});
