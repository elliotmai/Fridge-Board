import { useEffect, useMemo, useRef, useState } from 'react';
import '@/styles/brain.css';
import { useBrain, searchBrain, disputeFact } from './brainData';
import { system, firings, needsYou, usage, knowledgeBy, layout, label, ago, compact } from './brainModel';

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

export function Brain({ onHome, signedIn }) {
  const [view, setView] = useState(() => { try { return localStorage.getItem('hive.brain.view') || 'solar'; } catch { return 'solar'; } });
  const { data, error, loading, reload, fresh } = useBrain(signedIn);
  const [now, setNow] = useState(Date.now());
  useEffect(() => { const t = setInterval(() => setNow(Date.now()), 30_000); return () => clearInterval(t); }, []);
  const pick = (id) => { setView(id); try { localStorage.setItem('hive.brain.view', id); } catch { /* private mode */ } };
  const waiting = useMemo(() => (data ? needsYou(data.nodes, data.events) : []), [data]);

  return (
    <div className="brain">
      <header className="brain-top">
        <button type="button" className="brain-home" onClick={onHome} aria-label="Home">‹ Hive</button>
        <h1>Brain</h1>
        <nav className="brain-tabs" role="tablist">
          {VIEWS.map((v) => (
            <button key={v.id} type="button" role="tab" aria-selected={view === v.id} onClick={() => pick(v.id)}>
              {v.name}{v.id === 'needs' && waiting.length ? <span className="brain-count">{waiting.length}</span> : null}
            </button>
          ))}
        </nav>
      </header>
      <main className="brain-body">
        {!signedIn && <Empty title="Sign in to see the brain">It shows your household&apos;s work, so it needs your Hive account.</Empty>}
        {signedIn && loading && <Empty title="Loading the brain…" />}
        {signedIn && error && <Empty title="The brain could not load">{String(error.message || error)} <button type="button" onClick={reload}>Try again</button></Empty>}
        {data && view === 'solar' && <Solar data={data} fresh={fresh} now={now} />}
        {data && view === 'needs' && <NeedsYou items={waiting} now={now} />}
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

function Solar({ data, fresh, now }) {
  const planets = useMemo(() => system(data.nodes, data.edges), [data.nodes, data.edges]);
  const wrap = useRef(null);
  const [size, setSize] = useState(360);
  const [t, setT] = useState(0);
  const [focus, setFocus] = useState(null);
  const still = typeof matchMedia === 'function' && matchMedia('(prefers-reduced-motion: reduce)').matches;

  useEffect(() => {
    const el = wrap.current;
    if (!el || typeof ResizeObserver === 'undefined') return undefined;
    const ro = new ResizeObserver(([e]) => setSize(Math.max(260, Math.min(e.contentRect.width, e.contentRect.height || e.contentRect.width))));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  // Orbits turn slowly; ~20 frames a second is plenty, and nothing moves when the page is hidden.
  useEffect(() => {
    if (still) return undefined;
    let raf; let last = 0; const start = performance.now();
    const loop = (ms) => { if (ms - last > 50) { last = ms; setT((ms - start) / 1000); } raf = requestAnimationFrame(loop); };
    raf = requestAnimationFrame(loop);
    return () => cancelAnimationFrame(raf);
  }, [still]);

  const pos = useMemo(() => layout(planets, size, t), [planets, size, t]);
  // Live events light up for four seconds; on first load, the last minute's do.
  const live = useMemo(() => {
    const clock = Date.now();
    const recent = fresh.length ? fresh.map((e) => ({ ...e, at: new Date(e.seenAt).toISOString() })) : data.events;
    return firings(recent, data.nodes, clock, fresh.length ? 4000 : 60_000);
  }, [fresh, data, t]); // eslint-disable-line react-hooks/exhaustive-deps

  const sun = pos.get('sun');
  const chosen = focus && planets.find((p) => p.node.id === focus);

  if (!planets.length) {
    return <Empty title="Nothing has reported yet">Sessions appear here as soon as they start. Make a key in Account, then Brain keys, and run <code>muster hooks install</code>.</Empty>;
  }

  return (
    <div className="solar">
      <div className="solar-sky" ref={wrap}>
        <svg viewBox={`0 0 ${size} ${size}`} width={size} height={size} role="img" aria-label={`${planets.length} projects around your household`}>
          {[...new Set(planets.map((p) => Math.round(Math.hypot(pos.get(p.node.id).x - sun.x, pos.get(p.node.id).y - sun.y))))].map((r) => (
            <circle key={r} cx={sun.x} cy={sun.y} r={r} className="orbit" />
          ))}
          {live.map((f) => {
            const a = pos.get(f.from); const b = pos.get(f.to) ?? sun;
            if (!a) return null;
            return <line key={`${f.id}-${f.from}`} x1={a.x} y1={a.y} x2={b.x} y2={b.y} className={`firing fire-${f.type}`} />;
          })}
          <circle cx={sun.x} cy={sun.y} r={sun.r} className="sun" />
          <text x={sun.x} y={sun.y + 4} className="sun-label">Hive</text>
          {planets.map((p) => {
            const at = pos.get(p.node.id);
            return (
              <g key={p.node.id} className={`planet ${p.active ? 'is-active' : ''} ${focus === p.node.id ? 'is-focus' : ''}`}
                onClick={() => setFocus(focus === p.node.id ? null : p.node.id)} role="button" tabIndex={0}
                onKeyDown={(e) => { if (e.key === 'Enter' || e.key === ' ') setFocus(focus === p.node.id ? null : p.node.id); }}
                aria-label={`${label(p.node)}: ${p.moons.length} sessions, ${p.active} active`}>
                <circle cx={at.x} cy={at.y} r={at.r} />
                {p.moons.slice(0, 12).map((m) => {
                  const mp = pos.get(m.node.id);
                  return (
                    <g key={m.node.id}>
                      <circle cx={mp.x} cy={mp.y} r={mp.r} className={`moon st-${m.node.status}`} />
                      {m.subs.map((s) => { const sp = pos.get(s.id); return sp ? <circle key={s.id} cx={sp.x} cy={sp.y} r={sp.r} className={`sub st-${s.status}`} /> : null; })}
                    </g>
                  );
                })}
                <text x={at.x} y={at.y + at.r + 13} className="planet-label">{short(label(p.node), size < 480 ? 11 : 22)}</text>
              </g>
            );
          })}
        </svg>
      </div>
      <aside className="solar-side">
        {chosen ? (
          <>
            <h2>{label(chosen.node)}</h2>
            <p className="muted">{chosen.moons.length} sessions · {chosen.active} active</p>
            {chosen.apps?.length > 0 && <p className="muted">Ships {chosen.apps.map((a) => a.title).join(', ')}</p>}
            <ul className="brain-list">
              {chosen.moons.map((m) => (
                <li key={m.node.id}>
                  <span className={`dot st-${m.node.status}`} aria-hidden="true" />
                  <span className="grow">{m.node.title}</span>
                  <span className="muted">{STATUS[m.node.status]} · {ago(m.node.last_seen_at, now)}</span>
                </li>
              ))}
            </ul>
          </>
        ) : (
          <>
            <h2>Right now</h2>
            <ul className="brain-list">
              {planets.filter((p) => p.active).flatMap((p) => p.moons.filter((m) => m.node.status === 'working' || m.node.status === 'waiting').map((m) => (
                <li key={m.node.id}>
                  <span className={`dot st-${m.node.status}`} aria-hidden="true" />
                  <span className="grow">{m.node.title}<small>{label(p.node)}</small></span>
                  <span className="muted">{ago(m.node.last_seen_at, now)}</span>
                </li>
              )))}
            </ul>
            {!planets.some((p) => p.active) && <p className="muted">Nothing is running. Tap a planet to see its sessions.</p>}
          </>
        )}
        <Legend />
      </aside>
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
    </p>
  );
}

/* ---------- Needs you ---------- */

function NeedsYou({ items, now }) {
  if (!items.length) return <Empty title="Nothing is waiting on you">When a session ends on a YOU: line, it shows up here.</Empty>;
  return (
    <ul className="brain-cards">
      {items.map(({ node, line, at, planet }) => (
        <li key={node.id} className="brain-card">
          <p className="card-where">{planet ? label(planet) : 'Other work'} · {ago(at, now)} ago</p>
          <h3>{line || 'Waiting on you'}</h3>
          <p className="muted">{node.title}</p>
        </li>
      ))}
    </ul>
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
