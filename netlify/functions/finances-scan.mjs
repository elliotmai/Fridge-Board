/*
 * A Finances scan (netlify/lib/finances.mjs runScan), as a Netlify background
 * function: the caller gets a 202 at once and the scan has up to 15 minutes.
 * Started by /api/finances/scan, a newly connected account, or the weekly
 * schedule, with the key from scanKey(). Never throws: Netlify retries a
 * background function that does.
 */
import Anthropic from '@anthropic-ai/sdk';
import { contextFor } from '../lib/actions/index.mjs';
import { personById } from '../lib/actions/person.mjs';
import { runScan, scanKeyOk } from '../lib/finances.mjs';
import { notify } from '../lib/notify.mjs';

// A literal: Netlify reads config without running the module.
export const config = { path: '/api/finances/scan-background', background: true };

const ID = /^[0-9a-f-]{36}$/;

export default async (req) => {
  if (req.method !== 'POST' || !scanKeyOk(req.headers.get('x-finances-key'))) return;
  try {
    const body = await req.json().catch(() => ({}));
    if (!ID.test(String(body.uid)) || !ID.test(String(body.scan))) return;
    const person = await personById(body.uid);
    const out = await runScan(contextFor(person), body.scan, { claude: new Anthropic(), send: notify });
    console.log('[finances] scan', out.ok ? 'done' : 'failed', out.found ? JSON.stringify(out.found) : ''); // counts only
  } catch (e) {
    console.error('[finances] scan failed:', e.message);
  }
};
