/*
 * The Calendar tool (src/hive/Calendar.jsx; netlify/lib/googleCalendar.mjs):
 *
 *   GET    /api/calendar?from=YYYY-MM-DD&to=YYYY-MM-DD[&household=1]
 *          → { events, problems }  events from every linked account with Calendar switched on;
 *            with household=1, also other household members' accounts they share.
 *   GET    /api/calendar/calendars                    → { accounts: [{ id, email, color, calendars }] } where you can add events
 *   POST   /api/calendar/events   { accountId, calendarId, title, allDay, start, end, timeZone, location?, description? } → { id }
 *   PATCH  /api/calendar/events   { accountId, calendarId, eventId, ...same fields, only those that change } → { ok }
 *   DELETE /api/calendar/events   { accountId, calendarId, eventId } → { ok }
 *
 * Signed in with your Hive session. Only your own accounts can be changed (a
 * household-shared account is for looking). Nothing is cached or kept here.
 */
import { contextFor } from '../lib/actions/index.mjs';
import { denFor } from '../lib/finances.mjs';
import { CalendarError, changeEvent, createEvent, deleteEvent, load, writableCalendars } from '../lib/googleCalendar.mjs';
import { householdMembers, householdOf } from '../lib/household.mjs';
import { json } from '../lib/shared.mjs';
import { verifySupabaseToken } from '../lib/supabaseToken.mjs';

export const config = { path: ['/api/calendar', '/api/calendar/calendars', '/api/calendar/events'] };

const membersOf = async (uid) => {
  const hid = await householdOf(uid);
  return hid ? householdMembers(hid) : [];
};

export async function handle(req, { verify = verifySupabaseToken, context = contextFor, members = membersOf, ...deps } = {}) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  let person;
  try { person = await verify(token); } catch { return json(401, { error: 'Sign in to Hive first.' }); }
  if (person.screen) return json(403, { error: 'Sign in as a person to see your calendar.' });
  const url = new URL(req.url);
  const q = url.searchParams;
  const path = url.pathname.replace(/\/$/, '');
  const ctx = context(person);
  try {
    if (path.endsWith('/events')) {
      const body = await req.json().catch(() => ({}));
      const call = { POST: createEvent, PATCH: changeEvent, DELETE: deleteEvent }[req.method];
      if (!call) return json(405, { error: 'Not allowed' });
      return json(200, await call(ctx, body && typeof body === 'object' ? body : {}, { den: denFor(ctx), ...deps }));
    }
    if (req.method !== 'GET') return json(405, { error: 'Not allowed' });
    if (path.endsWith('/calendars')) return json(200, { accounts: await writableCalendars(ctx, { den: denFor(ctx), ...deps }) });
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
