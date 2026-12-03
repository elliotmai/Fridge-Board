/*
 * Ticket Booth's timed work in Hive (netlify/functions/tickets-run.mjs, every
 * five minutes), and the "it's done" notice every way of closing a ticket
 * shares:
 *
 *   file       new tickets get their LearnLeaf task and GitHub issue, and the
 *              build routine is started at once
 *   close      a closed GitHub issue or a Completed LearnLeaf task closes its
 *              ticket and emails the submitter (once; Hive says if it changed)
 *   questions  a build question on an issue reaches the owner once
 *   answers    the owner's answer on GitHub sends the issue back to the agent
 *   review     a draft PR (or failing checks) for a ticket asks the owner once
 *
 * Every ticket is a session in Hive Brain (toBrain): Claude working, needs
 * you (a question, a PR to review), or done. The Brain replaced Ticket
 * Booth's admin page (Eli, 2026-12-03).
 *
 * Alerts are kept to the fewest (Eli, 2026-12-03): one per event, a phone
 * push when the person uses Hive and an email only when no push went, and
 * nothing to an owner about a ticket they submitted themselves. No digests.
 *
 * Hive's ticket row is the one source of truth for whether a ticket is open.
 * The GitHub issue and the LearnLeaf task are copies of it: closing a ticket
 * anywhere (the issue, the task) closes it in Hive, and
 * Hive then closes the other two (closeElsewhere).
 */
import { rpc } from './notifyCenter.mjs';
import { admin } from './household.mjs';
import { sendEmail } from './email.mjs';
import { notify } from './notify.mjs';
import * as work from './ticketsWork.mjs';

/** Where an alert about tickets opens: Hive, whose Brain lists them. */
export const ADMIN_URL = 'https://hive.flyingdoublemranch.com/';
const TZ = 'America/Chicago';

export function resolvedEmail(t) {
  return {
    subject: `Your ${t.type || 'ticket'} is done: ${t.title}`,
    text: `Hey${t.name ? ` ${t.name}` : ''},\n\nYour ticket for ${t.app} has been resolved:\n\n"${t.title}"\n\nTicket ${t.ticketId}\n\nThanks for the report!`,
  };
}

/**
 * One alert per event, and as few as possible: a phone notification when the
 * person uses Hive, an email only when no phone took it. True if one of them
 * was sent, held for later, or turned off by the person (all count as handled).
 */
export async function buzz(to, note, send = notify) {
  try {
    const r = await send(to, { app: 'ticketbooth', ...note });
    return Boolean(r && (r.sent + r.queued + r.skipped) > 0);
  } catch (e) { if (e.status !== 404) console.warn('[tickets] notify failed:', e.message); return false; }
}

/** A push to the owner, else the email. Never throws. */
export async function alertOwner(owner, note, email, { send = notify, mail = sendEmail } = {}) {
  if (!owner) return false;
  if (await buzz({ user: owner.id }, note, send)) return true;
  try { await mail({ to: owner.email, ...email }); return true; } catch (e) { console.error('[tickets] owner email failed:', e.message); return false; }
}

/**
 * The submitter hears it's done, once: a push if they use Hive, else an email.
 * Nothing for an owner, who closed it or merged the fix themselves. Never throws.
 */
export async function resolveNotice(t, { mail = sendEmail, who, send = notify, owners = [] } = {}) {
  const email = String(t.email || '').toLowerCase();
  if (owners.some((o) => String(o.email || '').toLowerCase() === email)) return;
  let pushed = false;
  if (who) {
    try { pushed = await buzz(await who(t.email), { title: `Fixed in ${t.app}`, message: `Your ${t.type || 'ticket'} is done: ${t.title}`, tags: ['white_check_mark'] }, send); } catch { /* not a Hive person */ }
  }
  if (pushed) return;
  try { await mail({ to: t.email, ...resolvedEmail(t) }); } catch (e) { console.error('[tickets] resolved email failed:', e.message); }
}

const clip = (t, n) => { const s = String(t ?? '').replace(/\s+/g, ' ').trim(); return s.length > n ? `${s.slice(0, n - 1)}…` : s; };

