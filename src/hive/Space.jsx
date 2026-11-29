/**
 * The bodies of the Brain's solar systems, drawn in SVG: suns that glow,
 * planets lit from their own sun (the dark side always faces away from it),
 * banded giants with rings, grey moons, and satellites for subagents.
 * Pure drawing; Brain.jsx places them and handles every touch.
 */
import { lookOf } from './brainModel';

/* Planet surfaces: [lit, mid, deep] and, for giants, the colours of their bands. */
const SURFACE = {
  terra: { c: ['#bfe6ff', '#3f86c9', '#173f73'], land: '#5f9a5a' },
  ocean: { c: ['#c9fbf3', '#2fa9a0', '#0d4d55'] },
  gas: { c: ['#fbe8c6', '#d3a46c', '#7c5330'], bands: ['#e9c792', '#b98552', '#f2dcb4', '#a8703f'] },
  ice: { c: ['#effdff', '#8fd6e6', '#2f7891'], bands: ['#bdeaf3', '#d9f6fb'] },
  desert: { c: ['#ffd9b0', '#d2763f', '#6b2c14'] },
  rock: { c: ['#efe9e2', '#a39788', '#4c443d'] },
  violet: { c: ['#efe0ff', '#a07ad8', '#4a2b7c'], bands: ['#c4a6ef', '#8e66c9', '#d9c6f7'] },
};

const RINGED = new Set(['gas', 'ice', 'violet']);

/** Gradients every body shares: sun glows, surfaces and the moon's grey. */
export function SpaceDefs({ suns }) {
  return (
    <defs>
      {suns.map((s, i) => (
        <g key={i}>
          <radialGradient id={`sun-core-${i}`} cx="45%" cy="42%" r="60%">
            <stop offset="0" stopColor={s.core} />
            <stop offset=".55" stopColor={s.mid} />
            <stop offset="1" stopColor={s.edge} />
          </radialGradient>
          <radialGradient id={`sun-glow-${i}`}>
            <stop offset="0" stopColor={`rgb(${s.glow})`} stopOpacity=".55" />
            <stop offset=".35" stopColor={`rgb(${s.glow})`} stopOpacity=".18" />
            <stop offset="1" stopColor={`rgb(${s.glow})`} stopOpacity="0" />
          </radialGradient>
          <radialGradient id={`nebula-${i}`}>
            <stop offset="0" stopColor={`rgb(${s.glow})`} stopOpacity=".10" />
            <stop offset="1" stopColor={`rgb(${s.glow})`} stopOpacity="0" />
          </radialGradient>
        </g>
      ))}
      {Object.entries(SURFACE).map(([k, v]) => (
        <radialGradient key={k} id={`surf-${k}`} cx="50%" cy="50%" r="55%">
          <stop offset="0" stopColor={v.c[0]} />
          <stop offset=".6" stopColor={v.c[1]} />
          <stop offset="1" stopColor={v.c[2]} />
        </radialGradient>
      ))}
      <radialGradient id="surf-moon" cx="45%" cy="40%" r="60%">
        <stop offset="0" stopColor="#f1efec" />
        <stop offset=".6" stopColor="#a9a5a0" />
        <stop offset="1" stopColor="#5d5955" />
      </radialGradient>
      <radialGradient id="atmo" r="50%">
        <stop offset=".68" stopColor="#a8dcff" stopOpacity=".5" />
        <stop offset=".8" stopColor="#a8dcff" stopOpacity=".16" />
        <stop offset="1" stopColor="#a8dcff" stopOpacity="0" />
      </radialGradient>
    </defs>
  );
}

/** A stars layer: tiny points, a few warm or blue. */
export function Stars({ list }) {
  return (
    <g className="stars" aria-hidden="true">
      {list.map((s, i) => <circle key={i} cx={s.x} cy={s.y} r={s.r} className={`star star-${s.tint}`} opacity={s.o} />)}
    </g>
  );
}

/** A sun, with its corona and a faint nebula around the whole system. */
export function Sun({ x, y, r, i, reach }) {
  return (
    <g aria-hidden="true">
      <circle cx={x} cy={y} r={reach} fill={`url(#nebula-${i})`} />
      <circle cx={x} cy={y} r={r * 3.4} fill={`url(#sun-glow-${i})`} />
      <circle cx={x} cy={y} r={r} fill={`url(#sun-core-${i})`} />
    </g>
  );
}

/**
 * The terminator for a body at (x, y) lit from (sx, sy): a gradient across
 * it, clear on the lit side and night on the far side. One per planet; its
 * moons share it, since they see the same sun.
 */
export function Shade({ id, x, y, sx, sy }) {
  const d = Math.hypot(sx - x, sy - y) || 1;
  const ux = (sx - x) / d; const uy = (sy - y) / d;
  return (
    <linearGradient id={id} x1={0.5 + 0.5 * ux} y1={0.5 + 0.5 * uy} x2={0.5 - 0.5 * ux} y2={0.5 - 0.5 * uy}>
      <stop offset="0" stopColor="#fff" stopOpacity=".18" />
      <stop offset=".4" stopColor="#000814" stopOpacity="0" />
      <stop offset=".56" stopColor="#000814" stopOpacity=".6" />
      <stop offset="1" stopColor="#000814" stopOpacity=".92" />
    </linearGradient>
  );
}

