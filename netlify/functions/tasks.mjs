/*
 * The Tasks tool (src/hive/Tasks.jsx; netlify/lib/hiveTasks.mjs):
 *
 *   GET    /api/tasks[?household=1][&sync=1]   → { tasks, accounts, problems }
 *            sync=1 first trades changes with every linked account that has Tasks on
 *   POST   /api/tasks   { title, notes?, due?, accountId?, shared? } → { id }
 *   PATCH  /api/tasks   { id, ...fields that change, done? } → { ok }
 *   DELETE /api/tasks   { id } → { ok }
 *
 * Signed in with your Hive session. Only your own tasks can be changed;
 * another person's shared ones are for looking.
 */
import { contextFor } from '../lib/actions/index.mjs';
import { denFor } from '../lib/finances.mjs';
import { TaskError, changeTask, createTask, deleteTask, load, syncAll } from '../lib/hiveTasks.mjs';
import { householdMembers, householdOf } from '../lib/household.mjs';
import { json } from '../lib/shared.mjs';
import { verifySupabaseToken } from '../lib/supabaseToken.mjs';

export const config = { path: ['/api/tasks'] };

const membersOf = async (uid) => {
  const hid = await householdOf(uid);
  return hid ? householdMembers(hid) : [];
};

export async function handle(req, { verify = verifySupabaseToken, context = contextFor, members = membersOf, ...deps } = {}) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  let person;
  try { person = await verify(token); } catch { return json(401, { error: 'Sign in to Hive first.' }); }
  if (person.screen) return json(403, { error: 'Sign in as a person to see your tasks.' });
  const q = new URL(req.url).searchParams;
  const ctx = context(person);
  const call = { den: denFor(ctx), ...deps };
  try {
    if (req.method === 'GET') {
      const problems = q.get('sync') === '1' ? await syncAll(ctx, call) : [];
      const out = await load(ctx, { household: q.get('household') === '1' }, { members, contextOf: context });
      return json(200, { ...out, problems });
    }
    const fn = { POST: createTask, PATCH: changeTask, DELETE: deleteTask }[req.method];
    if (!fn) return json(405, { error: 'Not allowed' });
    const body = await req.json().catch(() => ({}));
    return json(200, await fn(ctx, body && typeof body === 'object' ? body : {}, call));
  } catch (e) {
    if (e instanceof TaskError) return json(e.status, { error: e.message });
    if (e.constructor?.name === 'Unconfigured') return json(503, { error: e.message });
    console.error('[tasks]', e.message);
    return json(502, { error: 'Hive couldn’t reach your tasks just now. Try again.' });
  }
}

export default (req) => handle(req);
