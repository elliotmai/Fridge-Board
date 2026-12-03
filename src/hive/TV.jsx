import { useEffect, useMemo, useRef, useState } from 'react';
import { CalendarBlank, Cloud, CloudRain, CloudSun, Megaphone, Pulse, Sun, Television, Thermometer, Ticket, Tractor } from '@phosphor-icons/react';
import { callApi } from '@/data/api';
import { demoMode } from '@/data/sources';
import { useTick } from '@/hooks/useTick';
import { householdMessage, pairAsScreen, supabase, useHiveUser } from './account';
import { useBrain } from './brainData';
import { SAMPLE_SENSORS, SAMPLE_TICKETS, useDemoBrain } from './tvDemo';
import { stars } from './brainModel';
import { signals, useLiveBoard } from './widgets';
import { drift, feed, isNight, laneFor, lanes, planetFor, planets, sensorList, tally, ticker, tvClock } from './tvModel';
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
  const liveSensors = useSensors(!demo);
  const liveTickets = useTickets(!demo);
  const sensors = demo ? SAMPLE_SENSORS : liveSensors;
  const tickets = demo ? SAMPLE_TICKETS : liveTickets;
  const [lit, setLit] = useState({}); // lane id → when it lit
  const solar = useRef(null); // the solar view's fire(planetId)
  const seen = useRef(new Set());

  const nodes = useMemo(() => brain?.nodes || [], [brain]);
  const events = useMemo(() => brain?.events || [], [brain]);
  const L = useMemo(() => lanes(nodes, events, now), [nodes, events, now]);
  const T = useMemo(() => tally(nodes, events, now), [nodes, events, now]);
  const F = useMemo(() => feed(nodes, events), [nodes, events]);
  const P = useMemo(() => planets(nodes, events, now), [nodes, events, now]);
  const sig = useMemo(() => signals(board, date), [board, Math.floor(now / 60_000)]); // eslint-disable-line react-hooks/exhaustive-deps
  const notices = useMemo(() => ticker({
    weather: board?.weather, sensors, tickets, choresLeft: sig.choresLeft, breedDays: sig.breedDays, now: date,
    waiting: L.filter((l) => l.owner === 'you').map((l) => l.step || l.title),
  }), [board, sensors, tickets, sig, L]); // eslint-disable-line react-hooks/exhaustive-deps

  // Something reported: fire its planet, light its lane.
  useEffect(() => {
    for (const e of fresh) {
      if (seen.current.has(e.id)) continue;
      seen.current.add(e.id);
      const p = planetFor(e, nodes);
      if (p) solar.current?.(p);
      const lane = laneFor(e, nodes);
      if (lane) setLit((m) => ({ ...m, [lane]: Date.now() }));
    }
  }, [fresh, nodes]);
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
  const breeding = sig.breedDays != null && sig.breedDays >= 0 && sig.breedDays <= 60;
  const shown = sensors.filter((s) => s.temp != null).slice(0, breeding ? 1 : 2); // one row of chips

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
        <div className="tv-chips">
          {board && <div className="tv-chip"><Tractor size={30} weight="duotone" /><b>{board.chores.length - sig.choresLeft}/{board.chores.length}</b> chores</div>}
          {tickets?.open > 0 && <div className="tv-chip"><Ticket size={30} weight="duotone" /><b>{tickets.open}</b> open tickets</div>}
          {shown.map((s) => <div className="tv-chip" key={s.id}><Thermometer size={30} weight="duotone" /><b>{s.temp}°</b> {s.name}</div>)}
          {breeding && (
            <div className="tv-chip"><CalendarBlank size={30} weight="duotone" />Breeding in <b>{sig.breedDays}</b> days</div>
          )}
        </div>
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

/** House Sensors' enabled sensors with their latest reading, every 5 minutes. */
function useSensors(on) {
  const [list, setList] = useState([]);
  useEffect(() => {
    if (!on) return undefined;
    let alive = true;
    const load = async () => {
      try {
        const sb = await supabase();
        const p = sb.schema('pool');
        const [s, r] = await Promise.all([
          p.from('sensors').select('id,data'),
          p.from('readings').select('data').eq('tier', 'raw').order('ts', { ascending: false }).limit(1),
        ]);
        if (alive && !s.error) setList(sensorList(s.data || [], r.data?.[0] || null));
      } catch { /* House Sensors not set up for this household: no chips */ }
    };
    load();
    const id = setInterval(load, 5 * 60_000);
    return () => { alive = false; clearInterval(id); };
  }, [on]);
  return list;
}

/** Open tickets (only the owner's household gets them), every 5 minutes. */
function useTickets(on) {
  const [t, setT] = useState(null);
  useEffect(() => {
    if (!on) return undefined;
    let alive = true;
    const load = () => callApi('/api/hive/tv').then((r) => { if (alive && r.ok) setT(r.data?.tickets || null); });
    load();
    const id = setInterval(load, 5 * 60_000);
    return () => { alive = false; clearInterval(id); };
  }, [on]);
  return t;
}

