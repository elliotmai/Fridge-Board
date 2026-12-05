/*
 * Flags any app in Hive's catalog whose live page doesn't load hive-track.js,
 * so a new app can't quietly go missing from Insights.
 *
 *   node scripts/check-tracking.mjs
 *
 * Exit 1 when a page loads and has no tracking script. A page that can't be
 * reached is only a warning (the weekly workflow runs it; see
 * .github/workflows/tracking-check.yml). An app left out on purpose carries
 * `noTrack: 'reason'` in src/config/catalog.js.
 */
import { CATALOG } from '../src/config/catalog.js';

const rows = Object.entries(CATALOG).filter(([, a]) => a.url && !a.native && !a.noTrack && !a.trackAs);
const results = await Promise.all(rows.map(async ([id, a]) => {
  try {
    const res = await fetch(new URL(a.url).origin + '/', { redirect: 'follow', signal: AbortSignal.timeout(20000), headers: { 'user-agent': 'hive-tracking-check' } });
    if (!res.ok) return { id, name: a.name, state: 'unreachable', why: `HTTP ${res.status}` };
    const html = await res.text();
    return { id, name: a.name, state: /hive-track\.js/.test(html) ? 'ok' : 'missing' };
  } catch (e) {
    return { id, name: a.name, state: 'unreachable', why: e.message };
  }
}));

for (const r of results) console.log(`${r.state === 'ok' ? 'ok         ' : r.state === 'missing' ? 'MISSING    ' : 'unreachable'}  ${r.name} (${r.id})${r.why ? `: ${r.why}` : ''}`);
const missing = results.filter((r) => r.state === 'missing');
if (missing.length) {
  console.error(`\n${missing.length} app(s) don't load hive-track.js: ${missing.map((r) => r.name).join(', ')}.\nAdd the snippet from public/hive-track.js's header (the app template has it), or set noTrack in src/config/catalog.js with a reason.`);
  process.exit(1);
}