/**
 * Report a ticket to Hive Brain as one of the owner's sessions: its title,
 * repo, agent link (else the issue) and state. `ev` is { type, status, owner,
 * summary, line, url? }: status working|waiting|done, owner claude|you|nothing.
 * Never throws.
 */
export async function toBrain(owner, t, ev, { call = rpc } = {}) {
  if (!owner?.id || !t?.ticketId) return null;
  const repo = /^https:\/\/github\.com\/([\w.-]+\/[\w.-]+)\/(?:issues|pull)\//.exec(t.issueUrl || '')?.[1];
  const url = ev.url || work.sessionLink(t.sessionUrl) || t.issueUrl || '';
  const p = {
    visibility: 'household',
    ...(repo && { repo }),
    node: {
      key: `ticket:${t.ticketId}`, kind: 'session', status: ev.status,
      title: clip(`Ticket: ${t.title} (${t.app})`, 200),
      attrs: { ticket: t.ticketId, ...(url && { url }), ...(t.issueUrl && { issue: t.issueUrl }) },
    },
    event: { type: ev.type, summary: clip(ev.summary, 480), next_owner: ev.owner, ...(ev.line && { next_line: clip(ev.line, 280) }) },
  };
  try { return await call('tickets_brain', { owner: owner.id, p }); } catch (e) { console.warn('[tickets] Brain report failed:', e.message); return null; }
}

/** Close a ticket; the notice goes only the first time. True if it was open. */
export async function closeTicket(id, deps) {
  const out = await (deps.call || rpc)('tickets_complete', { id });
  if (out?.changed) {
    await resolveNotice(out.ticket, deps);
    await toBrain(deps.owner, out.ticket, { type: 'done', status: 'done', owner: 'nothing', summary: `Done: ${out.ticket.title}` }, deps);
  }
  return Boolean(out?.changed);
}

/** Close a done ticket's copies: its GitHub issue and its LearnLeaf task. Never throws. */
export async function closeElsewhere(t, { owner, w = work } = {}) {
  if (t?.issueUrl && w.githubReady()) {
    try { await w.closeIssue(t.issueUrl); } catch (e) { console.warn('[tickets] issue not closed:', e.message); }
  }
  if (t?.taskId && owner) {
    try { await w.learnleafDone(owner, t.taskId); } catch (e) { console.warn('[tickets] LearnLeaf task not completed:', e.message); }
  }
}

