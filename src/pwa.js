import { registerSW } from 'virtual:pwa-register';

/**
 * Register the service worker with automatic updates.
 *
 * With `registerType: 'autoUpdate'` (see vite.config.js), a new deploy's worker
 * installs, skips waiting, and claims clients; we reload once so the user lands
 * on the newest code — which is also when any new "What's New" entry fires.
 *
 * A browser only looks for a new worker when the page is loaded, and the
 * fridge tablet never loads it again: it stays open on the board for days, so
 * it kept running the old code long after a deploy (the egg count still opened
 * GalaxyFarm's page a day after the popup shipped). So it also asks every 30
 * minutes, and whenever the screen comes back into view. A found update
 * reloads the page, so the half-hourly check waits until nobody has touched
 * the screen for a few minutes: never in the middle of a recipe or a count.
 * The TV (/tv) checks every 5 minutes instead.
 */
const CHECK_EVERY_MS = 30 * 60 * 1000;
// The TV is a display nobody types into: it looks every 5 minutes, so a deploy
// shows on the wall within minutes instead of half an hour.
const TV = typeof location !== 'undefined' && location.pathname.startsWith('/tv');
const QUIET_MS = 5 * 60 * 1000;
let touched = Date.now();
['pointerdown', 'keydown'].forEach((e) => document.addEventListener(e, () => { touched = Date.now(); }, { capture: true, passive: true }));

registerSW({
  immediate: true,
  onNeedRefresh() {
    // Belt-and-suspenders: if a build ever falls back to prompt mode, still
    // apply the update automatically rather than nagging the user.
    window.location.reload();
  },
  onRegisteredSW(_url, registration) {
    if (!registration) return;
    const check = () => {
      if (navigator.onLine === false) return;
      registration.update().catch(() => { /* offline or the server hiccupped: next time */ });
    };
    setInterval(() => { if (TV || Date.now() - touched >= QUIET_MS) check(); }, TV ? QUIET_MS : CHECK_EVERY_MS);
    document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') check(); });
  },
});
