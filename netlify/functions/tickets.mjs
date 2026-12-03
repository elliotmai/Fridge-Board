/*
 * Ticket Booth, served by Hive: tickets are kept in Hive's database (tickets
 * schema, supabase/migrations/20261203010000_tickets.sql), attachments in a
 * private storage bucket, and both emails go out through Resend
 * (netlify/lib/email.mjs). No Google Apps Script or sheet is involved.
 *
 *   POST /api/tickets { action, ... } → { ok, ... }
 *
 * Anyone (Ticket Booth's form at tickets.flyingdoublemranch.com):
 *     apps       → { apps: [{ id, name }] }       the form's app picker: the owner's
 *                LearnLeaf "Personal Projects" subjects, else tickets.apps
 *     uploads    { files: [{ name, type, size }] } → { uploads: [{ path, url }] }
 *                one signed upload link per file; the page PUTs each file there
 *     submit     { ticket: { app, type, title, details, email, name }, subjectId?, files: [path] }
 *                → { ticketId }; emails and buzzes the household owners. The
 *                LearnLeaf task and GitHub issue follow within five minutes
 *                (netlify/functions/tickets-run.mjs).
 *
 * The household owner, from the admin page opened inside Hive (it sends a
 * Hive pass made for 'feedback' in x-hive-pass):
 *     admin      → { tickets, board }             open tickets (attachment links signed)
 *                and the build pipeline from GitHub
 *     resolve    { ticketId, quiet? } → { changed } marks it done and emails the
 *                submitter once (quiet: no email, for spam and duplicates)
 *     requeue    { ticketId }                     clears its build-pipeline state
 *     answer     { repo, issue, answer }           answers a build question (re-queues it)
 *     label      { repo, issue, add?, remove? }    "later" on or off
 *
 * Ticket Booth's automation, with the app key Hive made it (x-hive-notify-key,
 * MADE_KEYS in notify.mjs):
 *     create, update, complete, get, list, apps   as before
 *
 * Environment: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY, RESEND_API_KEY
 * (EMAIL_FROM optional), NTFY_* for phone notifications.
 */
import { randomUUID } from 'node:crypto';
import { appFor, target } from './notify.mjs';
import { rpc } from '../lib/notifyCenter.mjs';
import { admin, adminRead } from '../lib/household.mjs';
import { sendEmail } from '../lib/email.mjs';
import { notify } from '../lib/notify.mjs';
import { ADMIN_URL, alertOwner, closeElsewhere, fileNew, resolveNotice } from '../lib/ticketsRun.mjs';
import { answer, dashboard, label, learnleafApps, startBuild } from '../lib/ticketsWork.mjs';
import { verifyPass } from '../lib/hiveAssertion.mjs';
import { HIVE_PUBLIC_KEY } from '../../src/config/hive.js';
import { isAppOrigin, json } from '../lib/shared.mjs';

export const config = { path: '/api/tickets' };

const ID = /^[0-9]{6}-[0-9]{1,9}$/;
const BUCKET = 'ticket-uploads';
const UPLOAD = /^incoming\/[0-9a-f-]{36}\/[0-9]{1,2}-[A-Za-z0-9._-]{1,120}$/;
const MAX_FILES = 10;
const MAX_FILE = 20 * 1048576;
const str = (v, max) => (typeof v === 'string' ? v.trim().slice(0, max) : '');

class BadRequest extends Error {}

/** A new ticket's fields, checked. Throws BadRequest. */
export function cleanTicket(t) {
  if (!t || typeof t !== 'object') throw new BadRequest('ticket must be an object');
  const out = {
    app: str(t.app, 120), type: str(t.type, 40) || 'bug', title: str(t.title, 500),
    details: str(t.details, 20000), email: str(t.email, 320), name: str(t.name, 200),
  };
  if (!out.app || !out.title || !out.details || !out.email) throw new BadRequest('app, title, details and email are needed');
  if (!/^[^@\s]+@[^@\s]+\.[^@\s]+$/.test(out.email)) throw new BadRequest('That email address doesn’t look right');
  return out;
}