/** Today in Central time, YYYY-MM-DD, and the hour and weekday there. */
export function central(now) {
  const parts = Object.fromEntries(new Intl.DateTimeFormat('en-US', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', hourCycle: 'h23', weekday: 'short' })
    .formatToParts(now).map((p) => [p.type, p.value]));
  return { day: `${parts.year}-${parts.month}-${parts.day}`, hour: Number(parts.hour), weekday: parts.weekday };
}

/** An attachment's bytes as base64, from Hive's storage (images only, up to 8 MB). */
async function imageBase64(path, a = admin()) {
  if (!a || /^https:\/\//.test(path)) return null;
  const res = await fetch(`${a.url}/storage/v1/object/ticket-uploads/${path}`, { headers: a.headers, signal: AbortSignal.timeout(15000) });
  if (!res.ok || !/^image\//.test(res.headers.get('content-type') || '')) return null;
  const buf = Buffer.from(await res.arrayBuffer());
  return buf.length <= 8 * 1048576 ? buf.toString('base64') : null;
}

/** New tickets: the LearnLeaf task and the GitHub issue. Each step is tried once. */
export async function fileNew({ call = rpc, owner, now = new Date(), image = imageBase64, w = work } = {}) {
  const todo = await call('tickets_unfiled', {});
  let filed = 0;
  const issues = [], reports = [];
  const sessions = new Map();
  for (const t of todo) {
    // The form files a ticket at once and this run catches any it missed:
    // whichever claims it first files it.
    if (!(await call('tickets_claim', { id: t.ticketId }))) continue;
    const fields = {};
    if (owner) {
      try { fields.taskId = await w.learnleafTask(owner, t, t.subjectId, central(now).day); } catch (e) { console.warn('[tickets] LearnLeaf task not made:', e.message); }
    }
    if (w.githubReady()) {
      try {
        const images = [];
        for (const [i, p] of (t.attachments || []).entries()) {
          const b64 = await image(p).catch(() => null);
          if (b64) images.push({ name: `${i + 1}-${String(p).split('/').pop().replace(/^[0-9]+-/, '')}`, base64: b64 });
        }
        fields.issueUrl = await w.fileIssue(t, images);
        issues.push({ id: t.ticketId, line: `${t.app}: ${t.title} ${fields.issueUrl}` });
      } catch (e) { console.warn('[tickets] GitHub issue not filed:', e.message); }
    }
    if (Object.keys(fields).length) await call('tickets_update', { id: t.ticketId, t: fields });
    reports.push({ ...t, ...fields });
    filed++;
  }
  // New issues start the build routine now, rather than at its next scheduled run.
  // Its session is saved on each ticket, for its Brain link. One run
  // works every waiting issue, so older open tickets with no agent link yet
  // get this run's link too.
  if (issues.length) {
    try {
      const sessionUrl = await w.startBuild(`New Ticket Booth issues:\n${issues.map((i) => i.line).join('\n')}`);
      if (sessionUrl) {
        for (const i of issues) { await call('tickets_update', { id: i.id, t: { sessionUrl } }); sessions.set(i.id, sessionUrl); }
        const mine = new Set(issues.map((i) => i.id));
        const open = await call('tickets_list', { f: { status: 'Open' } }).catch(() => []);
        for (const t of (Array.isArray(open) ? open : []).filter((x) => x.issueUrl && !x.sessionUrl && !mine.has(x.ticketId))) {
          await call('tickets_update', { id: t.ticketId, t: { sessionUrl } });
        }
      }
    } catch (e) { console.warn('[tickets] build routine not started:', e.message); }
  }
  for (const t of reports) {
    const sessionUrl = sessions.get(t.ticketId) || '';
    await toBrain(owner, { ...t, sessionUrl }, t.issueUrl
      ? { type: 'ticket', status: 'working', owner: 'claude', summary: `New ${t.type} from ${t.name || t.email}: ${t.title}`, line: sessionUrl ? 'The build agent is working on it' : 'Filed; the build agent picks it up on its next run' }
      : { type: 'ticket', status: 'waiting', owner: 'you', summary: `New ${t.type} from ${t.name || t.email}: ${t.title}`, line: 'Not filed on GitHub: look at it by hand' }, { call });
  }
  return filed;
}

/** Closed issues and finished LearnLeaf tasks close their tickets. */
export async function closeFinished(deps) {
  const { call = rpc, owner, w = work } = deps;
  const open = await call('tickets_list', { f: { status: 'Open' } });
  if (!open.length) return 0;
  let closed = 0;
  if (w.githubReady()) {
    const done = new Set(await w.closedTicketIds().catch(() => []));
    for (const t of open.filter((x) => done.has(x.ticketId))) {
      if (t.taskId && owner) { try { await w.learnleafDone(owner, t.taskId); } catch (e) { console.warn('[tickets] LearnLeaf task not completed:', e.message); } }
      if (await closeTicket(t.ticketId, deps)) closed++;
      t.status = 'Complete';
    }
  }
  if (owner) {
    for (const t of open.filter((x) => x.status === 'Open' && x.taskId)) {
      const status = await w.learnleafStatus(owner, t.taskId).catch(() => null);
      if (status !== 'Completed') continue;
      await closeElsewhere({ issueUrl: t.issueUrl }, { w });
      if (await closeTicket(t.ticketId, deps)) closed++;
    }
  }
  return closed;
}

/** The open ticket for a GitHub issue link, if any. */
async function ticketFor(call, issueUrl) {
  const open = await call('tickets_list', { f: { status: 'Open' } }).catch(() => []);
  return (Array.isArray(open) ? open : []).find((t) => t.issueUrl === issueUrl) || null;
}

/**
 * A new build question on an issue reaches the owner once (a push, else an
 * email), and the ticket shows as needing them in the Brain. They answer on
 * the issue; answers() sends it back to the agent.
 */
export async function mailQuestions({ call = rpc, owner, mail = sendEmail, send = notify, w = work } = {}) {
  if (!owner || !w.githubReady()) return 0;
  const qs = (await w.openQuestions()).filter((q) => q.fromAgent !== false);
  if (!qs.length) return 0;
  const fresh = new Set(await call('tickets_first_seen', { keys: qs.map((q) => q.key) }));
  let sent = 0;
  for (const q of qs.filter((x) => fresh.has(x.key))) {
    const ask = clip(String(q.question || 'The build agent needs your answer.').replace(/---\s*_Generated by.*$/s, ''), 400);
    const note = { title: `Question on ${q.app}: ${q.title}`, message: ask, click: q.url, tags: ['question'] };
    const email = {
      subject: `[Ticket Booth] Question on ${q.app}: ${q.title}`,
      text: `The build agent needs your input on "${q.title}" (${q.app}):\n\n${q.question}\n\nAnswer with a comment on the issue; the agent picks it back up:\n${q.url}`,
    };
    if (await alertOwner(owner, note, email, { send, mail })) sent++;
    const t = await ticketFor(call, q.url);
    if (t) await toBrain(owner, t, { type: 'question', status: 'waiting', owner: 'you', summary: `The agent asked: ${ask}`, line: `Answer on GitHub: ${q.url}`, url: q.url }, { call });
  }
  return sent;
}

/**
 * The owner answered a question on the issue (the last comment isn't the
 * agent's): the issue goes back to the agent, which starts now, and the
 * ticket shows Claude working again.
 */
export async function answers({ call = rpc, owner, w = work } = {}) {
  if (!w.githubReady()) return 0;
  const done = (await w.openQuestions()).filter((q) => q.fromAgent === false && q.question);
  let n = 0;
  for (const q of done) {
    try { await w.requeueIssue(q.repo, q.issue); } catch (e) { console.warn('[tickets] answered issue not re-queued:', e.message); continue; }
    n++;
    let sessionUrl = '';
    try { sessionUrl = (await w.startBuild(`The owner answered a question on ${q.repo}#${q.issue}: ${q.url}`)) || ''; } catch (e) { console.warn('[tickets] build routine not started:', e.message); }
    const t = await ticketFor(call, q.url);
    if (!t) continue;
    if (sessionUrl) await call('tickets_update', { id: t.ticketId, t: { sessionUrl } });
    await toBrain(owner, { ...t, sessionUrl: sessionUrl || t.sessionUrl }, { type: 'answered', status: 'working', owner: 'claude', summary: 'You answered; the build agent is back on it', line: 'The build agent is working on it' }, { call });
  }
  return n;
}

/** A draft PR for a ticket, or failing checks on one, asks the owner once (in the Brain). */
export async function reviews({ call = rpc, owner, w = work } = {}) {
  if (!owner || !w.githubReady()) return 0;
  const d = await w.dashboard();
  const items = [
    ...d.inReview.filter((x) => x.prUrl).map((x) => ({ x, key: `pr:${x.prUrl}`, line: `Review draft PR #${x.pr}`, url: x.prUrl })),
    ...d.failing.map((x) => ({ x, key: `fail:${x.prUrl || x.url}`, line: x.pr ? `Checks failing on PR #${x.pr}` : 'The agent gave up: look at it by hand', url: x.prUrl || x.url })),
  ];
  if (!items.length) return 0;
  const fresh = new Set(await call('tickets_first_seen', { keys: items.map((i) => i.key) }));
  let n = 0;
  for (const i of items.filter((y) => fresh.has(y.key))) {
    const t = await ticketFor(call, i.x.url);
    if (!t) continue;
    await toBrain(owner, { ...t, sessionUrl: i.x.sessionUrl || t.sessionUrl }, { type: 'review', status: 'waiting', owner: 'you', summary: i.line, line: `${i.line}: ${i.url}`, url: i.url }, { call });
    n++;
  }
  return n;
}
