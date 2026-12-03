/*
 * Linked Google accounts: any number of a person's Google accounts, for
 * Calendar and Tasks (src/hive/GoogleAccounts.jsx). Each account has a switch
 * for whether the household sees it, and its own switches for Calendar and
 * Tasks.
 *
 *   1. Connect: Google's consent screen for one account, with Calendar
 *      (read and write) and Tasks, offline. Google sends the code to the same
 *      redirect address Finances uses (/api/finances/google/callback), so
 *      Google's console needs nothing new; the OAuth state carries purpose
 *      'g', and the callback hands the code on to the page.
 *   2. Finish: the page posts the code with the person's own session. The code
 *      is traded through Our Den, which holds the client secret, and the
 *      refresh token is kept sealed in google.accounts. The browser never sees
 *      a token, in either direction.
 *   3. Keep-alive (netlify/functions/google-keepalive.mjs): every day each
 *      account gets a fresh access token. That keeps a link from going quiet
 *      toward Google's six-month rule, and when Google stops accepting one the
 *      account is marked "reconnect" and its owner is told.
 *
 * Tokens are never logged. Outside calls take `f` (fetch) for the tests.
 */
import { GOOGLE_CLIENT_ID } from '../../src/config/google.js';
import {
  FinanceError, accessToken, emailFromIdToken, makeState, redirectUri, revoke, seal, tokenCall, unseal,
} from './finances.mjs';
import { env } from './shared.mjs';

export const PURPOSE = 'g';
export const CALENDAR_EVENTS = 'https://www.googleapis.com/auth/calendar.events';
export const CALENDAR_LIST = 'https://www.googleapis.com/auth/calendar.readonly';
export const TASKS = 'https://www.googleapis.com/auth/tasks';
/** What every linked account is asked for. Calendar read and write, and Tasks. */
export const SCOPES = [CALENDAR_EVENTS, CALENDAR_LIST, TASKS];
export const COLORS = ['sky', 'leaf', 'plum', 'coral', 'teal', 'rose', 'slate', 'clay'];

const AUTH = 'https://accounts.google.com/o/oauth2/v2/auth';
const clientId = () => env('GOOGLE_CLIENT_ID', GOOGLE_CLIENT_ID);

export class GoogleAccountError extends FinanceError {}

/** Google's consent screen for one more account. `hint` pre-picks an address. */
export function authUrl(uid, { hint, secret } = {}) {
  const q = new URLSearchParams({
    client_id: clientId(),
    redirect_uri: redirectUri(),
    response_type: 'code',
    scope: ['openid', 'email', ...SCOPES].join(' '),
    access_type: 'offline',
    include_granted_scopes: 'false',
    prompt: 'consent select_account',
    state: makeState(uid, { secret, purpose: PURPOSE }),
  });
  if (hint && /^[^\s@]+@[^\s@]+$/.test(hint)) q.set('login_hint', hint);
  return `${AUTH}?${q}`;
}

/** Trade Google's code for { email, refreshToken, scopes }; refuses a grant missing Calendar or Tasks. */
export async function exchange(code, { f = fetch, den } = {}) {
  if (typeof code !== 'string' || code.length < 10 || code.length > 2048) throw new GoogleAccountError(400, 'Google didn’t send a code. Try again.');
  const { ok, data } = await tokenCall({ code, redirect_uri: redirectUri(), grant_type: 'authorization_code' }, { f, den });
  if (!ok) throw new GoogleAccountError(502, 'Google wouldn’t finish connecting that account. Try again.');
  const granted = new Set(String(data.scope || '').split(/\s+/));
  const missing = SCOPES.filter((s) => !granted.has(s));
  if (missing.length) throw new GoogleAccountError(400, 'Tick every box on Google’s screen (Calendar and Tasks), then connect again.');
  if (!data.refresh_token) throw new GoogleAccountError(400, 'Google didn’t hand over a lasting key. Remove Hive from that Google account’s third-party access, then connect again.');
  const email = emailFromIdToken(data.id_token);
  if (!email) throw new GoogleAccountError(400, 'Google didn’t say which account that was. Try again.');
  return { email, refreshToken: data.refresh_token, scopes: [...granted].filter((s) => SCOPES.includes(s)) };
}

/** This person's linked accounts, without their tokens. */
export async function myAccounts(ctx) {
  return ctx.as((tx) => tx`select id, email, status, last_error, share_household, calendar_on, tasks_on, color, last_ok_at, created_at from google.accounts order by created_at`);
}

