/*
 * Email from Hive, through Resend (resend.com), from the verified
 * flyingdoublemranch.com domain.
 *
 * Environment (Netlify → Project configuration → Environment variables):
 *   RESEND_API_KEY  a Resend key that may send. Secret.
 *   EMAIL_FROM      who it's from, e.g. `Ticket Booth <tickets@flyingdoublemranch.com>`
 *                   (optional; that is the default).
 */
import { env } from './shared.mjs';

export const DEFAULT_FROM = 'Ticket Booth <tickets@flyingdoublemranch.com>';

/**
 * Send one plain-text email. Returns Resend's id. Throws with `unconfigured`
 * when there is no key, or a readable reason when Resend refuses.
 */
export async function sendEmail({ to, subject, text, replyTo, from }, { f = fetch, key = env('RESEND_API_KEY') } = {}) {
  if (!key) throw Object.assign(new Error('Email is not set up on Hive (RESEND_API_KEY)'), { unconfigured: true });
  if (!to || !subject || !text) throw new Error('An email needs to, subject and text');
  const body = { from: from || env('EMAIL_FROM', DEFAULT_FROM), to: [].concat(to), subject: String(subject).slice(0, 300), text: String(text) };
  if (replyTo) body.reply_to = replyTo;
  const res = await f('https://api.resend.com/emails', {
    method: 'POST',
    headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(10000),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(`Resend answered ${res.status}: ${out.message || out.name || 'no reason given'}`);
  return out.id;
}