/* -------------------------------------------------------------- solar --- */

const W = 1040, H = 872;

/**
 * The solar system: the busiest planets on slow orbits round the household's
 * sun, their live sessions as moons (colored by whose move it is), and a
 * streak of light from a planet to the sun whenever it reports. Drawn at
 * about 30 frames a second; at night it holds still.
 */
function Solar({ planets: list, fireRef, scale, still }) {
  const canvas = useRef(null);
  const state = useRef({ list, fires: [] });
  state.current.list = list;

  useEffect(() => {
    fireRef.current = (id) => {
      const s = state.current;
      if (s.fires.length < 12) s.fires.push({ id, t0: performance.now() });
    };
    return () => { fireRef.current = null; };
  }, [fireRef]);

  useEffect(() => {
    const c = canvas.current;
    if (!c) return undefined;
    const dpr = Math.min(2, (window.devicePixelRatio || 1) * scale);
    c.width = Math.round(W * dpr); c.height = Math.round(H * dpr);
    const x = c.getContext('2d');
    x.setTransform(dpr, 0, 0, dpr, 0, 0);
    const sky = stars(W, H, 220, 11);
    const cx = W / 2, cy = H / 2 - 30;
    let raf = 0, last = 0;

    const frame = (t) => {
      raf = requestAnimationFrame(frame);
      if (t - last < 33) return; // about 30 fps: easy on a TV stick
      last = t;
      const time = still ? 0 : t;
      x.clearRect(0, 0, W, H);
      for (const s of sky) {
        x.globalAlpha = s.o * (still ? 0.6 : 0.7 + 0.3 * Math.sin(t / 1200 + s.x));
        x.fillStyle = s.tint === 'warm' ? '#ffd9b0' : s.tint === 'blue' ? '#c9dcff' : '#ffffff';
        x.fillRect(s.x, s.y, s.r * 1.6, s.r * 1.6);
      }
      x.globalAlpha = 1;
      const g = x.createRadialGradient(cx, cy, 0, cx, cy, 96);
      g.addColorStop(0, '#fff6e6'); g.addColorStop(0.35, '#ffb38a'); g.addColorStop(1, 'rgba(255,120,120,0)');
      x.fillStyle = g; x.beginPath(); x.arc(cx, cy, 96, 0, 7); x.fill();

      const ps = state.current.list;
      const n = ps.length || 1;
      const maxR = Math.min(W / 2 - 90, (H / 2 - 140) * 1.35); // clear of the chips below
      x.font = '600 26px "Atkinson Hyperlegible Next", sans-serif';
      x.textAlign = 'center';
      const pos = new Map();
      ps.forEach((p, i) => {
        const r = 140 + (maxR - 140) * (n === 1 ? 0.5 : i / (n - 1));
        const rx = r, ry = r / 1.35;
        x.strokeStyle = 'rgba(180,180,255,.12)'; x.lineWidth = 2;
        x.beginPath(); x.ellipse(cx, cy, rx, ry, 0, 0, 7); x.stroke();
        const speed = 0.00011 / Math.sqrt(r / 140);
        const a = time * speed + i * 2.4;
        const px = cx + Math.cos(a) * rx, py = cy + Math.sin(a) * ry;
        pos.set(p.id, [px, py]);
        const size = 22 + Math.min(10, p.active * 3);
        x.fillStyle = p.color; x.beginPath(); x.arc(px, py, size, 0, 7); x.fill();
        p.moons.forEach((m, j) => {
          const b = time * 0.0008 * (1 + j * 0.35) + j * 1.9;
          x.fillStyle = m.color; x.beginPath(); x.arc(px + Math.cos(b) * (size + 22), py + Math.sin(b) * (size + 22), 8, 0, 7); x.fill();
        });
        x.lineWidth = 6; x.strokeStyle = '#06060f'; x.strokeText(p.name, px, py + size + 38);
        x.fillStyle = '#edeaff'; x.fillText(p.name, px, py + size + 38);
      });

      const s = state.current;
      s.fires = s.fires.filter((f) => t - f.t0 < 1500 && pos.has(f.id));
      for (const f of s.fires) {
        const k = (t - f.t0) / 1500, [px, py] = pos.get(f.id);
        const head = Math.min(1, k * 1.3), tail = Math.max(0, head - 0.3);
        x.strokeStyle = `rgba(255,255,255,${0.9 * (1 - k)})`; x.lineWidth = 5;
        x.beginPath(); x.moveTo(px + (cx - px) * tail, py + (cy - py) * tail); x.lineTo(px + (cx - px) * head, py + (cy - py) * head); x.stroke();
        x.fillStyle = `rgba(255,255,255,${0.5 * (1 - k)})`; x.beginPath(); x.arc(px, py, 34 + 24 * k, 0, 7); x.fill();
      }
    };
    raf = requestAnimationFrame(frame);
    return () => cancelAnimationFrame(raf);
  }, [scale, still]);

  return <canvas ref={canvas} className="tv-solar" style={{ width: W, height: H }} aria-label="Hive Brain solar system" role="img" />;
}

