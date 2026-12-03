/*
 * GET /api/hive/tv — what Hive TV (src/hive/TV.jsx) can't read for itself.
 *
 * The TV reads the brain, the board and House Sensors as whoever is signed in
 * there (usually a household screen). Tickets are kept for the site's owner
 * and only the service role reads them, so this hands the TV a short summary:
 *
 *   { tickets: { open, items: [{ id, title, app, type, agent }] } | null }
 *
 * Only for a screen or person in the owner's household (boardGate, then the
 * household check): anyone can start a household, and ticket titles are the
 * owner's business. Anyone else gets `tickets: null`.
 *
 * Environment: SUPABASE_URL + SUPABASE_SERVICE_ROLE_KEY.
 */
import { boardGate, householdOf } from '../lib/household.mjs';
import { rpc } from '../lib/notifyCenter.mjs';
import { json } from '../lib/shared.mjs';
import { owners } from './tickets.mjs';

export const config = { path: '/api/hive/tv' };

/** The few things a TV shows about open tickets, newest first. */
export function ticketSummary(rows, max = 5) {
  const open = (Array.isArray(rows) ? rows : []).filter((t) => t && t.status !== 'Complete');
  open.sort((a, b) => String(b.createdAt || b.ticketId || '').localeCompare(String(a.createdAt || a.ticketId || '')));
  return {
    open: open.length,
    items: open.slice(0, max).map((t) => ({
      id: String(t.ticketId || ''), title: String(t.title || '').slice(0, 120), app: String(t.app || '').slice(0, 60),
      type: t.type === 'feature' ? 'feature' : 'bug', agent: Boolean(t.sessionUrl),
    })),
  };
}

const DEFAULTS = { gate: boardGate, people: owners, homeOf: householdOf, call: rpc };

export async function handle(req, deps = {}) {
  const d = { ...DEFAULTS, ...deps };
  if (req.method !== 'GET') return json(405, { error: 'GET only' });
  const gate = await d.gate(req);
  if (!gate.ok) return gate.response;
  let tickets = null;
  try {
    const [owner] = await d.people();
    const ownersHome = owner ? await d.homeOf(owner.id) : null;
    if (ownersHome && gate.household === ownersHome) tickets = ticketSummary(await d.call('tickets_list', { f: { status: 'Open' } }));
  } catch (e) { console.warn('[tv] tickets:', e.message); }
  return json(200, { tickets }, { 'cache-control': 'no-store' });
}

export default (req) => handle(req);
