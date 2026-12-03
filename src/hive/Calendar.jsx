import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { ArrowClockwise, CalendarBlank, CaretLeft, CaretRight, MapPin, Plus, Trash, UsersThree, Warning, X } from '@phosphor-icons/react';
import '@/styles/calendar.css';
import { callApi } from '@/data/api';
import { OPEN_ACCOUNT } from '@/components/board/bits';
import { iso, md, startOf } from '@/lib/dates';
import { accountsIn, addDays, colorOf, formFor, groupByDay, payloadOf, spanLabel, weekRange, weekStart, weekTitle } from './calendarModel';

/**
 * Calendar: every Google calendar from the accounts you linked in Settings,
 * for one week at a time. Your own accounts always show; another person's
 * show only when they turned "Household can see this account" on, and only
 * if you ask for the household. You can add events, and change or delete
 * the ones on your own accounts' calendars (netlify/functions/calendar.mjs).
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
  const [sheet, setSheet] = useState(null); // { event } to edit, { day } to add
  const [note, setNote] = useState(null);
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
          {signedIn && !noAccounts && <button type="button" className="cal-add" onClick={() => setSheet({ day: thisWeek ? new Date() : start })}><Plus weight="bold" aria-hidden="true" />Add event</button>}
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
              {note && (
                <div className="cal-note is-ok" role="status">
                  <span>{note}</span>
                  <button type="button" onClick={() => setNote(null)} aria-label="Dismiss"><X weight="bold" aria-hidden="true" /></button>
                </div>
              )}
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
                          {e.mine && e.canWrite ? (
                            <button type="button" className="cal-ev" onClick={() => setSheet({ event: e })} aria-label={`Edit ${e.title}`}>
                              <time>{spanLabel(e)}</time>
                              <span className="cal-title">{e.title}</span>
                              {e.location && <small><MapPin weight="bold" aria-hidden="true" />{e.location}</small>}
                            </button>
                          ) : (
                            <div className="cal-ev">
                              <time>{spanLabel(e)}</time>
                              <span className="cal-title">{e.title}</span>
                              {e.location && <small><MapPin weight="bold" aria-hidden="true" />{e.location}</small>}
                            </div>
                          )}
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
      {sheet && <EventSheet {...sheet} onClose={() => setSheet(null)} onDone={(text) => { setSheet(null); setNote(text); load(); }} />}
    </div>
  );
}

const ZONE = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return 'UTC'; } };

/** Add an event, or change or delete one on your own calendar. */
function EventSheet({ event, day, onClose, onDone }) {
  const [form, setForm] = useState(() => formFor(event || null, day));
  const [where, setWhere] = useState(event ? { accountId: event.accountId, calendarId: event.calendarId } : null);
  const [options, setOptions] = useState(null);
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState('');
  const [sure, setSure] = useState(false);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  useEffect(() => {
    if (event) return;
    callApi('/api/calendar/calendars').then((r) => {
      if (!live.current) return;
      const accounts = r.ok ? (r.data.accounts || []).filter((a) => a.calendars.length) : [];
      setOptions(accounts);
      const a = accounts[0];
      if (a) setWhere({ accountId: a.id, calendarId: (a.calendars.find((c) => c.primary) || a.calendars[0]).id });
      else if (!r.ok) setErr(r.data?.error || 'Couldn’t load your calendars. Try again.');
    });
  }, [event]);

  const set = (k) => (e) => setForm((f) => ({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value }));
  const send = async (method, body, done) => {
    setBusy(true); setErr('');
    const r = await callApi('/api/calendar/events', { method, body });
    if (!live.current) return;
    setBusy(false);
    if (r.ok) onDone(done); else setErr(r.data?.error || 'Couldn’t save that. Try again.');
  };
  const save = (e) => {
    e.preventDefault();
    if (!where) { setErr('Pick a calendar first.'); return; }
    const body = { ...where, ...payloadOf(form, ZONE()) };
    if (event) send('PATCH', { ...body, eventId: event.id }, 'Event saved.'); else send('POST', body, 'Event added.');
  };
  const choose = (value) => { const [accountId, ...rest] = value.split('|'); setWhere({ accountId, calendarId: rest.join('|') }); };

  return (
    <div className="cal-scrim" onClick={onClose}>
      <form className="cal-sheet" role="dialog" aria-modal="true" aria-label={event ? 'Edit event' : 'Add event'} onClick={(e) => e.stopPropagation()} onSubmit={save}>
        <header><h2>{event ? 'Edit event' : 'Add event'}</h2><button type="button" onClick={onClose} aria-label="Close"><X weight="bold" aria-hidden="true" /></button></header>
        <label>Name<input value={form.title} onChange={set('title')} maxLength={300} required autoFocus /></label>
        <label className="cal-check"><input type="checkbox" checked={form.allDay} onChange={set('allDay')} />All day</label>
        {form.allDay ? (
          <div className="cal-pair">
            <label>First day<input type="date" value={form.startDay} onChange={set('startDay')} required /></label>
            <label>Last day<input type="date" value={form.endDay} min={form.startDay} onChange={set('endDay')} required /></label>
          </div>
        ) : (
          <div className="cal-pair">
            <label>Starts<input type="datetime-local" value={form.start} onChange={set('start')} required /></label>
            <label>Ends<input type="datetime-local" value={form.end} min={form.start} onChange={set('end')} required /></label>
          </div>
        )}
        <label>Where<input value={form.location} onChange={set('location')} maxLength={300} placeholder="Optional" /></label>
        {event ? (
          <p className="cal-which"><i style={{ background: colorOf(event.color) }} aria-hidden="true" />{event.calendar} · {event.account}</p>
        ) : (
          <label>Calendar
            <select value={where ? `${where.accountId}|${where.calendarId}` : ''} onChange={(e) => choose(e.target.value)} disabled={!options?.length}>
              {!options && <option>Loading…</option>}
              {options?.length === 0 && <option value="">No calendar you can add to</option>}
              {options?.map((a) => (
                <optgroup key={a.id} label={a.email}>
                  {a.calendars.map((c) => <option key={c.id} value={`${a.id}|${c.id}`}>{c.name}</option>)}
                </optgroup>
              ))}
            </select>
          </label>
        )}
        {err && <p className="cal-err" role="alert">{err}</p>}
        <footer>
          {event && (sure
            ? <><button type="button" className="cal-btn" onClick={() => setSure(false)}>Keep</button><button type="button" className="cal-btn is-danger" disabled={busy} onClick={() => send('DELETE', { ...where, eventId: event.id }, 'Event deleted.')}>Delete it</button></>
            : <button type="button" className="cal-btn" onClick={() => setSure(true)}><Trash weight="bold" aria-hidden="true" />Delete</button>)}
          <button type="submit" className="cal-btn is-primary" disabled={busy || !where}>{busy ? 'Saving…' : 'Save'}</button>
        </footer>
      </form>
    </div>
  );
}

function Empty({ title, children, action }) {
  return <div className="cal-empty"><h2>{title}</h2>{children ? <p>{children}</p> : null}{action}</div>;
}
