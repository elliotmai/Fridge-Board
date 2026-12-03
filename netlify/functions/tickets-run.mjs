/*
 * Every five minutes: Ticket Booth's follow-up work (netlify/lib/ticketsRun.mjs).
 * New tickets get their LearnLeaf task and GitHub issue each run; closing
 * finished tickets and emailing build questions run on the half hour; the
 * digests once a day. Never throws: a step that fails is tried next time.
 */
import { closeFinished, digests, fileNew, mailQuestions } from '../lib/ticketsRun.mjs';
import { target } from './notify.mjs';
import { owners } from './tickets.mjs';
import { admin } from '../lib/household.mjs';

export const config = { schedule: '*/5 * * * *' };

export default async () => {
  if (!admin()) return new Response(null, { status: 204 });
  const now = new Date();
  const out = {};
  let owner = null;
  try { owner = (await owners())[0] || null; } catch (e) { console.warn('[tickets-run] no owner:', e.message); }
  const deps = { owner, now, who: (email) => target({ email }, { app: 'ticketbooth' }) };
  const step = async (name, fn) => { try { out[name] = await fn(deps); } catch (e) { out[name] = `failed: ${e.message}`; } };
  await step('filed', fileNew);
  if (now.getUTCMinutes() % 30 < 5) {
    await step('closed', closeFinished);
    await step('questions', mailQuestions);
  }
  await step('digests', digests);
  if (Object.values(out).some((v) => v && (typeof v === 'string' || v > 0 || v.length))) console.log('[tickets-run]', JSON.stringify(out));
  return new Response(null, { status: 204 });
};
