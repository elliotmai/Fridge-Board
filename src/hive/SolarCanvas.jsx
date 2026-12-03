import { useEffect, useRef } from 'react';
import { makeSolar } from './tvSolar';

const HOP_MS = 700, FIRE_MS = 1500;

/**
 * The brain's solar system as Hive TV and the Brain app both draw it
 * (tvSolar.js): every project on slow, tilted orbits round a living sun,
 * quiet ones dimmed, live sessions as moons haloed by whose move it is, and a
 * comet whenever something reports. `fireRef.current(hops)` fires one event's
 * light (tvModel fireFor). `onPick({ kind, id })` gets a tapped planet or moon.
 * `maxDpr` caps the pixel density (the TV keeps it low: a 4K TV stick has
 * four times the pixels to fill and no more power). `fps` frames a second (30 unless set; the TV draws 20); `still` holds it and redraws once a second.
 */
export function SolarCanvas({ planets: list, fireRef, width, height, scale = 1, maxDpr = 2, fps = 30, still = false, onPick, className = 'tv-solar', label = 'Hive Brain solar system' }) {
  const canvas = useRef(null);
  const solar = useRef(null);
  const state = useRef({ list, fires: [] });
  state.current.list = list;

  useEffect(() => {
    if (!fireRef) return undefined;
    fireRef.current = (hops) => {
      const s = state.current;
      const t0 = performance.now();
      if (s.fires.length < 12) hops.forEach((h, i) => s.fires.push({ ...h, t0: t0 + i * HOP_MS }));
    };
    return () => { fireRef.current = null; };
  }, [fireRef]);

  useEffect(() => {
    const c = canvas.current;
    if (!c || !width || !height) return undefined;
    const dpr = Math.min(maxDpr, (window.devicePixelRatio || 1) * scale);
    c.width = Math.round(width * dpr); c.height = Math.round(height * dpr);
    solar.current = makeSolar(c, width, height, dpr);
    const gap = still ? 1000 : 1000 / fps - 1;
    let raf = 0, last = -Infinity;
    const frame = (t) => {
      raf = requestAnimationFrame(frame);
      if (t - last < gap) return;
      last = t;
      const s = state.current;
      s.fires = s.fires.filter((f) => t - f.t0 < FIRE_MS);
      solar.current.draw(t, s.list, s.fires, still);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [width, height, scale, maxDpr, fps, still]);

  const tap = onPick ? (e) => {
    const r = canvas.current.getBoundingClientRect();
    const k = width / r.width;
    const hit = solar.current?.hit((e.clientX - r.left) * k, (e.clientY - r.top) * k);
    onPick(hit);
  } : undefined;

  return <canvas ref={canvas} className={className} style={{ width, height }} onClick={tap} aria-label={label} role="img" />;
}
