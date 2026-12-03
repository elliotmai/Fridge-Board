import { useEffect, useMemo, useRef, useState } from 'react';
import { BeerStein, Brain, ChatsCircle, Cloud, CloudRain, CloudSun, Lightbulb, Megaphone, Pulse, Robot, Sun, Terminal, Television } from '@phosphor-icons/react';
import { callApi } from '@/data/api';
import { demoMode } from '@/data/sources';
import { useTick } from '@/hooks/useTick';
import { householdMessage, pairAsScreen, useHiveUser } from './account';
import { useBrain } from './brainData';
import { SAMPLE_TICKETS, useDemoBrain } from './tvDemo';
import { makeSolar } from './tvSolar';
import { signals, useLiveBoard } from './widgets';
import { drift, feed, fireFor, isNight, laneFor, lanes, planets, stats, tally, ticker, tvClock } from './tvModel';
import '@/styles/tv.css';

/**
 * Hive TV: the living-room screen at hive.flyingdoublemranch.com/tv, opened
 * full screen by the Hive TV Android app (tv-app/).
 *
 * Laid out on a fixed 1920 × 1080 stage scaled to the screen, so it looks the
 * same on any TV. Left: the brain's solar system, live, with the household's
 * numbers in its corner. Right: a lane per running session with its pulse,
 * and the brain feed. Top: whose move it is (you / claude / done), weather
 * and the clock. Bottom: the notice ticker. When something reports, its
 * planet fires, its lane lights up and the feed gets the line.
 *
 * It signs in as a household screen (a pairing code from an owner's Hive,
 * Settings, Household screen), so it sees what the household sees: never
 * anyone's private work, prompts or personal apps.
 */
export function TV() {
  const { user, ready } = useHiveUser();
  const scale = useStageScale();
  const demo = demoMode(); // /tv?demo: sample data, no sign-in (previews and screenshots)
  if (!ready) return <div className="tv-root" />;
  return (
    <div className="tv-root">
      <div className="tv-stage" style={{ transform: `scale(${scale})` }}>
        {user || demo ? <Dashboard scale={scale} demo={demo} /> : <Pair />}
      </div>
    </div>
  );
}

/** How much to scale the 1920 × 1080 stage to fit the window. */
function useStageScale() {
  const get = () => Math.min(window.innerWidth / 1920, window.innerHeight / 1080);
  const [s, setS] = useState(get);
  useEffect(() => {
    const on = () => setS(get());
    window.addEventListener('resize', on);
    return () => window.removeEventListener('resize', on);
  }, []);
  return s;
}

/* ---------------------------------------------------------------- pair --- */

function Pair() {
  const [code, setCode] = useState('');
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const input = useRef(null);
  useEffect(() => { input.current?.focus(); }, []);
  const submit = async (e) => {
    e.preventDefault();
    setBusy(true); setErr('');
    try { await pairAsScreen(code); } catch (x) { setErr(householdMessage(x)); }
    setBusy(false);
  };
  return (
    <div className="tv-pair">
      <Television size={120} weight="duotone" />
      <h1>Hive TV</h1>
      <p>On your phone, open Hive, then Settings, Household screen, and add a screen. Type its code here with the remote.</p>
      <form onSubmit={submit}>
        <input ref={input} value={code} onChange={(e) => setCode(e.target.value.toUpperCase())} maxLength={9}
          autoCapitalize="characters" autoComplete="off" spellCheck={false} placeholder="ABCD-EF23" aria-label="Screen code" />
        <button type="submit" disabled={busy || code.replace(/[^A-Z0-9]/gi, '').length < 8}>{busy ? 'Connecting…' : 'Connect'}</button>
      </form>
      {err && <p className="tv-err" role="alert">{err}</p>}
    </div>
  );
}

/* ----------------------------------------------------------- dashboard --- */

const LIT_MS = 1600;

