/*
 * Every five minutes: Ticket Booth's follow-up work (netlify/lib/ticketsRun.mjs).
 * New tickets get their LearnLeaf task and GitHub issue, build questions
 * reach the owner and their answers go back to the agent, each run; closing
 * finished tickets and merging green batch PRs (no review step) run on the
 * half hour.
 * Never throws: a step that fails is tried next time.
 */
import { answers, closeFinished, fileNew, mailQuestions, merges } from '../lib/ticketsRun.mjs';
import { target } from './notify.mjs';
import { owners } from './tickets.mjs';
import { admin } from '../lib/household.mjs';

export const config = { schedule: '*/5 * * * *' };

export default async () => {
  if (!admin()) return new Response(null, { status: 204 });
  const now = new Date();
  const out = {};
  let list = [];
  try { list = await owners(); } catch (e) { console.warn('[tickets-run] no owner:', e.message); }
  const deps = { owner: list[0] || null, owners: list, now, who: (email) => target({ email }, { app: 'ticketbooth' }) };
  const step = async (name, fn) => { try { out[name] = await fn(deps); } catch (e) { out[name] = `failed: ${e.message}`; } };
  await step('filed', fileNew);
  await step('questions', mailQuestions);
  await step('answers', answers);
  if (now.getUTCMinutes() % 30 < 5) {
    await step('merged', merges);
    await step('closed', closeFinished);
  }
  if (Object.values(out).some((v) => v && (typeof v === 'string' || v > 0 || v.length))) console.log('[tickets-run]', JSON.stringify(out));
  return new Response(null, { status: 204 });
};
