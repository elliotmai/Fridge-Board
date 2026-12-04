import { callApi } from '@/data/api';

/*
 * One way to link a Google account, used by every tool that needs one
 * (Settings, Calendar, and Tasks and Notes next). They all read the same
 * list (/api/google/accounts), so an account linked in one place is there in
 * all of them. Google still asks for consent once per account, because it
 * must; the account you sign in to Hive with is just offered first.
 */

const same = (a, b) => String(a || '').trim().toLowerCase() === String(b || '').trim().toLowerCase();

/** Open Google's screen for one account (`hint` picks the address). Resolves only if it couldn't start. */
export async function linkGoogle(hint) {
  const r = await callApi('/api/google/accounts/connect', { method: 'POST', body: hint ? { hint } : {} });
  if (r.ok && r.data.url) { window.location.assign(r.data.url); return { ok: true }; }
  return { ok: false, error: r.data?.error || 'Couldn’t open Google. Try again.' };
}

/** The sign-in address to offer linking, or '' when it's already linked (or there isn't one). */
export function loginToOffer(accounts, loginEmail) {
  if (!loginEmail || !/^[^\s@]+@[^\s@]+$/.test(loginEmail)) return '';
  return (accounts || []).some((a) => same(a.email, loginEmail)) ? '' : loginEmail;
}

export const sameEmail = same;