function Dashboard({ scale, demo }) {
  const now = useTick(15_000);
  const date = new Date(now);
  const real = useBrain(!demo);
  const sample = useDemoBrain(demo);
  const { data: brain, fresh, live } = demo ? sample : real;
  const { data: board } = useLiveBoard();
  const extras = useExtras(!demo);
  const tickets = demo ? SAMPLE_TICKETS : extras.tickets;
  const drinks = demo ? 2 : extras.drinks;
  const [lit, setLit] = useState({}); // lane id → when it lit
  const solar = useRef(null); // the solar view's fire(planetId)
  const seen = useRef(new Set());

  const nodes = useMemo(() => brain?.nodes || [], [brain]);
  const events = useMemo(() => brain?.events || [], [brain]);
  const me = demo ? null : extras.me;
  const L = useMemo(() => lanes(nodes, events, now, { me }), [nodes, events, now, me]);
  const T = useMemo(() => tally(nodes, events, now, me), [nodes, events, now, me]);
  const F = useMemo(() => feed(nodes, events), [nodes, events]);
  const P = useMemo(() => planets(nodes, events, now), [nodes, events, now]);
  const S = useMemo(() => stats(nodes, events, brain?.knowledge || [], now), [nodes, events, brain, now]);
  const sig = useMemo(() => signals(board, date), [board, Math.floor(now / 60_000)]); // eslint-disable-line react-hooks/exhaustive-deps
  const notices = useMemo(() => ticker({
    weather: board?.weather, tickets, choresLeft: sig.choresLeft, breedDays: sig.breedDays, now: date,
    waiting: L.filter((l) => l.owner === 'you').map((l) => l.step || l.title),
  }), [board, tickets, sig, L]); // eslint-disable-line react-hooks/exhaustive-deps

  // Something reported: fire its planet, light its lane.
  useEffect(() => {
    for (const e of fresh) {
      if (seen.current.has(e.id)) continue;
      seen.current.add(e.id);
      solar.current?.(fireFor(e, nodes, P));
      const lane = laneFor(e, nodes);
      if (lane) setLit((m) => ({ ...m, [lane]: Date.now() }));
    }
  }, [fresh, nodes]); // eslint-disable-line react-hooks/exhaustive-deps
  useEffect(() => {
    if (!Object.keys(lit).length) return undefined;
    const id = setTimeout(() => setLit((m) => Object.fromEntries(Object.entries(m).filter(([, t]) => Date.now() - t < LIT_MS))), LIT_MS);
    return () => clearTimeout(id);
  }, [lit]);

  // Reload once a night, so a TV left on for weeks starts each day fresh.
  useEffect(() => {
    const id = setInterval(() => { const d = new Date(); if (d.getHours() === 4 && d.getMinutes() < 2) window.location.reload(); }, 60_000);
    return () => clearInterval(id);
  }, []);

  const night = isNight(date);
  const { x, y } = drift(date);
  const wx = board?.weather;
  const today = wx?.days?.[0];
  const WxIcon = { sun: Sun, partly: CloudSun, cloud: Cloud, rain: CloudRain }[wx?.code] || Cloud;

  return (
    <div className={`tv-mix${night ? ' night' : ''}`} style={{ '--dx': `${x}px`, '--dy': `${y}px` }}>
      <header className="tv-head">
        <div className="tv-live"><i className={live ? 'on' : ''} />HIVE · LIVE</div>
        <div className="tv-tally">
          <div className="you"><b>{T.you}</b>you</div>
          <div className="claude"><b>{T.claude}</b>claude</div>
          <div className="done"><b>{T.nothing}</b>done</div>
        </div>
        {wx && <div className="tv-wx"><WxIcon size={40} weight="duotone" /><b>{wx.now}°</b>{today ? `low ${today.lo}°` : wx.desc}</div>}
        <div className="tv-clock">{tvClock(date)}</div>
      </header>

      <div className="tv-sky">
        <Solar planets={P} fireRef={solar} scale={scale} still={night} />
        {!brain && <div className="tv-wait">Connecting to the brain…</div>}
        {brain && (
          <div className="tv-chips" aria-label="Today">
            <div className="tv-chip"><Terminal size={34} weight="duotone" /><b>{S.sessions}</b><span>sessions</span></div>
            <div className="tv-chip"><ChatsCircle size={34} weight="duotone" /><b>{demo || extras.prompts == null ? S.prompts : extras.prompts}</b><span>prompts</span></div>
            <div className="tv-chip"><Brain size={34} weight="duotone" /><b>{S.replies}</b><span>replies</span></div>
            <div className="tv-chip"><Robot size={34} weight="duotone" /><b>{S.subagents}</b><span>subagents</span></div>
            <div className="tv-chip"><Lightbulb size={34} weight="duotone" /><b>{S.facts}</b><span>learned</span></div>
            {drinks != null && <div className="tv-chip drinks"><BeerStein size={34} weight="duotone" /><b>{drinks}</b><span>drink{drinks === 1 ? '' : 's'} today</span></div>}
          </div>
        )}
      </div>

      <aside className="tv-side">
        <div className="tv-lanes">
          {L.map((l) => (
            <div key={l.id} className={`tv-lane ${l.owner}${lit[l.id] ? ' hit' : ''}`} style={{ '--c': l.color }}>
              <div className="bar" />
              <div className="txt">
                <h4>{l.title}</h4>
                <p>{[l.planet, l.step, ago(l.at, now)].filter(Boolean).join(' · ')}</p>
              </div>
              <div className="st">
                <b>{l.status}</b>
                <div className="spark">{l.pulse.map((v, i) => <i key={i} style={{ height: `${4 + Math.min(18, v * 5)}px`, opacity: v ? 0.9 : 0.25 }} />)}</div>
              </div>
            </div>
          ))}
          {T.you > L.filter((l) => l.owner === 'you').length && (
            <div className="tv-more">+{T.you - L.filter((l) => l.owner === 'you').length} more need you</div>
          )}
          {brain && !L.length && <div className="tv-empty">No Claude sessions running right now.</div>}
        </div>
        <div className="tv-feed">
          <h3><Pulse size={26} weight="bold" /> Brain feed</h3>
          {F.map((f) => (
            <div key={f.id} className="row"><em>{tvClock(new Date(f.at))}</em><b style={{ color: f.color }}>{f.who}</b> {f.text}</div>
          ))}
        </div>
      </aside>

      <footer className="tv-ticker">
        <div className="lbl"><Megaphone size={34} weight="fill" />NOTICE</div>
        <div className="track">
          <div className="run" style={{ animationDuration: `${Math.max(30, notices.length * 9)}s` }}>
            {[0, 1].map((k) => notices.map((n, i) => <span key={`${k}-${i}`} className={n.tone}>{n.text}</span>))}
          </div>
        </div>
      </footer>
    </div>
  );
}

