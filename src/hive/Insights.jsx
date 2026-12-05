import { useEffect, useMemo, useState } from 'react';
import { CaretLeft, ArrowRight, HandTap, Warning, SignOut, Bug, ArrowUDownLeft, Devices, Hourglass, CheckCircle, WarningCircle, MinusCircle, Question } from '@phosphor-icons/react';
import '@/styles/insights.css';
import { TRACKED, appLabel, coverage } from '@/config/tracking';
import { loadInsights } from './usage';

/**
 * Insights: how the household uses Hive and its apps, from public/hive-track.js.
 * Actions only, never what anyone typed. The household's owner sees everyone
 * (or one person); anyone else sees only themselves (netlify/functions/usage.mjs).
 */
const PERIODS = [{ days: 7, name: '7 days' }, { days: 30, name: '30 days' }, { days: 90, name: '90 days' }];

const FRICTION = {
  dead_tap: { name: 'Tapped, nothing happened', Icon: HandTap },
  rage_tap: { name: 'Tapped again and again', Icon: Warning },
  form: { name: 'Left a form half done', Icon: SignOut },
  error: { name: 'Hit an error', Icon: Bug },
  back: { name: 'Backed out within seconds', Icon: ArrowUDownLeft },
};

const appName = appLabel;

/** "app/kitchenhub" (Hive opening an app) reads as the app's name. */
function screenName(app, screen) {
  if (!screen) return 'Unnamed screen';
  if (app === 'hive') {
    if (screen === 'home') return 'Home screen';
    if (screen.startsWith('app/')) return `Opened ${appName(screen.slice(4))}`;
    if (screen.startsWith('home/')) return `Home: ${screen.slice(5)}`;
  }
  // A built-in app (Notes, Calendar...) is filed under its own name; its one screen is "app/<id>".
  if (screen.startsWith('app/') && screen.slice(4) === app) return `${appName(app)} screen`;
  return screen;
}

const secs = (ms) => (ms == null ? '' : ms < 1000 ? `${ms} ms` : ms < 60000 ? `${(ms / 1000).toFixed(ms < 10000 ? 1 : 0)} s` : `${Math.round(ms / 60000)} min`);

export function Insights({ onHome, signedIn }) {
  const [days, setDays] = useState(30);
  const [app, setApp] = useState('');
  const [person, setPerson] = useState('');
  const [state, setState] = useState({ loading: true });
  const [allApps, setAllApps] = useState(null); // apps seen across everything, kept while one app is picked

  useEffect(() => {
    if (!signedIn) return undefined;
    let live = true;
    setState((s) => ({ ...s, loading: true }));
    loadInsights({ app, days, person }).then((r) => {
      if (!live) return;
      if (r.ok) { setState({ loading: false, ...r.data }); if (!app) setAllApps(r.data?.data?.apps || []); }
      else setState({ loading: false, error: r.data?.error || 'Hive couldn’t load insights. Try again in a moment.' });
    });
    return () => { live = false; };
  }, [signedIn, app, days, person]);

  const d = state.data;
  // Every app Hive knows about (the catalog) plus any that sent data, so a new app shows up with no list to edit here.
  const rows = useMemo(() => coverage(allApps || d?.apps || []), [allApps, d]);
  const apps = useMemo(() => [...TRACKED.map((a) => a.id), ...rows.filter((r) => r.state === 'unknown').map((r) => r.id)], [rows]);

  return (
    <div className="ins">
      <header className="ins-top">
        <button type="button" className="ins-home" onClick={onHome}><CaretLeft weight="bold" aria-hidden="true" />Hive</button>
        <h1>Insights</h1>
        <div className="ins-filters">
          <div className="ins-seg" role="group" aria-label="Period">
            {PERIODS.map((p) => <button key={p.days} type="button" aria-pressed={days === p.days} onClick={() => setDays(p.days)}>{p.name}</button>)}
          </div>
          <label className="ins-pick"><span className="sr-only">App</span>
            <select value={app} onChange={(e) => setApp(e.target.value)}>
              <option value="">Every app</option>
              {[...new Set([app, ...apps].filter(Boolean))].map((id) => <option key={id} value={id}>{appName(id)}</option>)}
            </select>
          </label>
          {state.owner && state.people?.length > 1 && (
            <label className="ins-pick"><span className="sr-only">Person</span>
              <select value={person} onChange={(e) => setPerson(e.target.value)}>
                <option value="">Everyone</option>
                {state.people.map((p) => <option key={p.id} value={p.id}>{p.me ? `${p.name} (you)` : p.name}</option>)}
              </select>
            </label>
          )}
        </div>
      </header>

      <main className="ins-body">
        {!signedIn && <Empty title="Sign in to see insights">They come from your household, so they need your Hive account.</Empty>}
        {signedIn && state.loading && !d && <Empty title="Loading insights…" />}
        {signedIn && state.error && <Empty title="Insights couldn’t load">{state.error}</Empty>}
        {signedIn && state.reason && <Empty title="No household yet">{state.reason}</Empty>}
        {d && !d.totals?.events && <Empty title="Nothing recorded yet">Use Hive and its apps for a while, and what gets used, skipped and stuck on shows up here.</Empty>}
        {d && d.totals?.events > 0 && <Report d={d} days={days} owner={state.owner} people={state.people || []} person={person} busy={state.loading} />}
        {d && <Coverage rows={rows} days={days} owner={state.owner} />}
      </main>
    </div>
  );
}

