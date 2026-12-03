/*
 * Ticket Booth's timed work in Hive (netlify/functions/tickets-run.mjs, every
 * five minutes), and the "it's done" notice every way of closing a ticket
 * shares:
 *
 *   file       new tickets get their LearnLeaf task and GitHub issue, and the
 *              build routine is started at once
 *   close      a closed GitHub issue or a Completed LearnLeaf task closes its
 *              ticket and emails the submitter (once; Hive says if it changed)
 *   questions  a build question on an issue is emailed to the owner once
 *   digests    8 AM Central: what needs the owner today; Mondays: the week
 *
 * Hive's ticket row is the one source of truth for whether a ticket is open.
 * The GitHub issue and the LearnLeaf task are copies of it: closing a ticket
 * anywhere (Resolve on the board, the issue, the task) closes it in Hive, and
 * Hive then closes the other two (closeElsewhere).
 */
import { rpc } from './notifyCenter.mjs';
import { admin } from './household.mjs';
import { sendEmail } from './email.mjs';
import { notify } from './notify.mjs';
import * as work from './ticketsWork.mjs';

export const ADMIN_URL = 'https://tickets.flyingdoublemranch.com/admin.html';
const TZ = 'America/Chicago';

export function resolvedEmail(t) {
  return {
    subject: `Your ${t.type || 'ticket'} is done: ${t.title}`,
    text: `Hey${t.name ? ` ${t.name}` : ''},\n\nYour ticket for ${t.app} has been resolved:\n\n"${t.title}"\n\nTicket ${t.ticketId}\n\nThanks for the report!`,
  };
}

/** Best effort: a phone notification never stops anything. */
export async function buzz(to, note, send = notify) {
  try { await send(to, { app: 'ticketbooth', ...note }); } catch (e) { if (e.status !== 404) console.warn('[tickets] notify failed:', e.message); }
}

/** The submitter hears it's done: an email, and a phone notification if they use Hive. Never throws. */
export async function resolveNotice(t, { mail = sendEmail, who, send = notify } = {}) {
  try { await mail({ to: t.email, ...resolvedEmail(t) }); } catch (e) { console.error('[tickets] resolved email failed:', e.message); }
  if (!who) return;
  try { await buzz(await who(t.email), { title: `Fixed in ${t.app}`, message: `Your ${t.type || 'ticket'} is done: ${t.title}`, tags: ['white_check_mark'] }, send); } catch { /* not a Hive person */ }
}

/** Close a ticket; the notice goes only the first time. True if it was open. */
export async function closeTicket(id, deps) {
  const out = await (deps.call || rpc)('tickets_complete', { id });
  if (out?.changed) await resolveNotice(out.ticket, deps);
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
  const issues = [];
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
    filed++;
  }
  // New issues start the build routine now, rather than at its next scheduled run.
  // Its session is saved on each ticket, for the admin page's link.
  if (issues.length) {
    try {
      const sessionUrl = await w.startBuild(`New Ticket Booth issues:\n${issues.map((i) => i.line).join('\n')}`);
      if (sessionUrl) for (const i of issues) await call('tickets_update', { id: i.id, t: { sessionUrl } });
    } catch (e) { console.warn('[tickets] build routine not started:', e.message); }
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

/** A new build question on an issue is emailed to the owner once. */
export async function mailQuestions({ call = rpc, owner, mail = sendEmail, w = work } = {}) {
  if (!owner || !w.githubReady()) return 0;
  const qs = await w.openQuestions();
  if (!qs.length) return 0;
  const fresh = new Set(await call('tickets_first_seen', { keys: qs.map((q) => q.key) }));
  let sent = 0;
  for (const q of qs.filter((x) => fresh.has(x.key))) {
    await mail({
      to: owner.email,
      subject: `[Ticket Booth] Question on ${q.app}: ${q.title}`,
      text: `The build agent needs your input on "${q.title}" (${q.app}):\n\n${q.question}\n\nAnswer in the admin page, or reply on the issue and remove the 'needs-info' label:\n${q.url}\n\nAdmin page: ${ADMIN_URL}`,
    }).then(() => sent++, (e) => console.error('[tickets] question email failed:', e.message));
  }
  return sent;
}

const lines = (list, link = (x) => x.prUrl || x.url) => list.map((x) => `- ${x.app}: ${x.title}  ${link(x) || ''}`).join('\n');

/** The daily (if anything needs the owner) and Monday digests, each once. */
export async function digests({ call = rpc, owner, mail = sendEmail, now = new Date(), w = work } = {}) {
  if (!owner || !w.githubReady()) return [];
  const { day, hour, weekday } = central(now);
  if (hour < 8) return [];
  const sent = [];
  const once = (job) => call('notify_once', { job_: job, day_: day });
  if (await once('tickets-daily')) {
    const d = await w.dashboard();
    if (d.failing.length || d.needsInfo.length || d.inReview.length) {
      let text = 'Ticket Booth — daily action digest\n\n';
      if (d.failing.length) text += `!! AUTO-FIX GAVE UP (${d.failing.length}) — need a human:\n${lines(d.failing)}\n\n`;
      text += `QUESTIONS AWAITING YOU (${d.needsInfo.length}):\n${lines(d.needsInfo, (x) => x.url)}\n\nDRAFT PRs TO REVIEW (${d.inReview.length}):\n${lines(d.inReview)}\n\nAdmin page: ${ADMIN_URL}`;
      await mail({ to: owner.email, subject: `[Ticket Booth] Daily: ${d.failing.length} failing, ${d.needsInfo.length} questions, ${d.inReview.length} PRs`, text });
      sent.push('daily');
    }
  }
  if (weekday === 'Mon' && (await once('tickets-weekly'))) {
    const d = await w.dashboard();
    const week = await call('tickets_list', { f: { since: new Date(now.getTime() - 7 * 86400000).toISOString() } });
    let text = `Ticket Booth — weekly rollup\n\nNew tickets this week: ${week.length}\nQuestions awaiting you: ${d.needsInfo.length}\nDraft PRs open for review: ${d.inReview.length}\nBacklog (filed, not yet worked): ${d.backlog.length}\n\n`;
    if (d.needsInfo.length) text += `QUESTIONS:\n${lines(d.needsInfo, (x) => x.url)}\n\n`;
    if (d.inReview.length) text += `PRs TO REVIEW:\n${lines(d.inReview)}\n\n`;
    await mail({ to: owner.email, subject: '[Ticket Booth] Weekly rollup', text: `${text}Admin page: ${ADMIN_URL}` });
    sent.push('weekly');
  }
  return sent;
}
