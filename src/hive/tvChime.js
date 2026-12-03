/*
 * Hive TV's chime for something new in Needs you: two soft bell notes made
 * with Web Audio, so there's no sound file to load. The TV app lets pages
 * play sound without a tap (tv-app MainActivity), and a browser that
 * doesn't stays quiet.
 */
let ctx = null;

export function chime(volume = 0.22) {
  try {
    ctx = ctx || new (window.AudioContext || window.webkitAudioContext)();
    if (ctx.state === 'suspended') ctx.resume();
    const t0 = ctx.currentTime + 0.02;
    [[659.25, 0], [987.77, 0.18]].forEach(([freq, delay]) => { // E5, then B5
      const t = t0 + delay;
      const gain = ctx.createGain();
      gain.gain.setValueAtTime(0.0001, t);
      gain.gain.exponentialRampToValueAtTime(volume, t + 0.015);
      gain.gain.exponentialRampToValueAtTime(0.0001, t + 1.4);
      gain.connect(ctx.destination);
      for (const [mult, level] of [[1, 1], [2.01, 0.18]]) { // a touch of overtone for a bell
        const osc = ctx.createOscillator();
        const g = ctx.createGain();
        osc.type = 'sine';
        osc.frequency.value = freq * mult;
        g.gain.value = level;
        osc.connect(g).connect(gain);
        osc.start(t);
        osc.stop(t + 1.5);
      }
    });
  } catch { /* no audio here */ }
}
