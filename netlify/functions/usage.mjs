/*
 * Usage tracking (netlify/lib/usage.mjs has what's kept and how it's cleaned).
 *
 *   POST   /api/usage           { app, session, device, in_hive, events } → { kept }
 *          From Hive's own page, and from apps in Hive's frames (Hive hands
 *          their batches on, naming the app itself). Signed in to Hive only.
 *   GET    /api/usage/me        → { on }      is it on for me?
 *   POST   /api/usage/me        { on }        turn it on or off (off forgets too)
 *   DELETE /api/usage/me        → { deleted } forget what was kept about me
 *   GET    /api/usage/insights?app=&days=&person= → what Insights shows
 *          A household's owner sees everyone in it (or one person); anyone
 *          else sees only themselves.
 *
 * Apps on Hive's sign-in may also POST directly from their own address with
 * their Hive token (CORS below), for when they're opened outside Hive.
 */
import { householdMembers, householdOf, adminRead } from '../lib/household.mjs';
import { hiveSession } from '../lib/hiveUser.mjs';
import { isScreen } from '../lib/screens.mjs';
import { isAppOrigin, json } from '../lib/shared.mjs';
import { UsageError, cleanBatch, forget, insights, isOn, record, setOn } from '../lib/usage.mjs';

export const config = { path: ['/api/usage', '/api/usage/me', '/api/usage/insights'] };

const MAX_BODY = 64 * 1024;

function cors(req) {
  const o = req.headers.get('origin');
  return o && isAppOrigin(o) ? {
    'access-control-allow-origin': o,
    'access-control-allow-methods': 'POST, OPTIONS',
    'access-control-allow-headers': 'authorization, content-type',
    'access-control-max-age': '86400',
    vary: 'origin',
  } : {};
}

// Who's in which household barely changes; a warm function remembers for a while.
const homes = new Map();
async function homeOf(uid, lookup = householdOf) {
  const hit = homes.get(uid);
  if (hit && Date.now() - hit.at < 10 * 60 * 1000) return hit.hid;
  const hid = await lookup(uid);
  homes.set(uid, { hid, at: Date.now() });
  return hid;
}

async function roleIn(hid, uid, read = adminRead) {
  const rows = await read(`household_members?select=role&household_id=eq.${encodeURIComponent(hid)}&user_id=eq.${encodeURIComponent(uid)}&limit=1`, 'core');
  return rows[0]?.role || null;
}

export async function handle(req, deps = {}) {
  const { session = hiveSession, home = homeOf, store = record, role = roleIn, members = householdMembers,
    on = isOn, set = setOn, wipe = forget, report = insights } = deps;
  const url = new URL(req.url);
  const extra = cors(req);
  if (req.method === 'OPTIONS') return new Response(null, { status: 204, headers: extra });

  const { user } = await session(req);
  if (!user) return json(401, { error: 'Sign in to Hive' }, extra);
  const screen = isScreen(user);

  if (url.pathname === '/api/usage') {
    if (req.method !== 'POST') return json(405, { error: 'POST only' }, extra);
    const text = await req.text();
    if (text.length > MAX_BODY) return json(413, { error: 'Batch too big' }, extra);
    let body;
    try { body = JSON.parse(text); } catch { return json(400, { error: 'Send JSON' }, extra); }
    try {
      const hid = screen ? user.screen : await home(user.uid);
      const who = { user_id: screen ? null : user.uid, household_id: hid || null };
      const rows = cleanBatch(body, who).map((r) => (screen ? { ...r, device: 'screen' } : r));
      return json(200, { kept: await store(rows) }, extra);
    } catch (e) {
      if (e instanceof UsageError) return json(e.status, { error: e.message }, extra);
      console.warn('[usage] record failed:', e.message);
      return json(502, { error: 'Couldn’t save that just now' }, extra);
    }
  }

  if (screen) return json(403, { error: 'A household screen has no usage settings of its own' });

  try {
    if (url.pathname === '/api/usage/me') {
      if (req.method === 'GET') return json(200, { on: await on(user.uid) });
      if (req.method === 'POST') {
        const body = await req.json().catch(() => ({}));
        if (typeof body.on !== 'boolean') return json(400, { error: 'Send { on: true } or { on: false }' });
        return json(200, { on: await set(user.uid, body.on) });
      }
      if (req.method === 'DELETE') return json(200, { deleted: await wipe(user.uid) });
      return json(405, { error: 'GET, POST or DELETE' });
    }

    if (url.pathname === '/api/usage/insights' && req.method === 'GET') {
      const hid = await home(user.uid);
      if (!hid) return json(200, { owner: false, people: [], data: null, reason: 'Join a household in Hive to see insights' });
      const owner = (await role(hid, user.uid)) === 'owner';
      const people = owner ? await members(hid) : [];
      const asked = url.searchParams.get('person');
      const uid = owner ? (people.some((p) => p.id === asked) ? asked : null) : user.uid;
      const app = /^[a-z0-9-]{1,32}$/.test(url.searchParams.get('app') || '') ? url.searchParams.get('app') : null;
      const data = await report({ hid, uid, app, days: url.searchParams.get('days') || 30 });
      return json(200, { owner, people: people.map(({ id, name }) => ({ id, name, me: id === user.uid })), data });
    }
    return json(404, { error: 'Not found' });
  } catch (e) {
    console.warn('[usage] failed:', e.message);
    return json(e.unconfigured ? 503 : 502, { error: e.unconfigured ? e.message : 'Hive couldn’t reach its database just now' });
  }
}

export default (req) => handle(req);
