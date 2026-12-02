/**
 * iCloud Mail for Finances, over IMAP with an Apple app-specific password.
 *
 * Read-only by construction: the inbox is opened with EXAMINE (readOnly), so
 * nothing is marked read, moved or deleted, and nothing is ever sent. The
 * password only lives sealed in money.accounts and in memory during a scan;
 * the IMAP client's logger is off so it never reaches a log line.
 */
import { ImapFlow } from 'imapflow';
import { simpleParser } from 'mailparser';

export const ICLOUD = { host: 'imap.mail.me.com', port: 993, secure: true };
export const ICLOUD_DOMAINS = /@(icloud|me|mac)\.com$/i;

/** Subjects worth reading: the same signals the Gmail search looks for. */
export const SUBJECT = /subscri|renew|receipt|invoice|your plan|membership|trial|billing|statement|payment|autopay|auto-pay|price (increase|change)|your bill|amount due|premium|order confirm|thanks for your (order|payment)/i;

export const SCAN_DAYS = 400;
export const MAX_HEADERS = 2000;  // newest messages whose headers are checked
const SOURCE_BYTES = 200_000;    // per message read in full

export class ImapAuthError extends Error {}

/** Apple shows app-specific passwords as xxxx-xxxx-xxxx-xxxx; accept it with or without dashes or spaces. */
export function appPassword(v) {
  const s = String(v || '').replace(/[\s-]/g, '').toLowerCase();
  return /^[a-z]{16}$/.test(s) ? s.replace(/(.{4})(?=.)/g, '$1-') : null;
}

export function icloudEmail(v) {
  const s = String(v || '').trim().toLowerCase();
  return s.length <= 254 && /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(s) ? s : null;
}

function client({ email, password }, Client) {
  return new Client({
    ...ICLOUD,
    auth: { user: email, pass: password },
    logger: false,
    emitLogs: false,
    disableAutoIdle: true,
    tls: { rejectUnauthorized: true, minVersion: 'TLSv1.2' },
    connectionTimeout: 20_000,
    greetingTimeout: 15_000,
    socketTimeout: 60_000,
  });
}

/** Connect and log in, mapping Apple's refusal to ImapAuthError. Never includes the password in an error. */
async function open(account, Client) {
  const c = client(account, Client);
  try {
    await c.connect();
  } catch (e) {
    if (e?.authenticationFailed || /auth|login|credentials/i.test(String(e?.responseText || e?.serverResponseCode || ''))) {
      throw new ImapAuthError('Apple didn’t accept that email and app-specific password.');
    }
    throw new Error('iCloud Mail couldn’t be reached just now. Try again in a minute.');
  }
  return c;
}

/** Check the email and app-specific password work, then hang up. */
export async function verifyIcloud(account, { Client = ImapFlow } = {}) {
  const c = await open(account, Client);
  await c.logout().catch(() => {});
}

const addr = (list) => {
  const a = (list || [])[0];
  if (!a) return '';
  return a.name ? `${a.name} <${a.address || ''}>` : String(a.address || '');
};
const day = (d) => {
  const t = d ? new Date(d).getTime() : NaN;
  return Number.isFinite(t) ? new Date(t).toISOString().slice(0, 10) : '1970-01-01';
};

/**
 * The same shape Gmail's reader returns: heads (newest first) for the
 * messages that look like charges, and the full text of the ones `pick` chooses.
 */
export async function readIcloud(account, { pick, textOf, Client = ImapFlow, now = new Date(), maxList = 400 } = {}) {
  const c = await open(account, Client);
  try {
    await c.mailboxOpen('INBOX', { readOnly: true });
    const since = new Date(now.getTime() - SCAN_DAYS * 86400_000);
    const uids = ((await c.search({ since }, { uid: true })) || []).sort((a, b) => a - b).slice(-MAX_HEADERS);
    const heads = [];
    if (uids.length) {
      for await (const m of c.fetch(uids, { uid: true, envelope: true, internalDate: true }, { uid: true })) {
        const subject = String(m.envelope?.subject || '');
        if (!SUBJECT.test(subject)) continue;
        heads.push({
          id: `i${m.uid}`,
          uid: m.uid,
          account: account.email,
          from: addr(m.envelope?.from),
          subject,
          date: day(m.internalDate || m.envelope?.date),
          snippet: '',
        });
      }
    }
    heads.sort((a, b) => b.uid - a.uid);
    heads.splice(maxList);
    const full = [];
    for (const h of pick(heads)) {
      try {
        const m = await c.fetchOne(String(h.uid), { uid: true, source: { maxLength: SOURCE_BYTES } }, { uid: true });
        if (!m?.source) continue;
        const parsed = await simpleParser(m.source, { skipImageLinks: true, skipTextToHtml: true, skipTextLinks: true });
        full.push({ ...h, text: textOf(parsed) });
      } catch { /* one unreadable message never stops the rest */ }
    }
    return { heads: heads.map(({ uid, ...h }) => h), full: full.map(({ uid, ...h }) => h) };
  } finally {
    await c.logout().catch(() => {});
  }
}
