import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowClockwise, CalendarBlank, CaretLeft, CaretRight, MapPin, UsersThree, Warning } from '@phosphor-icons/react';
import '@/styles/calendar.css';
import { callApi } from '@/data/api';
import { OPEN_ACCOUNT } from '@/components/board/bits';
import { iso, md, startOf } from '@/lib/dates';
import { accountsIn, addDays, colorOf, groupByDay, spanLabel, weekRange, weekStart, weekTitle } from './calendarModel';

/**
 * Calendar: every Google calendar from the accounts you linked in Settings,
 * for one week at a time. Your own accounts always show; another person's
 * show only when they turned "Household can see this account" on, and only
 * if you ask for the household. Reading only for now (netlify/functions/calendar.mjs).
 *
 * The whole view sits in [data-private] (Hive.jsx), so usage tracking never
 * names what's tapped here.
 */
const HOUSEHOLD_KEY = 'hive.calendar.household';
const remembered = () => { try { return localStorage.getItem(HOUSEHOLD_KEY) !== '0'; } catch { return true; } };
const remember = (v) => { try { localStorage.setItem(HOUSEHOLD_KEY, v ? '1' : '0'); } catch { /* storage may be blocked */ } };

const openLinked = () => window.dispatchEvent(new CustomEvent(OPEN_ACCOUNT, { detail: { page: 'gaccounts' } }));

export function Calendar({ onHome, signedIn }) {
  const [start, setStart] = useState(() => weekStart(new Date()));
  const [household, setHousehold] = useState(remembered);
  const [state, setState] = useState({ loading: true });
  const [hidden, setHidden] = useState(() => new Set());
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  const { days, from, to } = useMemo(() => weekRange(start), [start]);
  const load = useCallback(async () => {
    const r = await callApi(`/api/calendar?from=${from}&to=${to}${household ? '&household=1' : ''}`);
    if (!live.current) return;
    setState(r.ok ? { loading: false, ...r.data } : { loading: false, error: r.data?.error || 'The calendar couldn’t load. Try again.' });
  }, [from, to, household]);
  useEffect(() => { if (signedIn) { setState((s) => ({ ...s, loading: true })); load(); } }, [signedIn, load]);

  const events = useMemo(() => (state.events || []).filter((e) => !hidden.has(e.accountId) && !e.declined), [state.events, hidden]);
  const grouped = useMemo(() => groupByDay(events, days), [events, days]);
  const legend = useMemo(() => accountsIn(state.events || []), [state.events]);
  const today = iso(startOf(new Date()));
  const thisWeek = iso(weekStart(new Date())) === iso(start);
  const toggle = (id) => setHidden((h) => { const n = new Set(h); if (n.has(id)) n.delete(id); else n.add(id); return n; });
  const flip = () => setHousehold((v) => { remember(!v); return !v; });

  const noAccounts = signedIn && !state.loading && !state.error && state.accounts === 0 && !legend.length;

  return (
    <div className="cal">
      <header className="cal-top">
        <button type="button" className="cal-home" onClick={onHome}><CaretLeft weight="bold" aria-hidden="true" />Hive</button>
        <h1><CalendarBlank weight="bold" aria-hidden="true" />Calendar</h1>
        <div className="cal-nav" role="group" aria-label="Week">
          <button type="button" onClick={() => setStart((s) => addDays(s, -7))} aria-label="Previous week"><CaretLeft weight="bold" aria-hidden="true" /></button>
          <b aria-live="polite">{weekTitle(days)}</b>
          <button type="button" onClick={() => setStart((s) => addDays(s, 7))} aria-label="Next week"><CaretRight weight="bold" aria-hidden="true" /></button>
          {!thisWeek && <button type="button" className="cal-today" onClick={() => setStart(weekStart(new Date()))}>Today</button>}
          <button type="button" onClick={load} aria-label="Refresh"><ArrowClockwise weight="bold" aria-hidden="true" /></button>
        </div>
      </header>

      <main className="cal-body">
        <div className="cal-page">
          {!signedIn && <Empty title="Sign in to Hive to see your calendar">It reads the Google accounts you linked, so it needs to know it’s you.</Empty>}
          {signedIn && state.loading && !state.events && <Empty title="Loading…" />}
          {signedIn && state.error && <Empty title="The calendar couldn’t load">{state.error}</Empty>}
          {noAccounts && (
            <Empty title="Bring your Google calendars here" action={<button type="button" className="cal-btn is-primary" onClick={openLinked}>Link a Google account</button>}>
              Link as many Google accounts as you like. Each one’s calendars show together, in its own color, and you choose whether your household sees it.
            </Empty>
          )}

          {signedIn && !state.error && !noAccounts && (state.events || state.problems) && (
            <>
              <div className="cal-bar">
                <ul className="cal-legend" aria-label="Accounts">
                  {legend.map((a) => (
                    <li key={a.id}>
                      <button type="button" aria-pressed={!hidden.has(a.id)} onClick={() => toggle(a.id)} title={a.mine ? a.email : `${a.owner}: ${a.email}`}>
                        <i style={{ background: colorOf(a.color) }} aria-hidden="true" />{a.mine ? a.email : `${a.owner}`}
                      </button>
                    </li>
                  ))}
                </ul>
                <button type="button" className="cal-switch" aria-pressed={household} onClick={flip}>
                  <UsersThree weight="bold" aria-hidden="true" />Household
                </button>
              </div>
              {(state.problems || []).map((p) => (
                <div className="cal-note" role="status" key={`${p.owner}${p.account}`}>
                  <Warning weight="bold" aria-hidden="true" />
                  <span>{p.owner ? `${p.owner}: ` : ''}{p.account}. {p.error}</span>
                  {!p.owner && <button type="button" onClick={openLinked}>Settings</button>}
                </div>
              ))}
              <ol className="cal-days">
                {grouped.map((d) => (
                  <li key={d.key} className={`cal-day${d.key === today ? ' is-today' : ''}`}>
                    <h2><span>{md(d.date).split(',')[0]}</span><b>{d.date.getDate()}</b></h2>
                    {d.events.length === 0 && <p className="cal-none">Nothing</p>}
                    <ul>
                      {d.events.map((e) => (
                        <li key={`${e.key}:${d.key}`} className={e.allDay ? 'is-allday' : ''} style={{ '--ev': colorOf(e.color) }}>
                          <time>{spanLabel(e)}</time>
                          <span className="cal-title">{e.title}</span>
                          {e.location && <small><MapPin weight="bold" aria-hidden="true" />{e.location}</small>}
                        </li>
                      ))}
                    </ul>
                  </li>
                ))}
              </ol>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

function Empty({ title, children, action }) {
  return <div className="cal-empty"><h2>{title}</h2>{children ? <p>{children}</p> : null}{action}</div>;
}
