import { CATALOG } from './catalog.js';

/*
 * What Insights covers, worked out from the app catalog so a new app is picked
 * up by adding it there and nothing else. Used by Hive and by the usage server.
 */

/** Apps that can report: every catalog app that isn't just another app's tile. Hive itself comes first. */
export const TRACKED = [
  { id: 'hive', name: 'Hive', native: true, personal: false },
  ...Object.entries(CATALOG)
    .filter(([, a]) => !a.trackAs)
    .map(([id, a]) => ({ id, name: a.name, native: !!a.native, personal: !!a.personal, noTrack: a.noTrack || null, hasUrl: !!a.url })),
];

/** Ids whose content is personal: only data-track names are kept (never labels). */
export const PERSONAL_APPS = new Set(Object.entries(CATALOG).filter(([, a]) => a.personal).map(([id]) => id));

/** Apps built into Hive. Hive reports them as screens of itself ("app/notes"); Insights files them under their own name. */
export const NATIVE_APPS = new Set(Object.entries(CATALOG).filter(([, a]) => a.native).map(([id]) => id));

/** The built-in app a Hive screen belongs to ("app/notes" gives "notes"), else null. */
export function nativeOfScreen(screen) {
  const m = /^app\/([a-z0-9-]+)$/.exec(String(screen || ''));
  return m && NATIVE_APPS.has(m[1]) ? m[1] : null;
}

/** The name Insights shows for an app id, including ones not in the catalog. */
export const appLabel = (id) => (id === 'hive' ? 'Hive' : CATALOG[id]?.name || id);

/**
 * One row per app Hive knows about, plus any app that sent data but isn't in the
 * catalog. `seen` is the `apps` list from the Insights report ({ app, events, people }).
 * state: reporting | quiet (should report, sent nothing) | left-out (on purpose) | unknown (not in the catalog)
 */
export function coverage(seen = [], tracked = TRACKED) {
  const by = new Map(seen.map((s) => [s.app, s]));
  const rows = tracked.map((a) => {
    const s = by.get(a.id);
    const state = s ? 'reporting' : a.noTrack ? 'left-out' : 'quiet';
    return { ...a, state, events: s?.events || 0, people: s?.people || 0 };
  });
  const known = new Set(tracked.map((a) => a.id));
  for (const s of seen) if (!known.has(s.app)) rows.push({ id: s.app, name: s.app, state: 'unknown', events: s.events, people: s.people });
  const order = { unknown: 0, quiet: 1, reporting: 2, 'left-out': 3 };
  return rows.sort((x, y) => order[x.state] - order[y.state] || y.events - x.events);
}