const COVER = {
  reporting: { Icon: CheckCircle, note: (r) => `${r.events.toLocaleString()} actions${r.people > 1 ? `, ${r.people} people` : ''}` },
  quiet: { Icon: WarningCircle, note: (r, days) => (r.native || !r.hasUrl ? `Nothing in ${days} days` : `Nothing in ${days} days. Check its tracking snippet.`) },
  'left-out': { Icon: MinusCircle, note: (r) => `Left out on purpose: ${r.noTrack}` },
  unknown: { Icon: Question, note: (r) => `${r.events.toLocaleString()} actions, but it isn’t in Hive’s app list` },
};

/** Which apps report. Built from Hive's app list, so a newly added app appears here by itself. */
function Coverage({ rows, days, owner }) {
  const gaps = rows.filter((r) => r.state === 'quiet' || r.state === 'unknown').length;
  const live = rows.filter((r) => r.state === 'reporting').length;
  return (
    <details className="ins-cover">
      <summary><b>Coverage</b> <span className={gaps ? 'has-gaps' : undefined}>{live} of {rows.filter((r) => r.state !== 'left-out' && r.state !== 'unknown').length} apps reporting{gaps ? `, ${gaps} to check` : ''}</span></summary>
      <ul>
        {rows.map((r) => {
          const c = COVER[r.state];
          return (
            <li key={r.id} className={`is-${r.state}`}>
              <c.Icon weight="bold" aria-hidden="true" />
              <span><b>{r.name}</b><small>{c.note(r, days)}</small></span>
            </li>
          );
        })}
      </ul>
      {!owner && <p className="ins-quiet">You see only your own use, so an app can look quiet here when it is just you.</p>}
    </details>
  );
}

function Empty({ title, children }) {
  return <div className="ins-empty"><h2>{title}</h2>{children ? <p>{children}</p> : null}</div>;
}

