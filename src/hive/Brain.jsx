import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import '@/styles/brain.css';
import { useBrain, useMessages, searchBrain, disputeFact } from './brainData';
import { firings, needsYou, usage, knowledgeBy, label, ago, compact, zoomAt, centreOn, eventsFor, onlyActive, messageList, galaxy, placeSystems, homes, firingEnds, sk, stars, starsAt, SUNS, MOONS_OPEN, MOONS_SHUT } from './brainModel';
import { SpaceDefs, Stars, Sun, Shade, Planet, Moon, Satellite } from './Space';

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
  const { data, error, loading, reload, fresh } = useBrain(signedIn);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const pick = (id) => { setView(id); try { localStorage.setItem('hive.brain.view', id); } catch { /* private mode */ } };
  const waiting = useMemo(() => (data ? needsYou(data.nodes, data.events) : []), [data]);
  const msgs = useMessages(signedIn);
  const letters = useMemo(() => messageList(msgs.messages, me, msgs.mates), [msgs.messages, me, msgs.mates]);
  const unread = letters.filter((m) => m.unread).length;
  const people = useMemo(() => [{ id: me, name: myName ? String(myName).split(' ')[0] : 'You' }, ...msgs.mates.map((m) => ({ id: m.user_id, name: String(m.name).split(' ')[0] }))], [me, myName, msgs.mates]);

  return (
    <div className="brain">
      <header className="brain-top">
        <button type="button" className="brain-home" onClick={onHome} aria-label="Home">‹ Hive</button>
        <h1>Brain</h1>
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
        {data && view === 'solar' && <Solar data={data} fresh={fresh} now={now} me={me} people={people} />}
        {data && view === 'needs' && <NeedsYou items={waiting} now={now} msgs={msgs} letters={letters} />}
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

const EVENT_NAME = { start: 'Started', prompt: 'Asked', reply: 'Replied', note: 'Note', learned: 'Learned', done: 'Finished', decision: 'Decided', update: 'Update', end: 'Ended' };
const ZOOM_FOCUS = 3.2;

/**
 * The household's solar systems, to explore: one per person, around their
 * own sun. Drag to pan, pinch or scroll to zoom, tap a sun to fly to that
 * person's system, a planet to open its moons, a moon for that session.
 */
function Solar({ data, fresh, now, me, people }) {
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

  const { pos, cells, fit } = useMemo(() => placeSystems(systems, W, H, t, { focus }), [systems, W, H, t, focus]);
  // Two layers of stars, far and near, each repeating so the sky never ends.
  const farStars = useMemo(() => stars(W, H, Math.round((W * H) / 2200), 11).map((x) => ({ ...x, r: x.r * 0.7, o: x.o * 0.7 })), [W, H]);
  const nearStars = useMemo(() => stars(W, H, Math.round((W * H) / 9000), 23), [W, H]);
  const minK = Math.min(0.6, fit.k * 0.5);
  // Start, and start again after a resize or a filter, with everyone in view.
  const fitKey = `${systems.length}:${W}x${H}:${fit.k.toFixed(4)}`;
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
    if (at) setView((v) => centreOn(at.x, at.y, v.k, W, H));
  }, [pos, focus, W, H]);

  const openPlanet = (key) => {
    setPicked(null);
    if (focus === key) { setFocus(null); flyTo(fit); return; }
    setFocus(key);
    const at = placeSystems(systems, W, H, t, { focus: key }).pos.get(key);
    if (at) flyTo(centreOn(at.x, at.y, Math.max(view.k, ZOOM_FOCUS), W, H));
  };
  const openSystem = (id) => {
    const c = cells.find((x) => x.id === id);
    if (!c) return;
    setFocus(null); setPicked(null);
    if (cells.length === 1) { flyTo(fit); return; }
    flyTo(centreOn(c.x + c.s / 2, c.y + c.s / 2, (Math.min(W, H) / c.s) * 0.98, W, H));
  };
  const reset = () => { setFocus(null); setPicked(null); flyTo(fit); };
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
          else {
            setPicked(id);
            const sys = home.get(id);
            const pl = systems.find((x) => x.id === sys)?.planets.find((p) => p.moons.some((m) => m.node.id === id));
            if (pl && focus !== sk(sys, pl.node.id)) openPlanet(sk(sys, pl.node.id));
          }
        } else if (picked) setPicked(null);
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

  // Live events light up for four seconds; on first load, the last minute's do.
  const live = useMemo(() => {
    const at = Date.now();
    const recent = fresh.length ? fresh.map((e) => ({ ...e, at: new Date(e.seenAt).toISOString() })) : data.events;
    return firings(recent, nodes, at, fresh.length ? 4000 : 60_000);
  }, [fresh, data.events, nodes, t]); // eslint-disable-line react-hooks/exhaustive-deps

  const [fsys, fid] = focus ? [focus.slice(0, focus.indexOf('|')), focus.slice(focus.indexOf('|') + 1)] : [];
  const chosen = focus && systems.find((g) => g.id === fsys)?.planets.find((p) => p.node.id === fid);
  const pickedNode = picked && nodes.find((n) => n.id === picked);
  const k = view.k;
  const fs = (px) => px / Math.max(1, k * 0.85); // labels stay readable as you zoom
  const ls = (px) => px / (k < 1 ? k : Math.max(1, k * 0.85)); // names and planet labels stay readable zoomed right out, too
  const nameSize = ls(14);
  const many = systems.length > 1;

  const toolbar = (
    <div className="solar-tools" role="toolbar" aria-label="Solar systems">
      <button type="button" onClick={() => zoomBy(1.4)} aria-label="Zoom in">+</button>
      <button type="button" onClick={() => zoomBy(1 / 1.4)} aria-label="Zoom out">−</button>
      <button type="button" onClick={reset} aria-label="Show everything">⤢</button>
      {!still && <button type="button" onClick={() => setPaused(!paused)} aria-pressed={paused} aria-label={paused ? 'Let the orbits turn' : 'Hold the orbits still'}>{paused ? '▶' : '❚❚'}</button>}
      <span className="solar-sep" />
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
                  <Sun x={sun.x} y={sun.y} r={sun.r} i={si} reach={cell.s * 0.75} />
                  <circle cx={sun.x} cy={sun.y} r={Math.max(sun.r * 1.2, 16 / k)} className="hit" data-hit={`s:${g.id}`} tabIndex={0} role="button"
                    aria-label={`${g.name}'s system: ${g.planets.length} projects`}
                    onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openSystem(g.id); } }} />
                  {many && <text x={sun.x} y={sun.y + sun.r + nameSize * 1.25} className="sun-name" style={{ fontSize: nameSize, fill: SUNS[si].mid }}>{g.name}</text>}
                  {g.planets.map((p) => {
                    const key = sk(g.id, p.node.id);
                    const at = pos.get(key);
                    const open = focus === key;
                    const shown = p.moons.slice(0, open ? MOONS_OPEN : MOONS_SHUT);
                    const shade = `shade-${g.id}-${p.node.id}`.replace(/[^a-zA-Z0-9_-]/g, '');
                    return (
                      <g key={key} className={`planet ${p.active ? 'is-active' : ''} ${open ? 'is-focus' : ''} ${focus && !open ? 'is-dim' : ''}`}>
                        <defs><Shade id={shade} x={at.x} y={at.y} sx={sun.x} sy={sun.y} /></defs>
                        <Planet id={shade} x={at.x} y={at.y} r={at.r} keyName={p.node.key} shade={shade} moons={p.moons.length} active={p.active > 0} />
                        <circle cx={at.x} cy={at.y} r={at.r} className="planet-hit" data-hit={`p:${key}`} tabIndex={0} role="button"
                          aria-label={`${label(p.node)}${many ? ` in ${g.name}'s system` : ''}: ${p.moons.length} sessions, ${p.active} running`}
                          onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); openPlanet(key); } }}
                          onPointerEnter={() => setHover({ id: key, text: `${label(p.node)} · ${p.moons.length} sessions` })} onPointerLeave={() => setHover(null)} />
                        {shown.map((m) => {
                          const mp = pos.get(sk(g.id, m.node.id));
                          if (!mp) return null;
                          return (
                            <g key={m.node.id}>
                              <Moon x={mp.x} y={mp.y} r={mp.r} shade={shade} status={m.node.status} picked={picked === m.node.id} />
                              {m.subs.map((s2) => { const sp = pos.get(sk(g.id, s2.id)); return sp ? <Satellite key={s2.id} x={sp.x} y={sp.y} r={sp.r} a={sp.a} status={s2.status} /> : null; })}
                              <circle cx={mp.x} cy={mp.y} r={Math.max(mp.r, 9 / k)} className="hit" data-hit={`m:${m.node.id}`}
                                onPointerEnter={() => setHover({ id: m.node.id, text: `${m.node.title} · ${STATUS[m.node.status] ?? m.node.status}` })} onPointerLeave={() => setHover(null)} />
                              {open && k >= 2.4 && (
                                <text x={mp.x + (Math.cos(mp.a) >= 0 ? mp.r + 2 : -mp.r - 2)} y={mp.y + fs(3.5)} className="moon-label"
                                  style={{ fontSize: fs(9.5), textAnchor: Math.cos(mp.a) >= 0 ? 'start' : 'end' }}>{short(m.node.title, 26)}</text>
                              )}
                            </g>
                          );
                        })}
                        {(open || cell.s * k >= Math.min(W, H) * 0.7) && <text x={at.x} y={at.y + at.r * (p.moons.length >= 6 ? 1.5 : 1) + (open ? 24 : 0) + ls(13)} className="planet-label" style={{ fontSize: ls(11) }}>{short(label(p.node), cell.s * k < 480 ? 11 : 22)}</text>}
                      </g>
                    );
                  })}
                </g>
              );
            })}
            {live.map((f) => {
              const ends = firingEnds(f, home, pos);
              if (!ends) return null;
              const a = pos.get(ends.from); const b = pos.get(ends.to);
              return <line key={`${f.id}-${f.from}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={`firing fire-${f.type}`} style={{ strokeWidth: 1.6 / Math.sqrt(k) }} />;
            })}
          </g>
        </svg>
        {hover && <div className="solar-hover" aria-hidden="true">{hover.text}</div>}
        <p className="solar-hint" aria-hidden="true">{many ? 'Tap a sun to visit someone’s system · ' : ''}drag to move · pinch or scroll to zoom · tap a planet</p>
      </div>
      <aside className="solar-side">
        {pickedNode ? (
          <SessionCard node={pickedNode} planet={chosen?.node} events={data.events} subs={nodes.filter((n) => n.parent_id === pickedNode.id)} me={me} now={now} onBack={() => setPicked(null)} />
        ) : chosen ? (
          <>
            <button type="button" className="side-back" onClick={reset}>‹ Everything</button>
            <h2>{label(chosen.node)}</h2>
            <p className="muted">{many ? `${systems.find((g) => g.id === fsys)?.name}: ` : ''}{chosen.moons.length} sessions · {chosen.active} running{chosen.moons.length > MOONS_OPEN ? ` · the ${MOONS_OPEN} newest are shown` : ''}</p>
            {chosen.apps?.length > 0 && <p className="muted">Ships {chosen.apps.map((a) => a.title).join(', ')}</p>}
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
          </>
        )}
        <Legend />
      </aside>
    </div>
  );
}

function SessionCard({ node, planet, events, subs, me, now, onBack }) {
  const list = eventsFor(events, node.id, 10);
  const next = list.find((e) => e.next_owner);
  return (
    <div className="session-card">
      <button type="button" className="side-back" onClick={onBack}>‹ {planet ? label(planet) : 'Back'}</button>
      <h2>{node.title}</h2>
      <p className="muted">
        <span className={`dot st-${node.status}`} aria-hidden="true" /> {STATUS[node.status] ?? node.status} · seen {ago(node.last_seen_at, now)} ago
        {me && node.owner_id && node.owner_id !== me ? ' · a housemate’s' : ''}{node.visibility === 'private' ? ' · private' : ''}
      </p>
      {next?.next_line && <p className={`next next-${next.next_owner}`}><b>{next.next_owner === 'you' ? 'YOU' : next.next_owner === 'claude' ? 'CLAUDE' : 'NOTHING'}:</b> {next.next_line}</p>}
      {node.attrs?.branch && <p className="muted">Branch <code>{node.attrs.branch}</code></p>}
      {node.attrs?.commit && <p className="muted">Commit <code>{node.attrs.commit}</code></p>}
      {subs.length > 0 && <p className="muted">{subs.length} subagent{subs.length === 1 ? '' : 's'}: {subs.map((x) => x.title).join(', ')}</p>}
      {list.length > 0 && (
        <ol className="timeline">
          {list.map((e) => (
            <li key={e.id}>
              <span className="when">{ago(e.at, now)}</span>
              <span><b>{EVENT_NAME[e.type] ?? e.type}</b>{e.summary ? ` · ${e.summary}` : ''}</span>
            </li>
          ))}
        </ol>
      )}
      {!list.length && <p className="muted">No events in the last two weeks.</p>}
    </div>
  );
}

function Legend() {
  return (
    <p className="solar-legend">
      <span><span className="dot st-working" /> working</span>
      <span><span className="dot st-waiting" /> waiting on you</span>
      <span><span className="dot st-idle" /> idle</span>
      <span><span className="dot st-done" /> done</span>
      <span><span className="firing-key" /> a firing: one node telling another</span>
      <span>Each sun is one of you; planets are projects, moons are sessions, satellites are subagents.</span>
    </p>
  );
}

/* ---------- Needs you ---------- */

function NeedsYou({ items, now, msgs, letters }) {
  const showMessages = msgs.ready && (msgs.mates.length > 0 || letters.length > 0);
  if (!items.length && !showMessages) return <Empty title="Nothing is waiting on you">When a session ends on a YOU: line, it shows up here.</Empty>;
  return (
    <div className="needs">
      {showMessages && <Messages msgs={msgs} letters={letters} now={now} />}
      {items.length ? (
        <ul className="brain-cards">
          {items.map(({ node, line, at, planet }) => (
            <li key={node.id} className="brain-card">
              <p className="card-where">{planet ? label(planet) : 'Other work'} · {ago(at, now)} ago</p>
              <h3>{line || 'Waiting on you'}</h3>
              <p className="muted">{node.title}</p>
            </li>
          ))}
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
