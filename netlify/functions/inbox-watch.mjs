/*
 * Every half hour: start the inbox watcher (netlify/lib/inbox.mjs). Reading
 * emails with Claude takes longer than a scheduled function may run, so this
 * only asks the background function to do it, and returns.
 */
import { watchers } from '../lib/inbox.mjs';
import { kickInbox } from '../lib/inboxKick.mjs';

export const config = { schedule: '*/30 * * * *' };

export default async () => {
  // One background run each, so one busy inbox can't use up everyone's time.
  let list;
  try { list = await watchers(); } catch (e) { console.error('[inbox-watch]', e.message); return new Response(null, { status: 502 }); }
  const started = await Promise.all(list.map((w) => kickInbox({ only: w.user_id })));
  const missed = started.filter((x) => !x).length;
  if (missed) console.error(`[inbox-watch] ${missed} of ${list.length} runs did not start`);
  return new Response(null, { status: missed ? 502 : 202 });
};
