/*
 * Mondays: a fresh Finances scan for everyone whose last one is over a week
 * old (money.due_people). Each runs in its own background function.
 */
import { contextFor } from '../lib/actions/index.mjs';
import { actorDb, personById } from '../lib/actions/person.mjs';
import { duePeople, kickScan, startScan } from '../lib/finances.mjs';

export const config = { schedule: '20 14 * * 1' };

export default async () => {
  let due;
  try { due = await duePeople(actorDb()); } catch (e) { console.error('[finances-weekly]', e.message); return new Response(null, { status: 502 }); }
  let missed = 0;
  for (const uid of due) {
    try {
      const ctx = contextFor(await personById(uid));
      const scan = await startScan(ctx);
      if (scan && !(await kickScan(uid, scan))) missed += 1;
    } catch (e) { missed += 1; console.error('[finances-weekly] one person failed:', e.message); }
  }
  if (missed) console.error(`[finances-weekly] ${missed} of ${due.length} scans did not start`);
  return new Response(null, { status: missed ? 502 : 202 });
};
