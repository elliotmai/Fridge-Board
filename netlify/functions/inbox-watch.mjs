/*
 * Every half hour: start the inbox watcher (netlify/lib/inbox.mjs). Reading
 * emails with Claude takes longer than a scheduled function may run, so this
 * only asks the background function to do it, and returns.
 */
import { kickInbox } from '../lib/inboxKick.mjs';

export const config = { schedule: '*/30 * * * *' };

export default async () => {
  const ok = await kickInbox({});
  if (!ok) console.error('[inbox-watch] the background run did not start');
  return new Response(null, { status: ok ? 202 : 502 });
};
