import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import '@/styles/brain.css';
import { useBrain, useMessages, searchBrain, disputeFact, clearWaiting } from './brainData';
import { firings, needsYou, readableTitles, linkFor, constellations, telemetry, transmissions, replayAt, usage, knowledgeBy, label, ago, compact, zoomAt, centerOn, eventsFor, onlyActive, messageList, galaxy, placeSystems, homes, firingEnds, sk, stars, starsAt, SUNS, MOONS_OPEN, MOONS_SHUT } from './brainModel';
import { SpaceDefs, Stars, Sun, Shade, Planet, Moon, Satellite } from './Space';
import { ArrowsOut, CaretLeft, Minus, Pause, Play, Plus } from '@phosphor-icons/react';

/**
 * Hive Brain: every Claude session, agent and fact your household's work
 * reports, in four views. Reads as the signed-in person, so each person sees
 * their own work and their household's, never anyone's private work.
 */
const VIEWS = [
  { id: 'solar', name: 'Solar system' },
  { id: 'needs', name: 'Needs you' },
  { id: 'usage', name: 'Usage' },
  { id: 'brain', name: 'Brain' },
];

export function Brain({ onHome, signedIn, me, myName }) {
  const [view, setView] = useState(() => { try { return localStorage.getItem('hive.brain.view') || 'solar'; } catch { return 'solar'; } });
  const brain = useBrain(signedIn);
  const { error, loading, reload, fresh, live } = brain;
  // Titles a person can read, even for work reported before the reporter learned to name it.
  const data = useMemo(() => (brain.data ? { ...brain.data, nodes: readableTitles(brain.data.nodes, brain.data.events) } : null), [brain.data]);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const pick = (id) => { setView(id); try { localStorage.setItem('hive.brain.view', id); } catch { /* private mode */ } };
  const waiting = useMemo(() => (data ? needsYou(data.nodes, data.events, me) : []), [data, me]);
  const msgs = useMessages(signedIn);
  const letters = useMemo(() => messageList(msgs.messages, me, msgs.mates), [msgs.messages, me, msgs.mates]);
  const unread = letters.filter((m) => m.unread).length;
  const people = useMemo(() => [{ id: me, name: myName ? String(myName).split(' ')[0] : 'You' }, ...msgs.mates.map((m) => ({ id: m.user_id, name: String(m.name).split(' ')[0] }))], [me, myName, msgs.mates]);

  return (
    <div className="brain">
      <header className="brain-top">
        <button type="button" className="brain-home" onClick={onHome} aria-label="Home"><CaretLeft weight="bold" aria-hidden="true" />Hive</button>
        <h1>Brain</h1>
        {signedIn && data && <span className={`brain-live ${live ? 'is-on' : ''}`} title={live ? 'Updating live' : 'Reconnecting; catching up every 30 seconds'}>{live ? 'Live' : 'Catching up'}</span>}
        <nav className="brain-tabs" role="tablist">
          {VIEWS.map((v) => (
            <button key={v.id} type="button" role="tab" aria-selected={view === v.id} onClick={() => pick(v.id)}>
              {v.name}{v.id === 'needs' && waiting.length + unread ? <span className="brain-count">{waiting.length + unread}</span> : null}
            </button>
          ))}
        </nav>
      </header>
      <main className="brain-body">
        {!signedIn && <Empty title="Sign in to see the brain">It shows your household&apos;s work, so it needs your Hive account.</Empty>}
        {signedIn && loading && <Empty title="Loading the brain…" />}
        {signedIn && error && <Empty title="The brain could not load">{String(error.message || error)} <button type="button" onClick={reload}>Try again</button></Empty>}
        {data && view === 'solar' && <Solar data={data} fresh={fresh} now={now} me={me} people={people} messages={msgs.messages} live={live} />}
        {data && view === 'needs' && <NeedsYou items={waiting} now={now} msgs={msgs} letters={letters} nodes={data.nodes} onCleared={brain.patchNode} />}
        {data && view === 'usage' && <Usage data={data} now={now} />}
        {data && view === 'brain' && <Knowledge rows={data.knowledge} onChanged={reload} />}
      </main>
    </div>
  );
}

function Empty({ title, children }) {
  return <div className="brain-empty"><h2>{title}</h2>{children ? <p>{children}</p> : null}</div>;
}

const short = (s, n) => (s.length > n ? `${s.slice(0, n - 1)}…` : s);

const STATUS = { working: 'Working', waiting: 'Waiting on you', idle: 'Idle', done: 'Done', failed: 'Failed' };

/* ---------- Solar system ---------- */

const EVENT_NAME = { subagent_start: 'Subagent started', subagent_stop: 'Subagent finished', start: 'Started', prompt: 'Asked', reply: 'Replied', note: 'Note', learned: 'Learned', done: 'Finished', decision: 'Decided', update: 'Update', answered: 'You answered', end: 'Ended' };
const ZOOM_FOCUS = 3.2;
const FIRE_MS = 6000; // how long a live firing stays lit
const DAY_MS = 86_400_000;
const REPLAY_MS = 45_000; // a day replayed in 45 seconds

/**
 * The household's solar systems, to explore: one per person, around their
 * own sun. Drag to pan, pinch or scroll to zoom, tap a sun to fly to that
 * person's system, a planet to open its moons, a moon for that session.
 */