/** A planet: surface, bands if it is a giant, a ring if it is a busy one, atmosphere when active. */
export function Planet({ id, x, y, r, keyName, shade, moons, active }) {
  const look = lookOf(keyName);
  const s = SURFACE[look];
  const ringed = RINGED.has(look) && moons >= 6;
  const tilt = -16 + ((keyName.length * 7) % 20);
  const clip = `clip-${id}`;
  const ring = (half) => (
    <g transform={`translate(${x} ${y}) rotate(${tilt})`} className="ring" aria-hidden="true">
      <path d={half === 'back'
        ? `M ${-r * 2.1} 0 A ${r * 2.1} ${r * 0.62} 0 0 1 ${r * 2.1} 0`
        : `M ${-r * 2.1} 0 A ${r * 2.1} ${r * 0.62} 0 0 0 ${r * 2.1} 0`}
        strokeWidth={r * 0.42} />
      <path d={half === 'back'
        ? `M ${-r * 1.62} 0 A ${r * 1.62} ${r * 0.47} 0 0 1 ${r * 1.62} 0`
        : `M ${-r * 1.62} 0 A ${r * 1.62} ${r * 0.47} 0 0 0 ${r * 1.62} 0`}
        strokeWidth={r * 0.2} className="ring-inner" />
    </g>
  );
  return (
    <g className={`body look-${look}`}>
      {ringed && ring('back')}
      {active && <circle cx={x} cy={y} r={r * 1.35} fill="url(#atmo)" />}
      <circle cx={x} cy={y} r={r} fill={`url(#surf-${look})`} />
      {(s.bands || s.land) && (
        <>
          <clipPath id={clip}><circle cx={x} cy={y} r={r} /></clipPath>
          <g clipPath={`url(#${clip})`} transform={`rotate(${tilt * 0.6} ${x} ${y})`} aria-hidden="true">
            {s.bands
              ? s.bands.flatMap((c, j) => [
                <rect key={`a${j}`} x={x - r} y={y - r + (j * 2 + 0.6) * (r / s.bands.length)} width={r * 2} height={r * 0.22} fill={c} opacity=".55" />,
                <rect key={`b${j}`} x={x - r} y={y - r + (j * 2 + 1.5) * (r / s.bands.length)} width={r * 2} height={r * 0.12} fill={c} opacity=".35" />,
              ])
              : (
                <>
                  <ellipse cx={x - r * 0.3} cy={y - r * 0.2} rx={r * 0.45} ry={r * 0.3} fill={s.land} opacity=".8" />
                  <ellipse cx={x + r * 0.35} cy={y + r * 0.35} rx={r * 0.3} ry={r * 0.22} fill={s.land} opacity=".7" />
                  <ellipse cx={x} cy={y - r * 0.92} rx={r * 0.55} ry={r * 0.16} fill="#f4fbff" opacity=".85" />
                </>
              )}
          </g>
        </>
      )}
      <circle cx={x} cy={y} r={r} fill={`url(#${shade})`} />
      {ringed && ring('front')}
    </g>
  );
}

/** A moon: a small grey world, with a rim in its session's colour while it runs. */
export function Moon({ x, y, r, shade, status, picked }) {
  return (
    <g className={`moonbody st-${status}${picked ? ' is-picked' : ''}`}>
      {(status === 'working' || status === 'waiting' || status === 'failed') && <circle cx={x} cy={y} r={r + Math.max(0.8, r * 0.45)} className="moon-rim" />}
      <circle cx={x} cy={y} r={r} fill="url(#surf-moon)" />
      <circle cx={x} cy={y} r={r} fill={`url(#${shade})`} />
      {picked && <circle cx={x} cy={y} r={r + 2} className="moon-pick" />}
    </g>
  );
}

/** A subagent: a satellite, its panels square to its orbit. */
export function Satellite({ x, y, r, a = 0, status, picked }) {
  const k = r / 1.8;
  return (
    <g transform={`translate(${x} ${y}) rotate(${(a * 180) / Math.PI + 90}) scale(${k})`} className={`satellite st-${status}${picked ? ' is-picked' : ''}`} aria-hidden="true">
      {picked && <circle r="4.4" className="moon-pick" />}
      <rect x="-3.6" y="-.55" width="2.4" height="1.1" className="panel" />
      <rect x="1.2" y="-.55" width="2.4" height="1.1" className="panel" />
      <rect x="-1.2" y="-.12" width="2.4" height=".24" className="strut" />
      <rect x="-.8" y="-.8" width="1.6" height="1.6" rx=".3" className="hull" />
    </g>
  );
}