function Report({ d, days, owner, people, person, busy }) {
  const who = !owner ? 'You' : person ? people.find((p) => p.id === person)?.name || 'They' : `${d.totals.people} ${d.totals.people === 1 ? 'person' : 'people'}`;
  const friction = d.friction.filter((f) => f.kind !== 'form' || f.detail === 'abandoned');
  const topScreen = Math.max(1, ...d.screens.map((s) => s.views));
  const topTap = Math.max(1, ...d.taps.map((t) => t.n));
  const topPath = Math.max(1, ...d.paths.map((p) => p.n));
  return (
    <div className={`ins-report ${busy ? 'is-busy' : ''}`} aria-busy={busy || undefined}>
      <p className="ins-lede">
        <b>{who}</b> made <b className="num">{d.totals.sessions}</b> visits, opened <b className="num">{d.totals.screens}</b> screens and tapped <b className="num">{d.totals.taps}</b> times in the last {days} days.
      </p>

      <section className="ins-friction" aria-labelledby="ins-friction-h">
        <h2 id="ins-friction-h">Getting in the way</h2>
        {friction.length ? (
          <ol className="ins-rank">
            {friction.map((f, i) => {
              const k = FRICTION[f.kind] || FRICTION.error;
              return (
                <li key={i}>
                  <span className={`ins-kind k-${f.kind}`}><k.Icon weight="bold" aria-hidden="true" />{k.name}</span>
                  <span className="ins-where"><b>{f.target || screenName(f.app, f.screen)}</b><small>{appName(f.app)}{f.target ? `, ${screenName(f.app, f.screen)}` : ''}</small></span>
                  <span className="ins-n num">{f.n}<small>{f.people > 1 ? `${f.people} people` : ''}</small></span>
                </li>
              );
            })}
          </ol>
        ) : <p className="ins-quiet">Nothing got in anyone&rsquo;s way in this period.</p>}
      </section>

      <div className="ins-grid">
        <section aria-labelledby="ins-screens-h">
          <h2 id="ins-screens-h">Most used screens</h2>
          <ul className="ins-bars">
            {d.screens.map((s, i) => (
              <li key={i} style={{ '--w': `${(s.views / topScreen) * 100}%` }}>
                <span className="ins-label"><b>{screenName(s.app, s.screen)}</b><small>{appName(s.app)}{s.avg_ms ? `, ${secs(s.avg_ms)} on average` : ''}</small></span>
                <span className="num">{s.views}</span>
              </li>
            ))}
          </ul>
        </section>

        <section aria-labelledby="ins-taps-h">
          <h2 id="ins-taps-h">Most tapped</h2>
          {d.taps.length ? (
            <ul className="ins-bars">
              {d.taps.map((t, i) => (
                <li key={i} style={{ '--w': `${(t.n / topTap) * 100}%` }}>
                  <span className="ins-label"><b>{t.target}</b><small>{appName(t.app)}, {screenName(t.app, t.screen)}</small></span>
                  <span className="num">{t.n}</span>
                </li>
              ))}
            </ul>
          ) : <p className="ins-quiet">No named buttons yet. Apps add names with data-track.</p>}
        </section>

        <section aria-labelledby="ins-paths-h">
          <h2 id="ins-paths-h">Common paths</h2>
          {d.paths.length ? (
            <ul className="ins-bars ins-paths">
              {d.paths.map((p, i) => (
                <li key={i} style={{ '--w': `${(p.n / topPath) * 100}%` }}>
                  <span className="ins-label"><b>{screenName(p.app, p.from)} <ArrowRight weight="bold" aria-label="then" /> {screenName(p.app, p.to)}</b><small>{appName(p.app)}</small></span>
                  <span className="num">{p.n}</span>
                </li>
              ))}
            </ul>
          ) : <p className="ins-quiet">Not enough moving around yet.</p>}
        </section>

        <section aria-labelledby="ins-forms-h">
          <h2 id="ins-forms-h">Forms</h2>
          {d.forms.length ? (
            <ul className="ins-forms">
              {d.forms.map((f, i) => (
                <li key={i}>
                  <span className="ins-label"><b>{f.target}</b><small>{appName(f.app)}, {screenName(f.app, f.screen)}</small></span>
                  <span className="ins-split" role="img" aria-label={`${f.submitted} finished, ${f.abandoned} left half done`}>
                    <i style={{ flexGrow: f.submitted }} /><i className="left" style={{ flexGrow: f.abandoned }} />
                  </span>
                  <span className="num">{f.started ? Math.round((f.submitted / f.started) * 100) : 0}%</span>
                </li>
              ))}
            </ul>
          ) : <p className="ins-quiet">No forms filled in yet.</p>}
        </section>

        <section aria-labelledby="ins-faded-h">
          <h2 id="ins-faded-h">Stopped being used</h2>
          {d.faded.length ? (
            <ul className="ins-plain">
              {d.faded.map((f, i) => <li key={i}><b>{f.target}</b><small>{appName(f.app)}, {screenName(f.app, f.screen)}, tapped {f.before} times before</small></li>)}
            </ul>
          ) : <p className="ins-quiet">Everything tapped before was tapped again in this period.</p>}
        </section>

        <section aria-labelledby="ins-slow-h">
          <h2 id="ins-slow-h"><Hourglass weight="bold" aria-hidden="true" /> Slow to open</h2>
          {d.slow.length ? (
            <ul className="ins-plain">
              {d.slow.map((s, i) => <li key={i}><b>{secs(s.avg_ms)}</b><small>{appName(s.app)}, {screenName(s.app, s.screen)}, {s.n} opens</small></li>)}
            </ul>
          ) : <p className="ins-quiet">Nothing slow to report.</p>}
        </section>
      </div>

      <Hours hours={d.hours} />
      {d.devices.length > 0 && (
        <p className="ins-foot"><Devices weight="bold" aria-hidden="true" /> {d.devices.map((x) => `${x.sessions} on ${x.device === 'screen' ? 'the household screen' : `a ${x.device}`}`).join(', ')}.</p>
      )}
    </div>
  );
}

/** Activity by hour of day, as a strip of 24 cells. */
function Hours({ hours }) {
  const by = new Map(hours.map((h) => [h.hour, h.n]));
  const top = Math.max(1, ...hours.map((h) => h.n));
  const label = (h) => (h === 0 ? '12 AM' : h < 12 ? `${h} AM` : h === 12 ? '12 PM' : `${h - 12} PM`);
  return (
    <section className="ins-hours" aria-labelledby="ins-hours-h">
      <h2 id="ins-hours-h">When</h2>
      <div className="ins-strip">
        {Array.from({ length: 24 }, (_, h) => (
          <span key={h} title={`${label(h)}: ${by.get(h) || 0}`} style={{ '--a': (by.get(h) || 0) / top }} />
        ))}
      </div>
      <div className="ins-strip-axis" aria-hidden="true"><span>12 AM</span><span>6 AM</span><span>Noon</span><span>6 PM</span><span>11 PM</span></div>
    </section>
  );
}