const ago = (at, now) => {
  const m = Math.round((now - Date.parse(at)) / 60_000);
  if (!(m >= 0)) return '';
  return m < 1 ? 'now' : m < 60 ? `${m}m` : m < 48 * 60 ? `${Math.round(m / 60)}h` : `${Math.round(m / 1440)}d`;
};

/* --------------------------------------------------------------- data --- */

/**
 * What /api/hive/tv adds, every 5 minutes: open tickets (only the owner's
 * household gets them), how many drinks the screen's owner logged today, and
 * the household's prompts today (private in the brain, so counted there).
 */
function useExtras(on) {
  const [t, setT] = useState({ tickets: null, drinks: null, prompts: null, me: null });
  useEffect(() => {
    if (!on) return undefined;
    let alive = true;
    const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || '';
    const num = (v) => (typeof v === 'number' ? v : null);
    const load = () => {
      const midnight = new Date(); midnight.setHours(0, 0, 0, 0);
      return callApi(`/api/hive/tv?tz=${encodeURIComponent(tz)}&since=${encodeURIComponent(midnight.toISOString())}`).then((r) => {
        if (alive && r.ok) setT({ tickets: r.data?.tickets || null, drinks: num(r.data?.drinks), prompts: num(r.data?.prompts), me: r.data?.me || null });
      });
    };
    load();
    const id = setInterval(load, 5 * 60_000);
    return () => { alive = false; clearInterval(id); };
  }, [on]);
  return t;
}

/* -------------------------------------------------------------- solar --- */

const W = 1040, H = 872;
const HOP_MS = 700, FIRE_MS = 1500;

/**
 * The solar system (tvSolar.js draws it): the busiest planets on slow,
 * tilted orbits round a living sun, each with a real surface and its live
 * sessions as moons (haloed by whose move it is), and a comet from a planet
 * to the sun whenever it reports. About 30 frames a second; at night it
 * holds still and redraws once a second.
 */
function Solar({ planets: list, fireRef, scale, still }) {
  const canvas = useRef(null);
  const state = useRef({ list, fires: [] });
  state.current.list = list;

  useEffect(() => {
    fireRef.current = (hops) => { // one event's light, hop after hop (tvModel fireFor)
      const s = state.current;
      const t0 = performance.now();
      if (s.fires.length < 24) hops.forEach((h, i) => s.fires.push({ ...h, t0: t0 + i * HOP_MS }));
    };
    return () => { fireRef.current = null; };
  }, [fireRef]);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return undefined;
    const dpr = Math.min(2, (window.devicePixelRatio || 1) * scale);
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
    const solar = makeSolar(c, W, H, dpr);
    const gap = still ? 1000 : 33;
    let raf = 0, last = -Infinity;
    const frame = (t) => {
      raf = requestAnimationFrame(frame);
      if (t - last < gap) return;
      last = t;
      const s = state.current;
      s.fires = s.fires.filter((f) => t - f.t0 < FIRE_MS);
      solar.draw(t, s.list, s.fires, still);
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [scale, still]);

  return <canvas ref={canvas} className="tv-solar" style={{ width: W, height: H }} aria-label="Hive Brain solar system" role="img" />;
}
