/*
 * Ticket Booth's tickets, kept in Hive's database (tickets schema,
 * supabase/migrations/20261203010000_tickets.sql) instead of a Google Sheet.
 *
 * Only Ticket Booth's Apps Script calls this, with the app key Hive made it
 * for notifications (x-hive-notify-key, MADE_KEYS in notify.mjs), so no new
 * secret has to be carried anywhere. The Apps Script still sends the emails,
 * makes the LearnLeaf task and files the GitHub issue; this only stores.
 *
 *   POST /api/tickets { action, ... } → { ok, ... }
 *     create   { ticket: { app, type, title, details, email, name } } → { ticket }  (id made here)
 *     update   { ticketId, fields: { attachments?, taskId?, issueUrl?, pipeline? } } → { ticket }
 *     complete { ticketId } → { ticket, changed }  changed only the first time
 *     get      { ticketId } → { ticket }
 *     list     { filter: { status?, unpicked?, withTask?, since?, limit? } } → { tickets }
 *     apps     → { apps }  the picker's list when LearnLeaf isn't set up
 */
import { appFor } from './notify.mjs';
import { rpc } from '../lib/notifyCenter.mjs';
import { json } from '../lib/shared.mjs';

export const config = { path: '/api/tickets' };

const ID = /^[0-9]{6}-[0-9]{1,9}$/;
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

const ticketId = (body) => {
  if (!ID.test(String(body.ticketId || ''))) throw new BadRequest('ticketId must look like 261203-36');
  return body.ticketId;
};

export async function handle(req, { app = appFor, call = rpc } = {}) {
  if (req.method !== 'POST') return json(405, { ok: false, error: 'POST this' });
  if (app(req) !== 'ticketbooth') return json(401, { ok: false, error: 'unauthorized' });
  const body = await req.json().catch(() => null);
  if (!body || typeof body !== 'object' || Array.isArray(body)) return json(400, { ok: false, error: 'Body must be a JSON object' });
  try {
    switch (body.action) {
      case 'create':
        return json(200, { ok: true, ticket: await call('tickets_create', { t: cleanTicket(body.ticket) }) });
      case 'update': {
        const ticket = await call('tickets_update', { id: ticketId(body), t: cleanFields(body.fields) });
        return ticket ? json(200, { ok: true, ticket }) : json(404, { ok: false, error: 'No such ticket' });
      }
      case 'complete': {
        const out = await call('tickets_complete', { id: ticketId(body) });
        return out ? json(200, { ok: true, ...out }) : json(404, { ok: false, error: 'No such ticket' });
      }
      case 'get': {
        const ticket = await call('tickets_get', { id: ticketId(body) });
        return ticket ? json(200, { ok: true, ticket }) : json(404, { ok: false, error: 'No such ticket' });
      }
      case 'list':
        return json(200, { ok: true, tickets: await call('tickets_list', { f: cleanFilter(body.filter || {}) }) });
      case 'apps':
        return json(200, { ok: true, apps: await call('tickets_apps', {}) });
      default:
        return json(400, { ok: false, error: 'Unknown action' });
    }
  } catch (e) {
    if (e instanceof BadRequest) return json(400, { ok: false, error: e.message });
    if (e.unconfigured) return json(503, { ok: false, error: e.message });
    console.error('[tickets]', body.action, 'failed:', e.message);
    return json(502, { ok: false, error: 'Hive couldn’t reach the tickets just now' });
  }
}

export default (req) => handle(req);
