/*
 * The Calendar tool (src/hive/Calendar.jsx; netlify/lib/googleCalendar.mjs):
 *
 *   GET /api/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD[&household=1]
 *       → { events, problems }  events from every linked account with Calendar switched on;
 *         with household=1, also other household members' accounts they share.
 *
 * Signed in with your Hive session. Reads only; nothing is cached or kept here.
 */
import { contextFor } from '../lib/actions/index.mjs';
import { denFor } from '../lib/finances.mjs';
import { CalendarError, load } from '../lib/googleCalendar.mjs';
import { householdMembers, householdOf } from '../lib/household.mjs';
import { json } from '../lib/shared.mjs';
import { verifySupabaseToken } from '../lib/supabaseToken.mjs';

export const config = { path: '/api/calendar' };

const membersOf = async (uid) => {
  const hid = await householdOf(uid);
  return hid ? householdMembers(hid) : [];
};

export async function handle(req, { verify = verifySupabaseToken, context = contextFor, members = membersOf, ...deps } = {}) {
  if (req.method !== 'GET') return json(405, { error: 'Not allowed' });
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  let person;
  try { person = await verify(token); } catch { return json(401, { error: 'Sign in to Hive first.' }); }
  if (person.screen) return json(403, { error: 'Sign in as a person to see your calendar.' });
  const q = new URL(req.url).searchParams;
  const ctx = context(person);
  try {
    const out = await load(ctx, { from: q.get('from'), to: q.get('to'), household: q.get('household') === '1' }, { den: denFor(ctx), members, contextOf: context, ...deps });
    return json(200, out);
  } catch (e) {
    if (e instanceof CalendarError) return json(e.status, { error: e.message });
    if (e.constructor?.name === 'Unconfigured') return json(503, { error: e.message });
    console.error('[calendar]', e.message);
    return json(502, { error: 'Hive couldn’t read the calendar just now. Try again.' });
  }
}

export default (req) => handle(req);
