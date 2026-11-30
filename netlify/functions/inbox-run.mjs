/*
 * The inbox watcher's run (netlify/lib/inbox.mjs), as a Netlify background
 * function: the caller gets a 202 at once and the run has up to 15 minutes.
 * Started by netlify/functions/inbox-watch.mjs (every half hour, everyone)
 * or by /api/inbox/run (one person's "Check now"), with the key from
 * netlify/lib/inboxKick.mjs. Never throws: Netlify retries a background
 * function that does, and a retry would read the same emails again.
 */
import { runAll } from '../lib/inbox.mjs';
import { keyOk } from '../lib/inboxKick.mjs';

// A literal: Netlify reads config without running the module, so an imported
// constant here leaves the function at its default address (and Check now 404s).
export const config = { path: '/api/inbox/run-background', background: true };

export default async (req) => {
  if (req.method !== 'POST' || !keyOk(req.headers.get('x-inbox-key'), process.env.HIVE_SIGNING_KEY)) return;
  try {
    const body = await req.json().catch(() => ({}));
    const only = typeof body.only === 'string' && /^[0-9a-f-]{36}$/.test(body.only) ? body.only : null;
    const tally = await runAll({ only });
    console.log('[inbox] run done', JSON.stringify(tally)); // counts only
  } catch (e) {
    console.error('[inbox] run failed:', e.message);
  }
};