function Solar({ data, fresh, now, me, people, messages = [], live: feedLive }) {
  const [onlyMine, setOnlyMine] = useState(false);
  const [activeOnly, setActiveOnly] = useState(false);
  const [paused, setPaused] = useState(false);
  const [focus, setFocus] = useState(null);     // planet key: sk(system, planet id)
  const [picked, setPicked] = useState(null);   // session node id
  const [hover, setHover] = useState(null);     // { id, text }
  const [view, setView] = useState({ x: 0, y: 0, k: 1 });

  const allSystems = useMemo(() => galaxy(data.nodes, data.edges, people), [data.nodes, data.edges, people]);
  const systems = useMemo(() => {
    let out = onlyMine && me && allSystems.length > 1 ? allSystems.filter((g) => g.id === me) : allSystems;
    if (activeOnly) out = out.map((g) => ({ ...g, planets: onlyActive(g.planets) })).filter((g) => g.planets.length);
    return out;
  }, [allSystems, onlyMine, activeOnly, me]);
  const nodes = data.nodes;
  const home = useMemo(() => homes(systems), [systems]);

  const wrap = useRef(null);
  const svg = useRef(null);
  const [box, setBox] = useState({ w: 360, h: 360 });
  const { w: W, h: H } = box;
  const [t, setT] = useState(0);
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([e]) => {
      const w = Math.max(260, Math.round(e.contentRect.width));
      setBox({ w, h: Math.max(260, Math.round(e.contentRect.height || w)) });
    });
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Orbits turn slowly (~20 frames a second); paused, or reduced motion, they hold still.
  const clock = useRef(0);
  useEffect(() => {
    if (still || paused) return undefined;
    let raf; let last = performance.now();
    const loop = (ms) => {
      if (ms - last > 50) { clock.current += (ms - last) / 1000; last = ms; setT(clock.current); }
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [still, paused]);

  const { pos, cells, world } = useMemo(() => placeSystems(systems, W, H, t, { focus }), [systems, W, H, t, focus]);
  // Everyone in view, clear of the buttons along the top and the telemetry along the bottom.
  const fit = useMemo(() => {
    const top = W < 520 ? 92 : 56; const bottom = W < 520 ? 64 : 96;
    const k = Math.min(W / world.w, Math.max(120, H - top - bottom) / world.h);
    return { k, x: (W - world.w * k) / 2, y: top + (H - top - bottom - world.h * k) / 2 };
  }, [W, H, world.w, world.h]);
  // Two layers of stars, far and near, each repeating so the sky never ends.
  const farStars = useMemo(() => stars(W, H, Math.round((W * H) / 2200), 11).map((x) => ({ ...x, r: x.r * 0.7, o: x.o * 0.7 })), [W, H]);
  const nearStars = useMemo(() => stars(W, H, Math.round((W * H) / 9000), 23), [W, H]);
  const minK = Math.min(0.6, fit.k * 0.5);
  // Start, and start again after a resize or a filter, with everyone in view.
  // Not on every live change: new work arriving mustn't yank the camera back.
  const fitKey = `${systems.map((g) => g.id).join(',')}:${W}x${H}:${onlyMine}:${activeOnly}`;
  useEffect(() => { setView(fit); setFocus(null); }, [fitKey]); // eslint-disable-line react-hooks/exhaustive-deps

  // A focused planet keeps moving, so the camera follows it.
  const flying = useRef(null);
  const flyTo = useCallback((target) => {
    const from = { ...view }; const start = performance.now(); const ms = still ? 0 : 450;
    cancelAnimationFrame(flying.current);
    const step = (now2) => {
      const p = ms ? Math.min(1, (now2 - start) / ms) : 1;
      const e = 1 - (1 - p) ** 3;
      setView({ k: from.k + (target.k - from.k) * e, x: from.x + (target.x - from.x) * e, y: from.y + (target.y - from.y) * e });
      if (p < 1) flying.current = requestAnimationFrame(step);
      else flying.current = null;
    };
    flying.current = requestAnimationFrame(step);
  }, [view, still]);
  useEffect(() => {
    if (!focus || flying.current) return;
    const at = pos.get(focus);
    if (at) setView((v) => centerOn(at.x, at.y, v.k, W, H));
  }, [pos, focus, W, H]);

  const openPlanet = (key) => {
    setPicked(null);
    if (focus === key) { setFocus(null); flyTo(fit); return; }
    setFocus(key);
    const at = placeSystems(systems, W, H, t, { focus: key }).pos.get(key);
    if (at) flyTo(centerOn(at.x, at.y, Math.max(view.k, ZOOM_FOCUS), W, H));
  };
  const openSystem = (id) => {
    const c = cells.find((x) => x.id === id);
    if (!c) return;
    setFocus(null); setPicked(null);
    if (cells.length === 1) { flyTo(fit); return; }
    flyTo(centerOn(c.x + c.s / 2, c.y + c.s / 2, (Math.min(W, H) / c.s) * 0.98, W, H));
  };
  const reset = () => { setFocus(null); setPicked(null); flyTo(fit); };
  // A moon or satellite: pick it (again to let go), opening its planet.
  const pickBody = (id) => {
    if (picked === id) { setPicked(null); return; }
    const n = nodes.find((x) => x.id === id);
    const moonId = n?.kind === 'subagent' ? n.parent_id : id;
    setPicked(id);
    const sys = home.get(moonId);
    const pl = systems.find((x) => x.id === sys)?.planets.find((p) => p.moons.some((m) => m.node.id === moonId));
    if (pl && focus !== sk(sys, pl.node.id)) {
      setFocus(sk(sys, pl.node.id));
      const at = placeSystems(systems, W, H, t, { focus: sk(sys, pl.node.id) }).pos.get(sk(sys, pl.node.id));
      if (at) flyTo(centerOn(at.x, at.y, Math.max(view.k, ZOOM_FOCUS), W, H));
    }
  };
  // A tap on empty sky steps back one level: the picked body, then the open planet.
  const backOut = () => {
    if (picked) { setPicked(null); return; }
    if (!focus) return;
    const sys = focus.slice(0, focus.indexOf('|'));
    setFocus(null);
    if (cells.length > 1) openSystem(sys); else flyTo(fit);
  };
  const zoomBy = (f) => { setFocus(null); setView((v) => zoomAt(v, f, W / 2, H / 2, minK)); };

  // Drag to pan, wheel or pinch to zoom. A press that barely moves is a tap.
  const pointers = useRef(new Map());
  const gesture = useRef(null);
  const local = (e) => {
    const r = svg.current.getBoundingClientRect();
    return { x: ((e.clientX - r.left) / r.width) * W, y: ((e.clientY - r.top) / r.height) * H };
  };
  const onPointerDown = (e) => {
    pointers.current.set(e.pointerId, local(e));
    svg.current.setPointerCapture?.(e.pointerId);
    gesture.current = { view, moved: false, hit: e.target.closest?.('[data-hit]')?.dataset.hit ?? null, start: [...pointers.current.values()].map((p) => ({ ...p })) };
  };
  const onPointerMove = (e) => {
    if (!pointers.current.has(e.pointerId) || !gesture.current) return;
    pointers.current.set(e.pointerId, local(e));
    const pts = [...pointers.current.values()];
    const g = gesture.current;
    if (pts.length === 1 && g.start.length === 1) {
      const dx = pts[0].x - g.start[0].x; const dy = pts[0].y - g.start[0].y;
      if (!g.moved && Math.hypot(dx, dy) < 5) return;
      if (!g.moved) { g.moved = true; setFocus(null); }
      setView({ ...g.view, x: g.view.x + dx, y: g.view.y + dy });
    } else if (pts.length === 2 && g.start.length === 2) {
      g.moved = true; setFocus(null);
      const d0 = Math.hypot(g.start[0].x - g.start[1].x, g.start[0].y - g.start[1].y) || 1;
      const d1 = Math.hypot(pts[0].x - pts[1].x, pts[0].y - pts[1].y);
      const mx = (pts[0].x + pts[1].x) / 2; const my = (pts[0].y + pts[1].y) / 2;
      const m0x = (g.start[0].x + g.start[1].x) / 2; const m0y = (g.start[0].y + g.start[1].y) / 2;
      const z = zoomAt(g.view, d1 / d0, m0x, m0y, minK);
      setView({ ...z, x: z.x + (mx - m0x), y: z.y + (my - m0y) });
    }
  };
  const onPointerUp = (e) => {
    pointers.current.delete(e.pointerId);
    if (pointers.current.size === 0) {
      const g = gesture.current; gesture.current = null;
      if (g && !g.moved) {
        if (g.hit) {
          const [kind, ...rest] = g.hit.split(':');
          const id = rest.join(':');
          if (kind === 'p') openPlanet(id);
          else if (kind === 's') openSystem(id);
          else pickBody(id);
        } else backOut();
      }
    } else gesture.current = { view, moved: true, start: [...pointers.current.values()].map((p) => ({ ...p })) };
  };
  useEffect(() => {
    const el = svg.current;
    if (!el) return undefined;
    const onWheel = (e) => {
      e.preventDefault();
      const r = el.getBoundingClientRect();
      const px = ((e.clientX - r.left) / r.width) * W; const py = ((e.clientY - r.top) / r.height) * H;
      setFocus(null);
      setView((v) => zoomAt(v, Math.exp(-e.deltaY * 0.0015), px, py, minK));
    };
    el.addEventListener('wheel', onWheel, { passive: false });
    return () => el.removeEventListener('wheel', onWheel);
  }, [W, H, minK]);
  useEffect(() => {
    const onKey = (e) => { if (e.key === 'Escape') { if (picked) setPicked(null); else if (focus) reset(); } };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  });

  // Replay: the last day's firings again, a day in REPLAY_MS, on a clock of its own.
  const [replay, setReplay] = useState(null); // { start: performance.now(), from: ms }
  const [rclock, setRclock] = useState(0);
  useEffect(() => {
    if (!replay) return undefined;
    let raf;
    const loop = () => {
      const el = performance.now() - replay.start;
      if (el >= REPLAY_MS) { setReplay(null); return; }
      setRclock(el);
      raf = requestAnimationFrame(loop);
    };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [replay]);
  const startReplay = () => { setPicked(null); setFocus(null); flyTo(fit); setRclock(0); setReplay({ start: performance.now(), from: Date.now() - DAY_MS }); };
  const replaying = replay ? replayAt(data.events, nodes, { from: replay.from, elapsedMs: rclock, speed: DAY_MS / REPLAY_MS }) : null;

  // Live events light up for six seconds; on first load, the last minute's do.
  const live = useMemo(() => {
    if (replaying) return replaying.lit;
    const at = Date.now();
    const recent = fresh.length ? fresh.map((e) => ({ ...e, at: new Date(e.seenAt).toISOString() })) : data.events;
    return firings(recent, nodes, at, fresh.length ? FIRE_MS : 60_000);
  }, [fresh, data.events, nodes, t, rclock, replay]); // eslint-disable-line react-hooks/exhaustive-deps
  const fireLife = replaying ? 2500 : fresh.length ? FIRE_MS : 60_000;

  // How things connect: planets that share work, and notes between people.
  const links = useMemo(() => constellations(systems, nodes, data.edges), [systems, nodes, data.edges]);
  const lit = focus ?? (hover?.id?.includes('|') ? hover.id : null); // a planet key whose links glow
  const comets = useMemo(() => {
    const cut = Date.now() - 7 * DAY_MS;
    return messages.filter((m) => Date.parse(m.created_at) >= cut && m.from_user !== m.to_user).slice(0, 12);
  }, [messages]);
  const tele = useMemo(() => telemetry(nodes, data.events, now), [nodes, data.events, now]);
  const log = useMemo(() => transmissions(data.events, nodes, 30), [data.events, nodes]);

  const [fsys, fid] = focus ? [focus.slice(0, focus.indexOf('|')), focus.slice(focus.indexOf('|') + 1)] : [];
  const chosen = focus && systems.find((g) => g.id === fsys)?.planets.find((p) => p.node.id === fid);
  const pickedNode = picked && nodes.find((n) => n.id === picked);
  const k = view.k;
  // Words keep one size on screen at every zoom; bodies scale, but never shrink below a dot you can see and tap.
  const fs = (px) => px / k;
  const ls = fs;
  const atLeast = (r, px) => Math.max(r, px / k);
  const nameSize = ls(14);
  const many = systems.length > 1;

  const toolbar = (
    <div className="solar-tools" role="toolbar" aria-label="Solar systems">
      <button type="button" onClick={() => zoomBy(1.4)} aria-label="Zoom in"><Plus weight="bold" aria-hidden="true" /></button>
      <button type="button" onClick={() => zoomBy(1 / 1.4)} aria-label="Zoom out"><Minus weight="bold" aria-hidden="true" /></button>
      <button type="button" onClick={reset} aria-label="Show everything"><ArrowsOut weight="bold" aria-hidden="true" /></button>
      {!still && <button type="button" onClick={() => setPaused(!paused)} aria-pressed={paused} aria-label={paused ? 'Let the orbits turn' : 'Hold the orbits still'}>{paused ? <Play weight="fill" aria-hidden="true" /> : <Pause weight="fill" aria-hidden="true" />}</button>}
      <span className="solar-sep" />
      <button type="button" className="chip" aria-pressed={!!replay} onClick={() => (replay ? setReplay(null) : startReplay())}>{replay ? 'Stop replay' : 'Replay 24h'}</button>
      <button type="button" className="chip" aria-pressed={activeOnly} onClick={() => setActiveOnly(!activeOnly)}>Running</button>
      {me && allSystems.length > 1 && <button type="button" className="chip" aria-pressed={onlyMine} onClick={() => { setOnlyMine(!onlyMine); reset(); }}>{onlyMine ? 'Just me' : 'Everyone'}</button>}
    </div>
  );

  if (!systems.length) {
    return (
      <div className="solar">
        <div className="solar-sky" ref={wrap}>{toolbar}<p className="solar-none">{activeOnly || onlyMine ? 'Nothing matches. Turn off a filter above.' : 'Nothing has reported yet. Make a key in Account, then Brain keys, and run muster hooks install.'}</p></div>
        <aside className="solar-side"><Legend /></aside>
      </div>
    );
  }

  // Planet names that would overlap on screen: the busiest planets keep theirs, the rest show on hover or zoom.
  const planetNamed = new Set();
  {
    // Sun names come first, so a planet's name never sits on top of a person's.
    const boxes = many ? systems.map((g) => pos.get(sk(g.id, 'sun')) && (({ x, y, r }) => {
      const w = g.name.length * 14 * 0.6; const cx = x * k + view.x; const cy = (y + r) * k + view.y + 14 * 1.25;
      return { l: cx - w / 2, r: cx + w / 2, t: cy - 14, b: cy + 3 };
    })(pos.get(sk(g.id, 'sun')))).filter(Boolean) : [];
    const all = systems.flatMap((g) => g.planets.map((p) => ({ g, p, at: pos.get(sk(g.id, p.node.id)) }))).filter((x) => x.at)
      .sort((a, b) => b.p.active - a.p.active || b.p.moons.length - a.p.moons.length);
    for (const { g, p, at } of all) {
      const key = sk(g.id, p.node.id);
      const text = short(label(p.node), at.r * k >= 14 ? 24 : 14);
      const w = text.length * 10.5 * 0.58; const h = 14;
      const x = at.x * k + view.x; const y = at.y * k + view.y + Math.max(at.r * k, 5) * 1.15 + 12;
      const box = { l: x - w / 2, r: x + w / 2, t: y - h, b: y + 2 };
      if (focus !== key && boxes.some((o) => box.l < o.r && box.r > o.l && box.t < o.b && box.b > o.t)) continue;
      boxes.push(box); planetNamed.add(key);
    }
  }
  const sunIndex = (id) => Math.max(0, allSystems.findIndex((g) => g.id === id)) % SUNS.length;

  return (
    <div className="solar">
      <div className="solar-sky" ref={wrap}>
        {toolbar}
        <svg ref={svg} viewBox={`0 0 ${W} ${H}`} width={W} height={H} role="img"
          aria-label={`${many ? `${systems.length} solar systems, one for each of you: ${systems.map((g) => g.name).join(', ')}` : `${systems[0].planets.length} projects`}. Drag to move, pinch or scroll to zoom, tap a planet to open it.`}
          onPointerDown={onPointerDown} onPointerMove={onPointerMove} onPointerUp={onPointerUp} onPointerCancel={onPointerUp}
          className={gesture.current?.moved ? 'is-dragging' : ''}>
          <SpaceDefs suns={SUNS} />
          {/* The stars sit far off and drift slower than the systems; they repeat, so space goes on in every direction. */}
          <Stars list={starsAt(farStars, W, H, view.x * 0.08, view.y * 0.08)} />
          <Stars list={starsAt(nearStars, W, H, view.x * 0.25, view.y * 0.25)} />
          <g transform={`translate(${view.x} ${view.y}) scale(${k})`}>
            {systems.map((g) => {
              const sun = pos.get(sk(g.id, 'sun'));
              const cell = cells.find((c) => c.id === g.id);
              const si = sunIndex(g.id);
              return (
                <g key={g.id} className="system">
                  {[...new Set(g.planets.map((p) => { const a = pos.get(sk(g.id, p.node.id)); return Math.round(Math.hypot(a.x - sun.x, a.y - sun.y)); }))].map((r) => (
                    <circle key={r} cx={sun.x} cy={sun.y} r={r} className="orbit" />
                  ))}
                  <Sun x={sun.x} y={sun.y} r={atLeast(sun.r, 11)} i={si} reach={cell.s * 0.75} />
                  <circle cx={sun.x} cy={sun.y} r={Math.max(sun.r * 1.2, 16 / k)} className="hit" data-hit={`s:${g.id}`} tabIndex={0} role="button"
                    aria-label={`${g.name}'s system: ${g.planets.length} projects`}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSystem(g.id); } }} />
                  {/* Constellations: a line between planets that share work. The open or hovered planet's light up and say what joins them. */}
                  {links.filter((l) => l.sys === g.id).map((l) => {
                    const a = pos.get(sk(g.id, l.a)); const b = pos.get(sk(g.id, l.b));
                    if (!a || !b) return null;
                    const on = lit && (lit === sk(g.id, l.a) || lit === sk(g.id, l.b));
                    if (lit && !on && focus) return null;
                    // Put the label in the middle of the part of the line that is on screen.
                    const vis = onScreen(a, b, { x0: (90 - view.x) / k, x1: (W - 90 - view.x) / k, y0: (30 - view.y) / k, y1: (H - 30 - view.y) / k });
                    const mx = vis ? (vis[0] + vis[2]) / 2 : (a.x + b.x) / 2; const my = vis ? (vis[1] + vis[3]) / 2 : (a.y + b.y) / 2;
                    return (
                      <g key={`${l.a}-${l.b}`} className={`link ${on ? 'is-on' : ''}`}>
                        <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} style={{ strokeWidth: fs(on ? 1.6 : Math.min(1.4, 0.6 + l.w * 0.2)), strokeDasharray: on ? 'none' : `${fs(1)} ${fs(5)}` }} />
                        {on && !still && <circle r={fs(2)} className="link-pulse" cx={a.x + (b.x - a.x) * ((t * 0.4) % 1)} cy={a.y + (b.y - a.y) * ((t * 0.4) % 1)} />}
                        {on && <text x={mx} y={my - fs(5)} className="link-label" style={{ fontSize: fs(10.5) }}>{l.w} shared · {short(l.via.join(', ') || 'part of', 40)}</text>}
                      </g>
                    );
                  })}
                  {many && <text x={sun.x} y={sun.y + sun.r + nameSize * 1.25} className="sun-name" style={{ fontSize: nameSize, fill: SUNS[si].mid }}>{g.name}</text>}
                  {g.planets.map((p) => {
                    const key = sk(g.id, p.node.id);
                    const at = pos.get(key);
                    const open = focus === key;
                    const shown = p.moons.slice(0, open ? MOONS_OPEN : MOONS_SHUT);
                    // Moon names that would sit on top of one another: the newest keeps its name, the rest show on hover.
                    const named = new Set();
                    if (open) {
                      const taken = [];
                      for (const m of shown) {
                        const mp = pos.get(sk(g.id, m.node.id));
                        if (!mp || mp.r * k < 3) continue;
                        const side = Math.cos(mp.a) >= 0 ? 1 : -1;
                        if (taken.some((o) => o.side === side && Math.abs(o.y - mp.y) < fs(13))) continue;
                        taken.push({ side, y: mp.y }); named.add(m.node.id);
                      }
                    }
                    const shade = `shade-${g.id}-${p.node.id}`.replace(/[^a-zA-Z0-9_-]/g, '');
                    return (
                      <g key={key} className={`planet ${p.active ? 'is-active' : ''} ${open ? 'is-focus' : ''} ${focus && !open ? 'is-dim' : ''}`}>
                        <defs><Shade id={shade} x={at.x} y={at.y} sx={sun.x} sy={sun.y} /></defs>
                        {p.active > 0 && <circle cx={at.x} cy={at.y} r={atLeast(at.r * 1.7, 9)} className="halo" />}
                        <Planet id={shade} x={at.x} y={at.y} r={atLeast(at.r, 5)} keyName={p.node.key} shade={shade} moons={p.moons.length} active={p.active > 0} />
                        <circle cx={at.x} cy={at.y} r={atLeast(at.r, 14)} className="planet-hit" data-hit={`p:${key}`} tabIndex={0} role="button"
                          aria-label={`${label(p.node)}${many ? ` in ${g.name}'s system` : ''}: ${p.moons.length} sessions, ${p.active} running`}
                          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPlanet(key); } }}
                          onPointerEnter={() => setHover({ id: key, text: `${label(p.node)} · ${p.moons.length} sessions` })} onPointerLeave={() => setHover(null)} />
                        {shown.map((m) => {
                          const mp = pos.get(sk(g.id, m.node.id));
                          if (!mp) return null;
                          return (
                            <g key={m.node.id}>
                              <Moon x={mp.x} y={mp.y} r={atLeast(mp.r, 1.6)} shade={shade} status={m.node.status} picked={picked === m.node.id} />
                              {m.subs.map((s2) => {
                                const sp = pos.get(sk(g.id, s2.id));
                                if (!sp) return null;
                                return (
                                  <g key={s2.id}>
                                    <Satellite x={sp.x} y={sp.y} r={atLeast(sp.r, 1.2)} a={sp.a} status={s2.status} picked={picked === s2.id} />
                                    {(open || picked === m.node.id) && (
                                      <circle cx={sp.x} cy={sp.y} r={atLeast(sp.r, 8)} className="hit" data-hit={`a:${s2.id}`}
                                        onPointerEnter={() => setHover({ id: s2.id, text: `Subagent: ${s2.title} · ${STATUS[s2.status] ?? s2.status}` })} onPointerLeave={() => setHover(null)} />
                                    )}
                                  </g>
                                );
                              })}
                              <circle cx={mp.x} cy={mp.y} r={atLeast(mp.r, open ? 9 : 6)} className="hit" data-hit={`m:${m.node.id}`}
                                onPointerEnter={() => setHover({ id: m.node.id, text: `${m.node.title} · ${STATUS[m.node.status] ?? m.node.status}` })} onPointerLeave={() => setHover(null)} />
                              {named.has(m.node.id) && (
                                <text x={mp.x + (Math.cos(mp.a) >= 0 ? 1 : -1) * (atLeast(mp.r, 1.6) + fs(4))} y={mp.y + fs(4)} className="moon-label"
                                  style={{ fontSize: fs(11), textAnchor: Math.cos(mp.a) >= 0 ? 'start' : 'end' }}>{short(m.node.title, 28)}</text>
                              )}
                            </g>
                          );
                        })}
                        {(open || (!focus && planetNamed.has(key))) && <text x={at.x} y={at.y + atLeast(at.r, 5) * (p.moons.length >= 6 ? 1.5 : 1.15) + (open ? 24 : 0) + ls(12)} className={`planet-label ${!open && !p.active && at.r * k < 10 ? 'is-faint' : ''}`} style={{ fontSize: ls(open ? 13 : 10.5) }}>{short(label(p.node), open || at.r * k >= 14 ? 24 : 14)}</text>}
                      </g>
                    );
                  })}
                </g>
              );
            })}
            {/* Comets: a message from one person's Claude to another's, flying between their suns. */}
            {comets.map((m, i) => {
              const a = pos.get(sk(m.from_user, 'sun')); const b = pos.get(sk(m.to_user, 'sun'));
              if (!a || !b) return null;
              const dx = b.x - a.x; const dy = b.y - a.y; const len = Math.hypot(dx, dy) || 1;
              const cx = (a.x + b.x) / 2 - (dy / len) * len * 0.18; const cy = (a.y + b.y) / 2 + (dx / len) * len * 0.18;
              const fresh2 = Date.now() - Date.parse(m.created_at) < 60_000;
              const ph = still ? 0.5 : ((t * (fresh2 ? 0.25 : 0.06)) + i * 0.37) % 1;
              const at = (q) => ({ x: (1 - q) ** 2 * a.x + 2 * (1 - q) * q * cx + q * q * b.x, y: (1 - q) ** 2 * a.y + 2 * (1 - q) * q * cy + q * q * b.y });
              const head = at(ph); const tail = [0.02, 0.05, 0.09].map((d) => at(Math.max(0, ph - d)));
              return (
                <g key={m.id} className={`comet ${fresh2 ? 'is-new' : ''} ${m.read_at ? '' : 'is-unread'}`}>
                  <path d={`M${a.x} ${a.y} Q${cx} ${cy} ${b.x} ${b.y}`} style={{ strokeWidth: fs(1) }} />
                  {tail.map((p2, j) => <circle key={j} cx={p2.x} cy={p2.y} r={fs(2.6 - j * 0.7)} className="comet-tail" style={{ opacity: 0.5 - j * 0.14 }} />)}
                  <circle cx={head.x} cy={head.y} r={fs(3.2)} className="comet-head" />
                </g>
              );
            })}
            {/* A firing: the line from the work to where it reported, a spark running along it, and a ripple where it started. */}
            {live.map((f) => {
              const ends = firingEnds(f, home, pos);
              if (!ends) return null;
              const a = pos.get(ends.from); const b = pos.get(ends.to);
              const run = (f.age % 1400) / 1400;
              const life = Math.min(1, f.age / fireLife);
              return (
                <g key={`${f.id}-${f.from}`} className={`fire fire-${f.type}`} style={{ opacity: 1 - life * 0.7 }}>
                  <line x1={a.x} y1={a.y} x2={b.x} y2={b.y} className="firing" style={{ strokeWidth: fs(1.8), strokeDasharray: `${fs(4)} ${fs(6)}` }} />
                  {!still && <circle cx={a.x + (b.x - a.x) * run} cy={a.y + (b.y - a.y) * run} r={fs(2.6)} className="spark" />}
                  {!still && <circle cx={a.x} cy={a.y} r={fs(4 + 26 * ((f.age % 2000) / 2000))} className="ping" style={{ opacity: 1 - (f.age % 2000) / 2000, strokeWidth: fs(1.4) }} />}
                </g>
              );
            })}
          </g>
        </svg>
        {hover && <div className="solar-hover" aria-hidden="true">{hover.text}</div>}
        <Telemetry tele={tele} now={now} feedLive={feedLive} replaying={replaying} progress={replay ? rclock / REPLAY_MS : 0} />
        <p className="solar-hint" aria-hidden="true">{many ? 'Tap a sun to visit someone’s system · ' : ''}drag to move · pinch or scroll to zoom · tap anything to open it, empty sky to step back</p>
      </div>
      <aside className="solar-side">
        {pickedNode ? (
          <SessionCard node={pickedNode} planet={chosen?.node} nodes={nodes} events={data.events} subs={nodes.filter((n) => n.parent_id === pickedNode.id && n.kind === 'subagent')} me={me} now={now}
            onPick={setPicked} onBack={() => setPicked(pickedNode.kind === 'subagent' ? pickedNode.parent_id : null)} />
        ) : chosen ? (
          <>
            <button type="button" className="side-back" onClick={reset}><CaretLeft weight="bold" aria-hidden="true" />Everything</button>
            <h2>{label(chosen.node)}</h2>
            <p className="muted">{many ? `${systems.find((g) => g.id === fsys)?.name}: ` : ''}{chosen.moons.length} sessions · {chosen.active} running{chosen.moons.length > MOONS_OPEN ? ` · the ${MOONS_OPEN} newest are shown` : ''}</p>
            {chosen.apps?.length > 0 && <p className="muted">Ships {chosen.apps.map((a) => a.title).join(', ')}</p>}
            {linkFor(chosen.node, nodes) && <p><a className="btn" href={linkFor(chosen.node, nodes)} target="_blank" rel="noreferrer">Open on GitHub</a></p>}
            <ul className="brain-list">
              {chosen.moons.map((m) => (
                <li key={m.node.id}>
                  <button type="button" className="row" onClick={() => setPicked(m.node.id)}>
                    <span className={`dot st-${m.node.status}`} aria-hidden="true" />
                    <span className="grow">{m.node.title}</span>
                    <span className="muted">{STATUS[m.node.status]} · {ago(m.node.last_seen_at, now)}</span>
                  </button>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <h2>Right now</h2>
            <ul className="brain-list">
              {systems.flatMap((g) => g.planets.filter((p) => p.active).flatMap((p) => p.moons.filter((m) => m.node.status === 'working' || m.node.status === 'waiting').map((m) => (
                <li key={m.node.id}>
                  <button type="button" className="row" onClick={() => { openPlanet(sk(g.id, p.node.id)); setPicked(m.node.id); }}>
                    <span className={`dot st-${m.node.status}`} aria-hidden="true" />
                    <span className="grow">{m.node.title}<small>{many ? `${g.name} · ` : ''}{label(p.node)}</small></span>
                    <span className="muted">{ago(m.node.last_seen_at, now)}</span>
                  </button>
                </li>
              ))))}
            </ul>
            {!systems.some((g) => g.planets.some((p) => p.active)) && <p className="muted">Nothing is running. Tap a planet to see its sessions.</p>}
            <h2 className="side-sub">Transmissions</h2>
            <ol className="tx-log">
              {log.map((e) => {
                const body = e.node;
                return (
                  <li key={e.id} className={`tx tx-${e.type}`}>
                    <button type="button" className="row" onClick={() => (body.kind === 'subagent' || MOON_KINDS.has(body.kind) ? pickBody(body.id) : null)}>
                      <span className="tx-when">{ago(e.at, now)}</span>
                      <span className="grow"><b>{EVENT_NAME[e.type] ?? e.type}</b> {short(body.title || '', 46)}{e.summary ? <small>{short(e.summary, 90)}</small> : null}</span>
                    </button>
                  </li>
                );
              })}
            </ol>
            {!log.length && <p className="muted">No transmissions in the last two weeks.</p>}
          </>
        )}
        <Legend />
      </aside>
    </div>
  );
}

const KIND = { session: 'Claude Code session', thread: 'Project thread', chat: 'claude.ai chat', task: 'Commit', subagent: 'Subagent' };

/* The sky's instruments: what's running, how busy the last day was, and a replay's clock. */
function Telemetry({ tele, now, feedLive, replaying, progress }) {
  const max = Math.max(1, ...tele.trace);
  const W = 120; const H = 22; const bw = W / 24;
  return (
    <div className={`telemetry ${replaying ? 'is-replay' : ''}`} aria-live="polite">
      {replaying ? (
        <p className="tm-line"><b>Replaying</b> {new Date(replaying.vnow).toLocaleString([], { weekday: 'short', hour: 'numeric', minute: '2-digit' })}</p>
      ) : (
        <p className="tm-line"><span className={`tm-dot ${feedLive ? 'is-on' : ''}`} aria-hidden="true" /><b>{tele.working}</b> working · <b>{tele.hour}</b> in the last hour · last word {tele.last ? `${ago(tele.last, now)} ago` : 'none yet'}</p>
      )}
      <svg viewBox={`0 0 ${W} ${H}`} width={W} height={H} className="tm-trace" role="img" aria-label={`${tele.day} transmissions in the last 24 hours`}>
        {tele.trace.map((c, i) => <rect key={i} x={i * bw + 0.5} y={H - Math.max(1, (c / max) * H)} width={bw - 1} height={Math.max(1, (c / max) * H)} rx="0.6" className={c ? 'on' : ''} />)}
        {replaying && <line x1={progress * W} x2={progress * W} y1="0" y2={H} className="tm-cursor" />}
      </svg>
      <p className="tm-sub">{tele.day} transmissions in 24 hours{tele.tokens ? ` · ${compact(tele.tokens)} tokens today` : ''}</p>
    </div>
  );
}

/** The piece of segment a→b inside box {x0,x1,y0,y1} as [x1,y1,x2,y2], or null (Liang–Barsky). */
function onScreen(a, b, { x0, x1, y0, y1 }) {
  const dx = b.x - a.x; const dy = b.y - a.y;
  let lo = 0; let hi = 1;
  for (const [p, q] of [[-dx, a.x - x0], [dx, x1 - a.x], [-dy, a.y - y0], [dy, y1 - a.y]]) {
    if (p === 0) { if (q < 0) return null; continue; }
    const r = q / p;
    if (p < 0) lo = Math.max(lo, r); else hi = Math.min(hi, r);
    if (lo > hi) return null;
  }
  return [a.x + dx * lo, a.y + dy * lo, a.x + dx * hi, a.y + dy * hi];
}

const MOON_KINDS = new Set(['session', 'chat', 'thread', 'task']);

function SessionCard({ node, planet, nodes, events, subs, me, now, onPick, onBack }) {
  const list = eventsFor(events, node.id, 12);
  const next = list.find((e) => e.next_owner);
  const href = linkFor(node, nodes);
  const parent = node.kind === 'subagent' ? nodes.find((n) => n.id === node.parent_id) : null;
  const where = node.attrs?.url?.includes('/project/') ? 'Open the thread' : href?.includes('github.com') ? 'Open on GitHub' : node.kind === 'subagent' ? 'Open its session' : 'Open in Claude';
  return (
    <div className="session-card">
      <button type="button" className="side-back" onClick={onBack}><CaretLeft weight="bold" aria-hidden="true" />{parent ? short(parent.title, 30) : planet ? label(planet) : 'Back'}</button>
      <p className="card-kind">{KIND[node.kind] ?? node.kind}</p>
      <h2>{node.title}</h2>
      <p className="muted">
        <span className={`dot st-${node.status}`} aria-hidden="true" /> {STATUS[node.status] ?? node.status} · seen {ago(node.last_seen_at, now)} ago
        {me && node.owner_id && node.owner_id !== me ? ' · a housemate’s' : ''}{node.visibility === 'private' ? ' · private' : ''}
      </p>
      {href ? <p><a className="btn" href={href} target="_blank" rel="noreferrer">{where}</a></p>
        : (node.kind === 'session' || node.kind === 'chat') && <p className="muted small">No link yet: it started before the brain kept them.</p>}
      {next?.next_line && <p className={`next next-${next.next_owner}`}><b>{next.next_owner === 'you' ? 'YOU' : next.next_owner === 'claude' ? 'CLAUDE' : 'NOTHING'}:</b> {next.next_line}</p>}
      {node.attrs?.branch && <p className="muted">Branch <code>{node.attrs.branch}</code></p>}
      {node.attrs?.commit && <p className="muted">Commit <code>{node.attrs.commit}</code></p>}
      {subs.length > 0 && (
        <>
          <h3 className="side-sub">Subagents</h3>
          <ul className="brain-list">
            {subs.map((x) => (
              <li key={x.id}>
                <button type="button" className="row" onClick={() => onPick(x.id)}>
                  <span className={`dot st-${x.status}`} aria-hidden="true" />
                  <span className="grow">{x.title}</span>
                  <span className="muted">{ago(x.last_seen_at, now)}</span>
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {list.length > 0 && (
        <ol className="timeline">
          {list.map((e) => (
            <li key={e.id}>
              <span className="when">{ago(e.at, now)}</span>
              <span><b>{EVENT_NAME[e.type] ?? e.type}</b>{e.summary ? ` · ${e.summary}` : ''}{e.next_line ? <em className="tl-next"> {e.next_owner === 'you' ? 'You' : e.next_owner === 'claude' ? 'Claude' : ''}{e.next_owner && e.next_owner !== 'nothing' ? ': ' : ''}{e.next_line}</em> : null}</span>
            </li>
          ))}
        </ol>
      )}
      {!list.length && <p className="muted">No events in the last two weeks.</p>}
    </div>
  );
}

/* What each body is, drawn the way the sky draws it. */
function Legend() {
  return (
    <div className="solar-legend">
      <ul className="legend-bodies">
        <li><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="7" fill="url(#legend-sun)" /></svg><span><b>Sun</b> a person</span></li>
        <li><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="6" className="lg-planet" /></svg><span><b>Planet</b> a repo, app or project</span></li>
        <li><svg viewBox="0 0 20 20" aria-hidden="true"><circle cx="10" cy="10" r="3.5" className="lg-moon" /></svg><span><b>Moon</b> a session, thread or chat</span></li>
        <li><svg viewBox="0 0 20 20" aria-hidden="true"><rect x="3" y="9" width="5" height="2" className="lg-panel" /><rect x="12" y="9" width="5" height="2" className="lg-panel" /><rect x="8.5" y="8.5" width="3" height="3" rx=".6" className="lg-hull" /></svg><span><b>Satellite</b> a subagent</span></li>
      </ul>
      <p className="legend-states">
        <span><span className="dot st-working" /> working</span>
        <span><span className="dot st-waiting" /> waiting on you</span>
        <span><span className="dot st-idle" /> idle</span>
        <span><span className="dot st-done" /> done</span>
        <span><span className="firing-key" /> just reported</span>
      </p>
      <svg width="0" height="0" aria-hidden="true" style={{ position: 'absolute' }}><defs><radialGradient id="legend-sun"><stop offset="0" stopColor="#fffdf2" /><stop offset=".6" stopColor="#ffe08a" /><stop offset="1" stopColor="#ff9f2e" /></radialGradient></defs></svg>
    </div>
  );
}

/* ---------- Needs you ---------- */

function NeedsYou({ items, now, msgs, letters, nodes, onCleared }) {
  const [cleared, setCleared] = useState(() => new Set());
  const [err, setErr] = useState(null);
  const showMessages = msgs.ready && (msgs.mates.length > 0 || letters.length > 0);
  const open = items.filter((x) => !cleared.has(x.node.id));
  const done = async (node) => {
    setErr(null);
    setCleared((c) => new Set(c).add(node.id));
    let attrs;
    try { attrs = await clearWaiting(node); } catch (e) {
      setCleared((c) => { const n = new Set(c); n.delete(node.id); return n; });
      setErr(String(e.message || e));
      return;
    }
    onCleared?.(node.id, { attrs });
  };
  if (!open.length && !showMessages) return <Empty title="Nothing is waiting on you">When a session or chat that is still going hands you the next step (a YOU: line), it shows up here until it ends or you mark it done.</Empty>;
  return (
    <div className="needs">
      {showMessages && <Messages msgs={msgs} letters={letters} now={now} />}
      {open.length > 0 && <h2 className="needs-head">Waiting on you <span className="brain-count">{open.length}</span></h2>}
      {err && <p className="needs-err" role="alert">{err}</p>}
      {open.length ? (
        <ul className="brain-cards">
          {open.map(({ node, line, at, planet }) => {
            const href = linkFor(node, nodes);
            return (
              <li key={node.id} className="brain-card">
                <p className="card-where">{planet ? label(planet) : 'Other work'} · {ago(at, now)} ago</p>
                <h3>{line || 'Waiting on you'}</h3>
                <p className="muted">{node.title}</p>
                <div className="card-acts">
                  {href && <a className="btn" href={href} target="_blank" rel="noreferrer">{node.kind === 'chat' ? 'Open the chat' : 'Open the thread'}</a>}
                  <button type="button" className="btn quiet" onClick={() => done(node)}>Done</button>
                </div>
              </li>
            );
          })}
        </ul>
      ) : <p className="muted needs-none">No session is waiting on you.</p>}
    </div>
  );
}

/* Messages between household members' Claudes: new ones first, a reply box on each. */
function Messages({ msgs, letters, now }) {
  const [to, setTo] = useState('');
  const [draft, setDraft] = useState('');
  const [replying, setReplying] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState(null);
  const recipient = to || msgs.mates[0]?.user_id || '';

  const send = async (who, body, replyTo, done) => {
    if (!body.trim()) return;
    setBusy(true); setErr(null);
    try {
      await msgs.send(replyTo ? null : who, body.trim(), replyTo);
      if (replyTo) await msgs.markRead([replyTo]).catch(() => {});
      done();
    } catch (e) { setErr(e.message || String(e)); } finally { setBusy(false); }
  };

  return (
    <section className="messages" aria-label="Messages">
      <h2>Messages</h2>
      <p className="muted">Notes between your household&apos;s Claudes. Theirs reads yours at the start of its next conversation.</p>
      {msgs.mates.length > 0 && (
        <form className="compose" onSubmit={(e) => { e.preventDefault(); send(recipient, draft, null, () => setDraft('')); }}>
          {msgs.mates.length > 1 ? (
            <select value={recipient} onChange={(e) => setTo(e.target.value)} aria-label="To">
              {msgs.mates.map((m) => <option key={m.user_id} value={m.user_id}>{m.name}</option>)}
            </select>
          ) : <span className="compose-to">To {msgs.mates[0].name}</span>}
          <textarea value={draft} onChange={(e) => setDraft(e.target.value)} rows={2} maxLength={4000} placeholder="Tell their Claude something" />
          <button type="submit" disabled={busy || !draft.trim()}>Send</button>
        </form>
      )}
      {err && <p className="msg-err" role="alert">{err}</p>}
      <ul className="msg-list">
        {letters.slice(0, 30).map((m) => (
          <li key={m.id} className={`msg${m.unread ? ' unread' : ''}${m.mine ? ' mine' : ''}`}>
            <p className="card-where">
              {m.mine ? `To ${m.toName}` : `From ${m.fromName}`} · {ago(m.created_at, now) === 'now' ? 'just now' : `${ago(m.created_at, now)} ago`}
              {m.reply_to ? ' · reply' : ''}
              {m.mine && (m.read_at ? ' · read' : ' · not read yet')}
            </p>
            <p className="msg-body">{m.body}</p>
            {!m.mine && (
              <div className="msg-actions">
                {m.unread && <button type="button" onClick={() => msgs.markRead([m.id]).catch((e) => setErr(e.message))}>Got it</button>}
                <button type="button" onClick={() => setReplying(replying?.id === m.id ? null : { id: m.id, text: '' })}>Reply</button>
              </div>
            )}
            {replying?.id === m.id && (
              <form className="compose" onSubmit={(e) => { e.preventDefault(); send(null, replying.text, m.id, () => setReplying(null)); }}>
                <textarea autoFocus value={replying.text} onChange={(e) => setReplying({ id: m.id, text: e.target.value })} rows={2} maxLength={4000} placeholder={`Reply to ${m.fromName}`} />
                <button type="submit" disabled={busy || !replying.text.trim()}>Send</button>
              </form>
            )}
          </li>
        ))}
      </ul>
    </section>
  );
}

/* ---------- Usage ---------- */

function Usage({ data, now }) {
  const u = useMemo(() => usage(data.events, data.nodes, now, 14), [data, now]);
  const peak = Math.max(1, ...u.days.map((d) => d.tokens));
  const top = Math.max(1, ...u.planets.map((p) => p.tokens));
  return (
    <div className="usage">
      <div className="usage-tiles">
        <div className="tile"><b>{compact(u.total.tokens)}</b><span>tokens, 14 days</span></div>
        <div className="tile"><b>{u.total.sessions}</b><span>sessions</span></div>
        <div className="tile"><b>{u.total.cost ? `$${u.total.cost.toFixed(2)}` : '—'}</b><span>cost reported</span></div>
      </div>
      <h2>Tokens per day</h2>
      <div className="usage-days" role="img" aria-label="Tokens per day for the last 14 days">
        {u.days.map((d) => (
          <div key={d.day} className="day" title={`${d.day}: ${compact(d.tokens)} tokens, ${d.sessions} sessions`}>
            <div className="bar" style={{ height: `${(d.tokens / peak) * 100}%` }} />
            <span>{new Date(`${d.day}T12:00:00Z`).toLocaleDateString(undefined, { weekday: 'narrow' })}</span>
          </div>
        ))}
      </div>
      <h2>By project</h2>
      <ul className="usage-planets">
        {u.planets.map((p) => (
          <li key={p.node.id}>
            <span className="name">{label(p.node)}</span>
            <span className="track"><span className="fill" style={{ width: `${(p.tokens / top) * 100}%` }} /></span>
            <span className="muted">{compact(p.tokens)} · {p.sessions} sessions</span>
          </li>
        ))}
      </ul>
    </div>
  );
}

/* ---------- Brain (knowledge) ---------- */

function Knowledge({ rows, onChanged }) {
  const [q, setQ] = useState('');
  const [hits, setHits] = useState(null);
  const [busy, setBusy] = useState(null);
  const [err, setErr] = useState(null);
  const groups = useMemo(() => knowledgeBy(rows), [rows]);

  useEffect(() => {
    if (q.trim().length < 2) { setHits(null); return undefined; }
    const id = setTimeout(() => { searchBrain(q.trim()).then(setHits).catch((e) => setErr(e.message)); }, 250);
    return () => clearTimeout(id);
  }, [q]);

  const dispute = async (id) => {
    setBusy(id); setErr(null);
    try { await disputeFact(id); onChanged(); } catch (e) { setErr(e.message); } finally { setBusy(null); }
  };

  return (
    <div className="knowledge">
      <input type="search" className="brain-search" placeholder="Search what the brain knows" value={q} onChange={(e) => setQ(e.target.value)} />
      {err && <p className="brain-error">{err}</p>}
      {hits && (
        <ul className="brain-cards">
          {!hits.length && <li className="muted">Nothing matches.</li>}
          {hits.map((k) => <Fact key={k.id} k={k} onDispute={dispute} busy={busy === k.id} />)}
        </ul>
      )}
      {!hits && !groups.length && <Empty title="The brain knows nothing yet">Facts arrive when sessions record them with <code>muster report --subject …</code>, and from the backfill.</Empty>}
      {!hits && groups.map((g) => (
        <section key={g.name}>
          <h2>{g.name}</h2>
          <ul className="brain-cards">
            {g.items.map((item) => item.now.map((k) => <Fact key={k.id} k={k} history={item.history} onDispute={dispute} busy={busy === k.id} />))}
          </ul>
        </section>
      ))}
    </div>
  );
}

const LONG = 600;

function Fact({ k, history = [], onDispute, busy }) {
  const [open, setOpen] = useState(false);
  const long = k.body.length > LONG;
  return (
    <li className={`brain-card fact is-${k.status}`}>
      <h3>{k.title}{k.status === 'disputed' && <span className="tag">disputed</span>}{k.stale && <span className="tag">not checked in 30 days</span>}</h3>
      <p className="fact-body">{long && !open ? `${k.body.slice(0, LONG).trimEnd()}…` : k.body}</p>
      {long && <button type="button" className="fact-more" onClick={() => setOpen(!open)}>{open ? 'Show less' : 'Show all'}</button>}
      <p className="card-where">
        {k.subject && <code>{k.subject}</code>}
        {k.source_url && <a href={k.source_url} target="_blank" rel="noopener noreferrer">source</a>}
        {k.status === 'current' && <button type="button" onClick={() => onDispute(k.id)} disabled={busy}>{busy ? 'Marking…' : 'This is wrong'}</button>}
      </p>
      {history.length > 0 && (
        <details>
          <summary>Replaced {history.length} earlier {history.length === 1 ? 'version' : 'versions'}</summary>
          <ul>{history.map((h) => <li key={h.id}><s>{h.body.slice(0, 300)}</s></li>)}</ul>
        </details>
      )}
    </li>
  );
}
