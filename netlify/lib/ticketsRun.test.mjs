import { test } from 'node:test';
import assert from 'node:assert/strict';
import { answers, central, closeFinished, fileNew, mailQuestions, merges, toBrain } from './ticketsRun.mjs';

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
  requeueIssue: async (repo, n) => { fakeWork.requeued = `${repo}#${n}`; },
  ...over,
});

test('central time: day, hour and weekday in Chicago', () => {
  assert.deepEqual(central(new Date('2026-12-07T14:30:00Z')), { day: '2026-12-07', hour: 8, weekday: 'Mon' });
  assert.equal(central(new Date('2026-12-08T03:00:00Z')).day, '2026-12-07');
});

test('a new ticket is claimed, then gets its task, issue and agent session', async () => {
  const old = { ...T, ticketId: '261202-1', issueUrl: 'https://github.com/elliotmai/ourden/issues/1', sessionUrl: '' };
  const d = db({ tickets_unfiled: [T], tickets_update: T, tickets_claim: true, tickets_list: [{ ...T, issueUrl: 'x' }, old, { ...old, ticketId: 'has', sessionUrl: 'https://claude.ai/code/session_old' }] });
  const n = await fileNew({ call: d.call, owner: OWNER, image: async () => 'QUJD', w: fakeWork() });
  assert.equal(n, 1);
  assert.deepEqual(d.calls.map((c) => c.fn), ['tickets_unfiled', 'tickets_claim', 'tickets_update', 'tickets_update', 'tickets_list', 'tickets_update', 'tickets_brain']);
  const rep = d.calls[6].args;
  assert.equal(rep.owner, 'o1');
  assert.equal(rep.p.node.key, 'ticket:261203-36');
  assert.equal(rep.p.node.kind, 'session');
  assert.equal(rep.p.node.attrs.url, 'https://claude.ai/code/session_run1', 'the Brain links to the agent');
  assert.equal(rep.p.repo, 'elliotmai/ourden');
  assert.equal(rep.p.event.next_owner, 'claude');
  assert.deepEqual(d.calls[5].args, { id: '261202-1', t: { sessionUrl: 'https://claude.ai/code/session_run1' } }, 'an older ticket with no agent link gets this run');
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
  assert.deepEqual(d.calls.map((c) => c.fn), ['tickets_unfiled', 'tickets_claim', 'tickets_brain']);
  assert.equal(d.calls[2].args.p.event.next_owner, 'you', 'an unfiled ticket needs the owner');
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
  const n = await mailQuestions({ call: d.call, owner: OWNER, send: async () => { throw Object.assign(new Error('no phone'), { status: 404 }); }, mail: async (m) => mails.push(m), w: fakeWork({ openQuestions: async () => [q, { ...q, key: 'q:old' }] }) });
  assert.equal(n, 1);
  const pushes = [];
  const p = await mailQuestions({ call: d.call, owner: OWNER, send: async (to, note) => { pushes.push({ to, note }); return { sent: 1, failed: 0, queued: 0, skipped: 0 }; }, mail: async (m) => mails.push(m), w: fakeWork({ openQuestions: async () => [q] }) });
  assert.equal(p, 1);
  assert.equal(mails.length, 1, 'a push that went means no email');
  assert.deepEqual(pushes[0].to, { user: 'o1' });
  assert.match(pushes[0].note.message, /Which page\?/);
  assert.match(mails[0].subject, /Question on Our Den: Zoom/);
  assert.match(mails[0].text, /Which page\?/);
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
  assert.match(JSON.parse(sent[0].init.body).text, /^New issues\n\nOwner's standing rules/);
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

test('toBrain: a session per ticket, only GitHub repos, and a failure never throws', async () => {
  const d = db({ tickets_brain: { ok: true } });
  await toBrain(OWNER, { ...T, issueUrl: 'https://github.com/elliotmai/ourden/issues/9', sessionUrl: '' }, { type: 'done', status: 'done', owner: 'nothing', summary: 'Done' }, { call: d.call });
  const p = d.calls[0].args.p;
  assert.equal(p.node.status, 'done');
  assert.equal(p.node.attrs.url, 'https://github.com/elliotmai/ourden/issues/9', 'no agent yet: the issue');
  assert.equal(p.node.title, 'Ticket: Zoom (Our Den)');
  assert.equal(await toBrain(null, T, { type: 'x' }, { call: d.call }), null, 'no owner, no report');
  assert.equal(await toBrain(OWNER, T, { type: 'x', status: 'working', owner: 'claude', summary: 's' }, { call: async () => { throw new Error('down'); } }), null);
});

test('an answer on the issue sends it back to the agent and shows Claude working', async () => {
  const issue = 'https://github.com/elliotmai/ourden/issues/9';
  const d = db({ tickets_list: [{ ...T, issueUrl: issue }], tickets_update: T, tickets_brain: {} });
  const qs = [
    { key: 'q:a', repo: 'elliotmai/ourden', issue: 9, url: issue, question: 'The settings page', fromAgent: false },
    { key: 'q:b', repo: 'elliotmai/ourden', issue: 10, url: 'x', question: 'Which page?\n---\n_Generated by [Claude Code](https://claude.ai/code)_', fromAgent: true },
  ];
  fakeWork.requeued = null;
  assert.equal(await answers({ call: d.call, owner: OWNER, w: fakeWork({ openQuestions: async () => qs }) }), 1);
  assert.equal(fakeWork.requeued, 'elliotmai/ourden#9');
  assert.deepEqual(d.calls.find((c) => c.fn === 'tickets_update').args, { id: '261203-36', t: { sessionUrl: 'https://claude.ai/code/session_run1' } });
  assert.equal(d.calls.find((c) => c.fn === 'tickets_brain').args.p.event.next_owner, 'claude');
});

test('a green batch PR merges itself; failing checks or a refused merge ask once', async () => {
  const issue = 'https://github.com/elliotmai/ourden/issues/9';
  const pr = { repo: 'elliotmai/ourden', number: 12, url: 'https://github.com/elliotmai/ourden/pull/12', draft: true, sha: 'abc', ref: 'ticket/batch-1', body: 'Fixes #9 — zoom', mergeable: true };
  const merged = [];
  const d = db({ tickets_list: [{ ...T, issueUrl: issue }], tickets_first_seen: ({ keys }) => keys, tickets_brain: {} });
  const green = fakeWork({ batchPRs: async () => [pr], prChecks: async () => 'green', mergePR: async (p) => merged.push(p.number) });
  assert.equal(await merges({ call: d.call, owner: OWNER, w: green }), 1);
  assert.deepEqual(merged, [12]);
  assert.ok(!d.calls.some((c) => c.fn === 'tickets_brain'), 'a merge needs nothing from the owner');
  const wait = fakeWork({ batchPRs: async () => [pr], prChecks: async () => 'pending', mergePR: async () => { throw new Error('should wait'); } });
  assert.equal(await merges({ call: d.call, owner: OWNER, w: wait }), 0);
  const bad = db({ tickets_list: [{ ...T, issueUrl: issue }], tickets_first_seen: ({ keys }) => keys, tickets_brain: {} });
  await merges({ call: bad.call, owner: OWNER, w: fakeWork({ batchPRs: async () => [pr], prChecks: async () => 'failing' }) });
  const p = bad.calls.find((c) => c.fn === 'tickets_brain').args.p;
  assert.equal(p.event.next_owner, 'you');
  assert.match(p.event.summary, /Checks failing on PR #12/);
  assert.equal(bad.calls.find((c) => c.fn === 'tickets_first_seen').args.keys[0], 'fail:https://github.com/elliotmai/ourden/pull/12:abc', 'once per head commit');
  const refused = db({ tickets_list: [{ ...T, issueUrl: issue }], tickets_first_seen: ({ keys }) => keys, tickets_brain: {} });
  await merges({ call: refused.call, owner: OWNER, w: fakeWork({ batchPRs: async () => [pr], prChecks: async () => 'green', mergePR: async () => { throw new Error('GitHub 403'); } }) });
  assert.match(refused.calls.find((c) => c.fn === 'tickets_brain').args.p.event.summary, /merge it by hand/);
});

test('prChecks: green only when every check passed and the head has sat still', async () => {
  const { prChecks } = await import('./ticketsWork.mjs');
  const pr = { repo: 'elliotmai/ourden', sha: 'abc' };
  const at = '2026-12-03T10:00:00Z';
  const gh = (runs, statuses) => async (path) => (path.includes('check-runs') ? { check_runs: runs } : path.endsWith('/status') ? { statuses } : { commit: { committer: { date: at } } });
  const later = Date.parse(at) + 31 * 60000;
  assert.equal(await prChecks(pr, { call: gh([{ status: 'completed', conclusion: 'success' }], [{ state: 'success' }]), now: later }), 'green');
  assert.equal(await prChecks(pr, { call: gh([{ status: 'completed', conclusion: 'success' }], []), now: Date.parse(at) + 60000 }), 'pending', 'a fresh push waits');
  assert.equal(await prChecks(pr, { call: gh([{ status: 'in_progress' }], []), now: later }), 'pending');
  assert.equal(await prChecks(pr, { call: gh([{ status: 'completed', conclusion: 'failure' }], []), now: later }), 'failing');
  assert.equal(await prChecks(pr, { call: gh([], [{ state: 'error' }]), now: later }), 'failing');
});

test('mergePR marks a draft ready, then squash-merges the head it checked; only batch PRs', async () => {
  const { mergePR } = await import('./ticketsWork.mjs');
  const sent = [];
  const call = async (path, init) => { sent.push({ path, init }); return {}; };
  await mergePR({ repo: 'elliotmai/ourden', number: 12, draft: true, sha: 'abc', ref: 'ticket/batch-1', nodeId: 'PR_1' }, { call });
  assert.equal(sent[0].path, '/graphql');
  assert.deepEqual(sent[1], { path: '/repos/elliotmai/ourden/pulls/12/merge', init: { method: 'PUT', body: { merge_method: 'squash', sha: 'abc' } } });
  await assert.rejects(mergePR({ repo: 'elliotmai/ourden', number: 3, ref: 'feature/x', sha: 'a' }, { call }), /Not a ticket batch PR/);
  await assert.rejects(mergePR({ repo: 'someone/else', number: 3, ref: 'ticket/batch-1', sha: 'a' }, { call }), /Not a ticket batch PR/);
});

test('every build run carries the owner’s rules: flag devious tickets', async () => {
  const { startBuild } = await import('./ticketsWork.mjs');
  let body = null;
  process.env.TICKETS_BUILD_TOKEN = 'tok';
  await startBuild('New issues', { f: async (u, init) => { body = JSON.parse(init.body); return { ok: true, json: async () => ({}) }; } });
  delete process.env.TICKETS_BUILD_TOKEN;
  assert.match(body.text, /^New issues/);
  assert.match(body.text, /'flagged'/);
  assert.match(body.text, /do not build anything/);
  assert.match(body.text, /Project coordinator/);
});

test('a flagged ticket asks the owner to decide', async () => {
  const issue = 'https://github.com/elliotmai/ourden/issues/9';
  const q = { key: 'q:f', app: 'Our Den', title: 'Zoom', question: 'Looks like spam.\n---\n_Generated by [Claude Code](https://claude.ai/code)_', url: issue, fromAgent: true, flagged: true };
  const d = db({ tickets_first_seen: ({ keys }) => keys, tickets_list: [{ ...T, issueUrl: issue }], tickets_brain: {} });
  const pushes = [];
  await mailQuestions({ call: d.call, owner: OWNER, send: async (to, note) => { pushes.push(note); return { sent: 1, failed: 0, queued: 0, skipped: 0 }; }, mail: async () => {}, w: fakeWork({ openQuestions: async () => [q] }) });
  assert.match(pushes[0].title, /^Flagged ticket/);
  assert.match(d.calls.find((c) => c.fn === 'tickets_brain').args.p.event.summary, /^Flagged as suspicious: Looks like spam\./);
});

test('a ticket no project thread picked up in 30 minutes asks the owner once', async () => {
  const issue = 'https://github.com/elliotmai/ourden/issues/9';
  const now = Date.parse('2026-12-03T12:00:00Z');
  const board = { failing: [], needsInfo: [], inReview: [], later: [], backlog: [{ url: issue, created: '2026-12-03T11:00:00Z' }, { url: 'https://github.com/elliotmai/ourden/issues/10', created: '2026-12-03T11:50:00Z' }] };
  const d = db({ tickets_list: [{ ...T, issueUrl: issue }], tickets_first_seen: ({ keys }) => keys, tickets_brain: {} });
  await merges({ call: d.call, owner: OWNER, now, w: fakeWork({ batchPRs: async () => [], dashboard: async () => board }) });
  assert.deepEqual(d.calls.find((c) => c.fn === 'tickets_first_seen').args.keys, [`stuck:${issue}`], 'a fresh one still has time');
  assert.match(d.calls.find((c) => c.fn === 'tickets_brain').args.p.event.summary, /No project thread/);
});
