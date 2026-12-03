/*
 * Every day: each linked Google account gets a fresh access token, so none
 * sits idle toward Google's six-month rule. An account Google no longer
 * accepts is marked "reconnect" and its owner gets one phone notification.
 */
import { contextFor } from '../lib/actions/index.mjs';
import { actorDb, personById } from '../lib/actions/person.mjs';
import { denFor, hiveUrl } from '../lib/finances.mjs';
import { keepAlive, livePeople } from '../lib/googleAccounts.mjs';
import { notify } from '../lib/notify.mjs';

export const config = { schedule: '30 9 * * *' };

export default async () => {
  let people;
  try { people = await livePeople(actorDb()); } catch (e) { console.error('[google-keepalive]', e.message); return new Response(null, { status: 502 }); }
  let failed = 0;
  for (const uid of people) {
    try {
      const ctx = contextFor(await personById(uid));
      const r = await keepAlive(ctx, { den: denFor(ctx) });
      if (r.reconnect.length) {
        await notify({ user: uid }, {
          title: 'Reconnect Google',
          message: `${r.reconnect.join(', ')} ${r.reconnect.length === 1 ? 'needs' : 'need'} to be linked again. Tap to open Settings.`,
          click: `${hiveUrl()}/?open=gaccounts`,
          priority: 3,
        }).catch((e) => console.warn('[google-keepalive] couldn’t notify:', e.message));
      }
    } catch (e) { failed += 1; console.error('[google-keepalive] one person failed:', e.message); }
  }
  return new Response(null, { status: failed ? 502 : 202 });
};