/** The fields a ticket may change after it's made, checked. Throws BadRequest. */
export function cleanFields(f) {
  if (!f || typeof f !== 'object' || Array.isArray(f)) throw new BadRequest('fields must be an object');
  const out = {};
  if ('attachments' in f) {
    if (!Array.isArray(f.attachments) || f.attachments.length > 20 || !f.attachments.every((u) => typeof u === 'string' && /^https:\/\//.test(u) && u.length <= 1000)) {
      throw new BadRequest('attachments must be up to 20 https links');
    }
    out.attachments = f.attachments;
  }
  if ('taskId' in f) out.taskId = str(f.taskId, 200);
  if ('issueUrl' in f) out.issueUrl = str(f.issueUrl, 500);
  if ('pipeline' in f) out.pipeline = str(f.pipeline, 4000);
  return out;
}

export function cleanFilter(f = {}) {
  const out = {};
  if (f.status === 'Open' || f.status === 'Complete') out.status = f.status;
  if (f.unpicked === true) out.unpicked = true;
  if (f.withTask === true) out.withTask = true;
  if (typeof f.since === 'string' && !Number.isNaN(Date.parse(f.since))) out.since = new Date(f.since).toISOString();
  if (Number.isInteger(f.limit)) out.limit = f.limit;
  return out;
}

/** The files a submitter wants to attach, checked. Throws BadRequest. */
export function cleanUploads(files) {
  if (!Array.isArray(files) || files.length < 1 || files.length > MAX_FILES) throw new BadRequest(`Attach 1 to ${MAX_FILES} files`);
  return files.map((f, i) => {
    const type = str(f?.type, 100);
    if (!/^(image|video)\/[a-z0-9.+-]+$/i.test(type)) throw new BadRequest('Only photos and videos can be attached');
    if (!Number.isInteger(f.size) || f.size < 1 || f.size > MAX_FILE) throw new BadRequest('Each file can be up to 20 MB');
    const safe = (str(f.name, 200) || 'file').replace(/[^A-Za-z0-9._-]+/g, '_').replace(/^[._]+/, '').slice(-100) || 'file';
    return { index: i, type, safe };
  });
}

const ticketId = (body) => {
  if (!ID.test(String(body.ticketId || ''))) throw new BadRequest('ticketId must look like 261203-36');
  return body.ticketId;
};

/* ------------------------------------------------------------ storage -- */

async function storage(path, body, a = admin()) {
  if (!a) throw Object.assign(new Error('Supabase is not set up for Hive'), { unconfigured: true });
  const res = await fetch(`${a.url}/storage/v1/${path}`, {
    method: 'POST',
    headers: { ...a.headers, 'content-type': 'application/json' },
    body: JSON.stringify(body || {}),
    signal: AbortSignal.timeout(8000),
  });
  if (!res.ok) throw new Error(`storage ${path.split('/')[1]} answered ${res.status}`);
  return { out: await res.json(), base: `${a.url}/storage/v1` };
}

/** A link the browser can PUT one file to (good for two hours). */
export async function uploadLink(path) {
  const { out, base } = await storage(`object/upload/sign/${BUCKET}/${path}`);
  return `${base}${out.url}`;
}

/** A link to read an attachment for `seconds`, or the stored link as it is (old Drive ones). */
export async function readLink(stored, seconds = 7 * 86400) {
  if (/^https:\/\//.test(stored)) return stored;
  if (!UPLOAD.test(stored)) return null;
  const { out, base } = await storage(`object/sign/${BUCKET}/${stored}`, { expiresIn: seconds });
  return `${base}${out.signedURL}`;
}

/* ------------------------------------------------------------- people -- */

/** Household owners: [{ id, email, name }]. */
export async function owners(read = adminRead) {
  const rows = await read('household_members?select=user_id&role=eq.owner', 'core');
  if (!rows.length) return [];
  const ids = rows.map((r) => r.user_id).join(',');
  const people = await read(`profiles?select=id,email,display_name&id=in.(${ids})`, 'core');
  return people.filter((p) => p.email).map((p) => ({ id: p.id, email: p.email, name: p.display_name || '' }));
}

/** The owner a Hive pass for 'feedback' belongs to, or null. */
export async function ownerFromPass(req, { verify = verifyPass, list = owners, now = Date.now() } = {}) {
  const pass = req.headers.get('x-hive-pass');
  if (!pass) return null;
  let claims;
  try { claims = verify(pass, 'feedback', HIVE_PUBLIC_KEY, { now }); } catch (e) {
    console.warn('[tickets] refused a pass:', e.message);
    return null;
  }
  return (await list()).find((o) => o.id === claims.sub) || null;
}

/* ------------------------------------------------------------- emails -- */

export function newTicketEmail(t, links) {
  let text = `Ticket ${t.ticketId}\nApp: ${t.app}\nType: ${t.type}\nFrom: ${t.name || '(no name)'} <${t.email}>\n\n${t.title}\n\n${t.details}\n`;
  if (links.length) text += `\nAttachments (links work for 7 days):\n${links.map((l) => `- ${l}`).join('\n')}\n`;
  text += `\n---\nMark it resolved in the admin page to email the submitter that it's done:\n${ADMIN_URL}\n`;
  return { subject: `[${t.app}] New ${t.type}: ${t.title}`, text, replyTo: t.email };
}

/* ------------------------------------------------------------ handler -- */

const DEFAULTS = {
  app: appFor, call: rpc, owner: ownerFromPass, people: owners, mail: sendEmail, upload: uploadLink, read: readLink,
  send: notify, who: (email) => target({ email }, { app: 'ticketbooth' }), uuid: randomUUID,
  subjects: learnleafApps, board: dashboard, reply: answer, relabel: label, build: startBuild, file: fileNew, elsewhere: closeElsewhere,
};

/** The form's app list: the active subjects of the owner's LearnLeaf "Personal Projects", else Hive's own list. */
async function appList(d) {
  try {
    const [owner] = await d.people();
    const apps = owner ? await d.subjects(owner) : [];
    if (apps.length) return apps;
  } catch (e) { console.warn('[tickets] LearnLeaf apps unread:', e.message); }
  return (await d.call('tickets_apps', {})).map((n) => ({ id: n, name: n }));
}

export async function handle(req, deps = {}, context = null) {
  const d = { ...DEFAULTS, ...deps };
  const origin = req.headers.get('origin');
  const cors = isAppOrigin(origin) ? { 'access-control-allow-origin': origin, vary: 'origin' } : {};
  const reply = (status, body) => json(status, body, cors);
  if (req.method === 'OPTIONS') {
    return new Response(null, { status: 204, headers: { ...cors, 'access-control-allow-methods': 'POST, OPTIONS', 'access-control-allow-headers': 'content-type, x-hive-pass', 'access-control-max-age': '86400' } });
  }
  if (req.method !== 'POST') return reply(405, { ok: false, error: 'POST this' });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return reply(400, { ok: false, error: 'Body must be a JSON object' });
  const action = body.action;
  try {
    /* Anyone: the form. */
    if (action === 'apps') return reply(200, { ok: true, apps: await appList(d) });
    if (action === 'uploads') {
      const files = cleanUploads(body.files);
      const folder = `incoming/${d.uuid()}`;
      const uploads = await Promise.all(files.map(async (f) => {
        const path = `${folder}/${f.index + 1}-${f.safe}`;
        return { path, url: await d.upload(path) };
      }));
      return reply(200, { ok: true, uploads });
    }
    if (action === 'submit') {
      const fields = cleanTicket(body.ticket);
      const files = Array.isArray(body.files) ? body.files : [];
      if (files.length > MAX_FILES || !files.every((p) => typeof p === 'string' && UPLOAD.test(p))) throw new BadRequest('Those attachments weren’t uploaded here');
      // The app must be one on the form's list (it picks the repo the issue goes to).
      const list = await appList(d);
      const picked = list.find((a) => a.id === body.subjectId) || list.find((a) => a.name === fields.app);
      if (!picked) throw new BadRequest('Choose an app from the list');
      fields.app = picked.name;
      const subjectId = /^[A-Za-z0-9_-]{1,100}$/.test(String(picked.id)) && picked.id !== picked.name ? picked.id : '';
      // A retry of a submit whose answer got lost (the form tries twice) finds
      // the ticket the first try made instead of filing it again.
      const recent = await d.call('tickets_list', { f: { since: new Date(Date.now() - 15 * 60000).toISOString() } });
      const same = (Array.isArray(recent) ? recent : []).find((t) => t.email === fields.email && t.title === fields.title && t.details === fields.details && t.app === fields.app);
      if (same) return reply(200, { ok: true, ticketId: same.ticketId, again: true });
      let ticket = await d.call('tickets_create', { t: fields });
      if (files.length || subjectId) ticket = (await d.call('tickets_update', { id: ticket.ticketId, t: { attachments: files, subjectId } })) || ticket;
      // The ticket is saved; nothing below may fail the submit.
      try {
        const links = (await Promise.all(files.map((p) => d.read(p).catch(() => null)))).filter(Boolean);
        const people = await d.people();
        // One alert each: a phone push, or the email when no push went.
        const mail = newTicketEmail(ticket, links);
        const note = { title: `New ${ticket.type} for ${ticket.app}`, message: ticket.title, click: ADMIN_URL, tags: ['ticket'] };
        await Promise.all(people.map((p) => alertOwner(p, note, mail, d)));
      } catch (e) { console.error('[tickets] telling the owner failed:', e.message); }
      // File it now: LearnLeaf task, GitHub issue, and an agent (the build
      // routine) whose session link shows on the board. After the answer
      // when the platform allows it, so the form isn't kept waiting.
      const filing = (async () => {
        const [owner] = await d.people().catch(() => []);
        await d.file({ owner: owner || null });
      })().catch((e) => console.warn('[tickets] filing at once failed (the five-minute run will):', e.message));
      if (context?.waitUntil) context.waitUntil(filing); else await filing;
      return reply(200, { ok: true, ticketId: ticket.ticketId });
    }

    /* The owner: the admin page inside Hive. */
    if (['admin', 'resolve', 'requeue', 'answer', 'label'].includes(action)) {
      const me = await d.owner(req);
      if (!me) return reply(401, { ok: false, error: 'Open the admin page inside Hive, signed in as the household owner' });
      if (action === 'admin') {
        const open = await d.call('tickets_list', { f: { status: 'Open' } });
        const tickets = await Promise.all(open.map(async (t) => ({
          ...t, attachments: (await Promise.all((t.attachments || []).map((a) => d.read(a, 3600).catch(() => null)))).filter(Boolean),
        })));
        let board = null;
        try { board = await d.board(); } catch (e) { console.warn('[tickets] dashboard unread:', e.message); }
        return reply(200, { ok: true, tickets, board, generated: new Date().toISOString() });
      }
      if (action === 'answer') {
        if (!str(body.answer, 10000)) throw new BadRequest('Type an answer first');
        await d.reply(String(body.repo || ''), body.issue, str(body.answer, 10000));
        // The answer re-queues the issue: start the build routine now.
        try {
          const sessionUrl = await d.build(`The owner answered a question on ${body.repo}#${body.issue}.`);
          const issueUrl = `https://github.com/${body.repo}/issues/${body.issue}`;
          const ticket = sessionUrl && (await d.call('tickets_list', { f: { status: 'Open' } }) || []).find((t) => t.issueUrl === issueUrl);
          if (ticket) await d.call('tickets_update', { id: ticket.ticketId, t: { sessionUrl } });
        } catch (e) { console.warn('[tickets] build routine not started:', e.message); }
        return reply(200, { ok: true });
      }
      if (action === 'label') {
        await d.relabel(String(body.repo || ''), body.issue, { add: Array.isArray(body.add) ? body.add : [], remove: Array.isArray(body.remove) ? body.remove : [] });
        return reply(200, { ok: true });
      }
      if (action === 'requeue') {
        const t = await d.call('tickets_update', { id: ticketId(body), t: { pipeline: '' } });
        return t ? reply(200, { ok: true }) : reply(404, { ok: false, error: 'No such ticket' });
      }
      const out = await d.call('tickets_complete', { id: ticketId(body) });
      if (!out) return reply(404, { ok: false, error: 'No such ticket' });
      if (out.changed && body.quiet !== true) await resolveNotice(out.ticket, { ...d, owners: await d.people().catch(() => []) });
      // Hive is the source of truth: closing here closes the issue and task too.
      await d.elsewhere(out.ticket, { owner: me });
      return reply(200, { ok: true, changed: out.changed });
    }

    /* Ticket Booth's automation, with its app key. */
    if (d.app(req) !== 'ticketbooth') return reply(401, { ok: false, error: 'unauthorized' });
    switch (action) {
      case 'create':
        return reply(200, { ok: true, ticket: await d.call('tickets_create', { t: cleanTicket(body.ticket) }) });
      case 'update': {
        const ticket = await d.call('tickets_update', { id: ticketId(body), t: cleanFields(body.fields) });
        return ticket ? reply(200, { ok: true, ticket }) : reply(404, { ok: false, error: 'No such ticket' });
      }
      case 'complete': {
        const out = await d.call('tickets_complete', { id: ticketId(body) });
        if (!out) return reply(404, { ok: false, error: 'No such ticket' });
        if (out.changed && body.notify === true) await resolveNotice(out.ticket, { ...d, owners: await d.people().catch(() => []) });
        const [owner] = await d.people().catch(() => []);
        await d.elsewhere(out.ticket, { owner: owner || null });
        return reply(200, { ok: true, ...out });
      }
      case 'get': {
        const ticket = await d.call('tickets_get', { id: ticketId(body) });
        return ticket ? reply(200, { ok: true, ticket }) : reply(404, { ok: false, error: 'No such ticket' });
      }
      case 'list':
        return reply(200, { ok: true, tickets: await d.call('tickets_list', { f: cleanFilter(body.filter || {}) }) });
      default:
        return reply(400, { ok: false, error: 'Unknown action' });
    }
  } catch (e) {
    if (e instanceof BadRequest || e.bad) return reply(400, { ok: false, error: e.message });
    if (e.unconfigured) return reply(503, { ok: false, error: e.message });
    console.error('[tickets]', action, 'failed:', e.message);
    return reply(502, { ok: false, error: 'Hive couldn’t reach the tickets just now. Try again in a moment.' });
  }
}


export default (req, context) => handle(req, {}, context);