/** Keep a newly linked account (or relink one): its colour is the next unused one. Returns the account. */
export async function saveAccount(ctx, { email, refreshToken, scopes }) {
  const cipher = seal(refreshToken);
  return ctx.as(async (tx) => {
    const used = (await tx`select color from google.accounts`).map((r) => r.color);
    const color = COLORS.find((c) => !used.includes(c)) || COLORS[used.length % COLORS.length];
    const [row] = await tx`insert into google.accounts (email, token_cipher, scopes, color, last_ok_at)
      values (${email}, ${cipher}, ${scopes}, ${color}, now())
      on conflict (user_id, email) do update
        set token_cipher = excluded.token_cipher, scopes = excluded.scopes, status = 'ok', last_error = null, last_ok_at = now()
      returning id, email, color`;
    return row;
  });
}

/** Change an account's switches. Only the fields given change. Returns the account, or null when it isn't theirs. */
export async function updateAccount(ctx, id, patch) {
  const bool = (v) => (typeof v === 'boolean' ? v : null);
  const share = bool(patch?.share_household), cal = bool(patch?.calendar_on), tasks = bool(patch?.tasks_on);
  const color = patch?.color === undefined ? null : patch.color;
  if (color !== null && !COLORS.includes(color)) throw new GoogleAccountError(400, 'Unknown colour.');
  if (share === null && cal === null && tasks === null && color === null) throw new GoogleAccountError(400, 'Nothing to change.');
  const [row] = await ctx.as((tx) => tx`update google.accounts set
      share_household = coalesce(${share}, share_household),
      calendar_on = coalesce(${cal}, calendar_on),
      tasks_on = coalesce(${tasks}, tasks_on),
      color = coalesce(${color}, color)
    where id = ${id}
    returning id, email, share_household, calendar_on, tasks_on, color`);
  return row || null;
}

/** Forget an account and tell Google to drop its token. True when it was there. */
export async function removeAccount(ctx, id, { f = fetch } = {}) {
  const [row] = await ctx.as((tx) => tx`delete from google.accounts where id = ${id} returning token_cipher`);
  if (!row) return false;
  try { await revoke(unseal(row.token_cipher), { f }); } catch { /* already unreadable: nothing to revoke */ }
  return true;
}

/**
 * A fresh access token for one of this person's accounts, for the readers of
 * Calendar and Tasks. Marks the account "reconnect" when Google refuses it.
 */
export async function tokenFor(ctx, id, { f = fetch, den } = {}) {
  const [row] = await ctx.as((tx) => tx`select id, email, status, token_cipher from google.accounts where id = ${id}`);
  if (!row) throw new GoogleAccountError(404, 'No such account.');
  if (row.status !== 'ok') throw new GoogleAccountError(409, 'Google stopped accepting this account. Connect it again.');
  try {
    const token = await accessToken(unseal(row.token_cipher), { f, den });
    await ctx.as((tx) => tx`update google.accounts set last_ok_at = now(), last_error = null where id = ${id}`);
    return token;
  } catch (e) {
    if (e.revoked || e.status === 409) {
      await ctx.as((tx) => tx`update google.accounts set status = 'reconnect', last_error = ${'Google stopped accepting this account.'} where id = ${id}`);
    }
    throw e;
  }
}

/**
 * The daily keep-alive for one person: every working account gets an access
 * token. Returns { ok, reconnect: [emails newly needing a reconnect], errors }.
 * Google being unreachable is not a reason to give up an account, so only a
 * clear "no longer accepted" changes its status.
 */
export async function keepAlive(ctx, { f = fetch, den } = {}) {
  const rows = await ctx.as((tx) => tx`select id, email from google.accounts where status = 'ok' order by created_at`);
  const out = { ok: 0, reconnect: [], errors: 0 };
  for (const r of rows) {
    try {
      await tokenFor(ctx, r.id, { f, den });
      out.ok += 1;
    } catch (e) {
      if (e.revoked || e.status === 409) out.reconnect.push(r.email);
      else {
        out.errors += 1;
        console.warn('[google-keepalive] one account not refreshed:', e.message);
        await ctx.as((tx) => tx`update google.accounts set last_error = ${String(e.message).slice(0, 200)} where id = ${r.id}`).catch(() => {});
      }
    }
  }
  return out;
}

/** People with at least one working account, asked as Hive's server login (google.live_accounts). */
export async function livePeople(sql) {
  const rows = await sql`select user_id from google.live_accounts()`;
  return [...new Set(rows.map((r) => r.user_id))];
}
