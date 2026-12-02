/*
 * Hive Brain reporting: the one door every reporter uses (Claude Code hooks,
 * Muster, chats through the brain connector).
 *
 * A reporter sends its brain key (made in Hive, brain.create_key) as a bearer
 * token. Only the key's SHA-256 travels on to the database, where
 * brain.report decides everything else: whose it is, whether it is revoked,
 * what may be stored, and what gets stripped. This file only checks the
 * request's shape and maps the database's answer to HTTP.
 *
 * See supabase/migrations/20261128000000_brain.sql.
 */
import { createHash } from 'node:crypto';
import { notify, topicSecret } from './notify.mjs';

export const MAX_BODY_BYTES = 64 * 1024;
export const KEY = /^hb_[0-9a-f]{48}$/;

/** The key from `Authorization: Bearer hb_…`, or null. */
export function brainKey(req) {
  const m = /^Bearer\s+(\S+)$/i.exec(req.headers.get('authorization') || '');
  return m && KEY.test(m[1]) ? m[1] : null;
}

export const hashKey = (k) => createHash('sha256').update(k).digest('hex');

/**
 * Handle one report. `call(path, init)` posts to Supabase as the service role
 * and returns the fetch Response. Returns { status, body }.
 */
export async function handleReport(req, call) {
  if (req.method !== 'POST') return { status: 405, body: { error: 'POST a report' } };
  const key = brainKey(req);
  if (!key) return { status: 401, body: { error: 'Send your brain key as Authorization: Bearer hb_…' } };

  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return { status: 413, body: { error: 'A report is at most 64 KB' } };
  let p;
  try { p = JSON.parse(text); } catch { return { status: 400, body: { error: 'Body is not JSON' } }; }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { status: 400, body: { error: 'Body must be a JSON object' } };

  return brainRpc(call, 'report', { key_hash: hashKey(key), p });
}

/** Read the body of a keyed POST: { key, p } or { error: { status, body } }. */
async function keyed(req) {
  if (req.method !== 'POST') return { error: { status: 405, body: { error: 'POST here' } } };
  const key = brainKey(req);
  if (!key) return { error: { status: 401, body: { error: 'Send your brain key as Authorization: Bearer hb_…' } } };
  const text = await req.text();
  if (Buffer.byteLength(text) > MAX_BODY_BYTES) return { error: { status: 413, body: { error: 'At most 64 KB' } } };
  let p = {};
  if (text.trim()) {
    try { p = JSON.parse(text); } catch { return { error: { status: 400, body: { error: 'Body is not JSON' } } }; }
  }
  if (!p || typeof p !== 'object' || Array.isArray(p)) return { error: { status: 400, body: { error: 'Body must be a JSON object' } } };
  return { key, p };
}

/**
 * POST /api/brain/message { to?, body, reply_to?, from? }: send a housemate a
 * message (brain.key_send, supabase/migrations/20261128040000_brain_messages.sql).
 */
export async function handleMessage(req, call) {
  const { key, p, error } = await keyed(req);
  if (error) return error;
  const str = (v, n) => (typeof v === 'string' && v.trim() ? v.trim().slice(0, n) : undefined);
  if (!str(p.body, 4000)) return { status: 400, body: { error: 'A message needs a body' } };
  const r = await brainRpc(call, 'key_send', { key_hash: hashKey(key), p: { to: str(p.to, 100), body: str(p.body, 4000), reply_to: str(p.reply_to, 36), from: str(p.from, 300) } });
  if (r.status === 200) await notifyMessage(call, r.body?.id);
  return r;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Tell a housemate's phone a message is waiting (Hive notifications,
 * netlify/lib/notify.mjs). Only who it's from: the message itself stays in
 * the brain, off ntfy's public server. Only while it is unread, and with
 * `from`, only for a message that person sent. Never fails the send; does
 * nothing until notifications are set up.
 */
export async function notifyMessage(call, id, { send = notify, from } = {}) {
  if (!topicSecret() || !UUID.test(String(id || ''))) return false;
  try {
    const read = async (path, schema) => (await (await call(path, { headers: { 'accept-profile': schema } })).json().catch(() => null)) || [];
    const [m] = await read(`/rest/v1/messages?select=to_user,from_user&id=eq.${id}&read_at=is.null`, 'brain');
    if (!m?.to_user || (from && m.from_user !== from)) return false;
    const [p] = await read(`/rest/v1/profiles?select=display_name&id=eq.${encodeURIComponent(m.from_user)}`, 'core');
    const name = p?.display_name?.trim() || 'A housemate';
    await send({ user: m.to_user }, {
      title: `Message from ${name}`,
      message: 'There’s a new message for you in Hive Brain. Open Brain in Hive, or ask your Claude to check your inbox.',
      tags: ['speech_balloon'],
      app: 'brain',
    });
    return true;
  } catch (e) {
    console.warn('[brain] message notification failed:', e.message);
    return false;
  }
}

/** POST /api/brain/inbox { all?, limit? }: messages for the key's person, marked read. */
export async function handleInbox(req, call) {
  const { key, p, error } = await keyed(req);
  if (error) return error;
  const limit = Number.isInteger(p.limit) ? p.limit : 20;
  return brainRpc(call, 'key_inbox', { key_hash: hashKey(key), all_too: p.all === true, max_rows: limit });
}

/**
 * Call one of the brain's functions for a key, given only the key's SHA-256:
 * report, the connector's key_search, key_read and key_activity
 * (supabase/migrations/20261128030000_brain_connector.sql), or the messages'
 * key_send, key_inbox and key_mates. Returns
 * { status, body } with the database's answer mapped to HTTP.
 */
export async function brainRpc(call, fn, args) {
  let res;
  try {
    res = await call(`/rest/v1/rpc/${fn}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'content-profile': 'brain', 'accept-profile': 'brain' },
      body: JSON.stringify(args),
    });
  } catch (e) {
    console.error(`[brain] ${fn} failed:`, e.message);
    return { status: 502, body: { error: 'The brain could not be reached' } };
  }
  const out = await res.json().catch(() => null);
  if (res.ok) return { status: 200, body: out };
  // PostgREST passes the SQLSTATE through as `code`.
  if (out?.code === '42501') return { status: 401, body: { error: 'Unknown or revoked brain key' } };
  if (out?.code === '22023') return { status: 400, body: { error: out.message } };
  console.error(`[brain] ${fn} answered`, res.status, out?.message);
  return { status: 502, body: { error: 'The brain refused the request' } };
}

/** The service-role caller every brain function uses: `call(path, init)` → Response. */
export function brainCaller(a) {
  return (path, init) => fetch(`${a.url}${path}`, {
    ...init, headers: { ...a.headers, ...init.headers }, signal: AbortSignal.timeout(8000),
  });
}
