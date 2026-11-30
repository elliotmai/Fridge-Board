/*
 * Hive's "Email to drafts" page (src/hive/Settings.jsx, page `email`):
 *
 *   GET  /api/inbox                   → { watch, drafts }   watch: { enabled, since, last_run_at, last_error } or null
 *   POST /api/inbox        { enabled } → switch the watcher off, or back on
 *   POST /api/inbox/check             → read my new emails now
 *   POST /api/inbox/drafts/:id { action: 'approve'|'dismiss' } → { ok, message }
 *
 * Signed in with your Hive session (`Authorization: Bearer <Supabase access
 * token>`); everything runs as you (netlify/lib/actions/person.mjs), so you
 * only ever see and approve your own drafts. Switching it on the first time
 * is Google's job: Connect with Gmail on that page (src/hive/googleConnect.js).
 */
import { callAction, contextFor } from '../lib/actions/index.mjs';
import { afterApprove, dismissDraft, gmailShared, isInboxDraft, myWatch, pendingDrafts, setWatch } from '../lib/inbox.mjs';
import { kickInbox } from '../lib/inboxKick.mjs';
import { json } from '../lib/shared.mjs';
import { verifySupabaseToken } from '../lib/supabaseToken.mjs';

export const config = { path: ['/api/inbox', '/api/inbox/check', '/api/inbox/drafts/:id'] };

const ID = /^[0-9a-f-]{36}$/i;

export async function handle(req, params = {}, { verify = verifySupabaseToken, context = contextFor, kick = kickInbox, act = callAction, gmail = gmailShared } = {}) {
  const token = (req.headers.get('authorization') || '').replace(/^Bearer\s+/i, '').trim();
  let person;
  try { person = await verify(token); } catch { return json(401, { error: 'Sign in to Hive first.' }); }
  if (person.screen) return json(403, { error: 'A household screen has no email.' });
  const ctx = context(person);
  const path = new URL(req.url).pathname;
  try {
    if (path.endsWith('/check')) {
      if (req.method !== 'POST') return json(405, { error: 'Not allowed' });
      const w = await myWatch(ctx);
      if (!w?.enabled) return json(409, { error: 'Switch on Email to drafts first.' });
      return json(200, { started: await kick({ only: person.uid }) });
    }
    if (params.id) {
      if (req.method !== 'POST') return json(405, { error: 'Not allowed' });
      if (!ID.test(params.id)) return json(404, { error: 'No such draft.' });
      const body = await req.json().catch(() => ({}));
      if (body.action === 'dismiss') {
        return (await dismissDraft(ctx, params.id)) ? json(200, { ok: true, message: 'Dismissed.' }) : json(404, { error: 'That draft isn’t waiting any more.' });
      }
      if (body.action !== 'approve') return json(400, { error: 'action must be approve or dismiss' });
      if (!(await isInboxDraft(ctx, params.id))) return json(404, { error: 'No such draft.' });
      const out = await act('confirm', { draft_id: params.id }, { person, context: () => ctx, onCommit: afterApprove });
      const message = (out?.content || []).map((c) => c.text).join('\n');
      return out?.isError ? json(409, { error: message }) : json(200, { ok: true, message });
    }
    if (req.method === 'GET') return json(200, { watch: await myWatch(ctx), drafts: await pendingDrafts(ctx) });
    if (req.method === 'POST') {
      const body = await req.json().catch(() => ({}));
      if (typeof body.enabled !== 'boolean') return json(400, { error: 'enabled must be true or false' });
      if (body.enabled && !(await gmail(ctx))) return json(409, { error: 'Google isn’t sharing Gmail with Hive. Connect Gmail first.' });
      await setWatch(ctx, body.enabled);
      return json(200, { watch: await myWatch(ctx) });
    }
    return json(405, { error: 'Not allowed' });
  } catch (e) {
    if (e.unconfigured || e.constructor?.name === 'Unconfigured') return json(503, { error: e.message });
    console.error('[inbox]', e.message);
    return json(502, { error: 'Hive couldn’t do that just now. Try again.' });
  }
}

export default (req, context) => handle(req, context?.params || {});
