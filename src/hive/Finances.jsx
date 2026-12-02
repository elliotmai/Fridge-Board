import { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  AppleLogo, ArrowClockwise, ArrowsClockwise, CaretDown, CaretLeft, Check, EnvelopeSimple, Hourglass, PiggyBank, Plus, ShieldCheck,
  Trash, TrendUp, Warning, Wallet, X,
} from '@phosphor-icons/react';
import '@/styles/finances.css';
import { idToken } from './account';
import { CADENCE, byMonthly, groupFindings, monthly, money, runway, sumIdeas } from './financesModel';

/**
 * Finances: personal, built into Hive. Each person sees only their own
 * (netlify/functions/finances.mjs runs everything as them). Its first section
 * reads their own email accounts for recurring charges and ways to save; more
 * sections join the tabs later.
 *
 * The whole view sits in [data-private] (Hive.jsx), so usage tracking never
 * names what's tapped here.
 */
const TABS = [
  { id: 'recurring', name: 'Recurring' },
  { id: 'save', name: 'Save money' },
  { id: 'accounts', name: 'Email accounts' },
];

async function api(path, { method = 'GET', body } = {}) {
  const token = await idToken();
  if (!token) return { ok: false, status: 401, data: { error: 'Sign in to Hive first.' } };
  try {
    const res = await fetch(`/api/finances${path}`, {
      method,
      headers: { authorization: `Bearer ${token}`, ...(body ? { 'content-type': 'application/json' } : {}) },
      body: body ? JSON.stringify(body) : undefined,
    });
    return { ok: res.ok, status: res.status, data: await res.json().catch(() => ({})) };
  } catch {
    return { ok: false, status: 0, data: { error: 'Can’t reach Hive right now.' } };
  }
}

/** What Google's round trip left in the address (?finances=…), read once and cleared. */
function takeReturn() {
  const q = new URLSearchParams(window.location.search);
  const how = q.get('finances');
  if (!how) return null;
  const out = { how, why: q.get('why'), code: q.get('fcode'), state: q.get('fstate') };
  ['finances', 'why', 'fcode', 'fstate'].forEach((k) => q.delete(k));
  const rest = q.toString();
  window.history.replaceState(null, '', `${window.location.pathname}${rest ? `?${rest}` : ''}${window.location.hash}`);
  return out;
}
const RETURN = typeof window !== 'undefined' ? takeReturn() : null;

const when = (iso) => {
  if (!iso) return '';
  const d = new Date(iso.length === 10 ? `${iso}T12:00:00` : iso);
  return d.toLocaleDateString(undefined, { month: 'short', day: 'numeric', ...(d.getFullYear() !== new Date().getFullYear() ? { year: 'numeric' } : {}) });
};
const ago = (iso) => {
  const mins = Math.round((Date.now() - Date.parse(iso)) / 60000);
  if (mins < 2) return 'just now';
  if (mins < 60) return `${mins} minutes ago`;
  const h = Math.round(mins / 60);
  if (h < 36) return `${h} hour${h === 1 ? '' : 's'} ago`;
  return when(iso);
};

export function Finances({ onHome, signedIn }) {
  const [tab, setTab] = useState('recurring');
  const [state, setState] = useState({ loading: true });
  const [note, setNote] = useState(() => (RETURN?.how === 'canceled' ? { ok: false, text: 'Nothing connected: Google’s screen was closed.' }
    : RETURN?.how === 'error' ? { ok: false, text: RETURN.why || 'Couldn’t connect that account. Try again.' } : null));
  const [busy, setBusy] = useState(null);
  const live = useRef(true);
  useEffect(() => () => { live.current = false; }, []);

  const load = useCallback(async () => {
    const r = await api('');
    if (!live.current) return;
    setState(r.ok ? { loading: false, ...r.data } : { loading: false, error: r.data?.error || 'Finances couldn’t load. Try again.' });
  }, []);
  useEffect(() => { if (signedIn) load(); }, [signedIn, load]);

  // Back from Google: keep the account, with this person's own session.
  const finishing = useRef(RETURN?.how === 'finish' ? RETURN : null);
  useEffect(() => {
    const r = finishing.current;
    if (!signedIn || !r) return;
    finishing.current = null;
    api('/finish', { method: 'POST', body: { code: r.code, state: r.state } }).then((res) => {
      if (!live.current) return;
      setNote(res.ok ? { ok: true, text: `${res.data.email} is connected. Finances is reading it now.` } : { ok: false, text: res.data?.error || 'Couldn’t connect that account. Try again.' });
      load();
    });
  }, [signedIn, load]);

  const scanning = state.last?.status === 'running';
  // While a scan runs, look again every few seconds.
  useEffect(() => {
    if (!scanning) return undefined;
    const t = setInterval(load, 6000);
    return () => clearInterval(t);
  }, [scanning, load]);

  const accounts = state.accounts || [];
  useEffect(() => { if (!state.loading && !accounts.length && !state.error) setTab('accounts'); }, [state.loading, accounts.length, state.error]);

  const connect = async (hint) => {
    setBusy('connect');
    const r = await api('/connect', { method: 'POST', body: hint ? { hint } : {} });
    if (r.ok && r.data.url) { window.location.assign(r.data.url); return; }
    setBusy(null);
    setNote({ ok: false, text: r.data?.error || 'Couldn’t open Google. Try again.' });
  };
  const connectIcloud = async (email, password) => {
    setBusy('icloud');
    const r = await api('/icloud', { method: 'POST', body: { email, password } });
    setBusy(null);
    if (r.ok) setNote({ ok: true, text: `${r.data.email} is connected. Finances is reading it now.` });
    load();
    return r.ok ? null : (r.data?.error || 'Couldn’t connect iCloud Mail. Try again.');
  };
  const scan = async () => {
    setBusy('scan');
    const r = await api('/scan', { method: 'POST' });
    setBusy(null);
    if (!r.ok) setNote({ ok: false, text: r.data?.error || 'Couldn’t start the scan.' });
    load();
  };
  const remove = async (a) => {
    setBusy(`rm:${a.id}`);
    const r = await api(`/accounts/${a.id}`, { method: 'DELETE' });
    setBusy(null);
    setNote(r.ok ? { ok: true, text: a.provider === 'icloud' ? `${a.email} is disconnected. You can also delete Hive’s app-specific password at account.apple.com.` : `${a.email} is disconnected, and Google has been told to forget Hive’s access.` } : { ok: false, text: r.data?.error || 'Couldn’t remove it.' });
    load();
  };
  const mark = async (key, m) => {
    // Shown at once; the server catches up.
    setState((s) => ({ ...s, marks: [...(s.marks || []).filter((x) => x.key !== key), ...(m ? [{ key, mark: m, marked_at: new Date().toISOString() }] : [])] }));
    const r = await api('/marks', { method: 'POST', body: { key, mark: m } });
    if (!r.ok) { setNote({ ok: false, text: r.data?.error || 'Couldn’t save that.' }); load(); }
  };

  const found = useMemo(() => groupFindings(state.scan?.result, state.marks), [state.scan, state.marks]);

  return (
    <div className="fin">
      <header className="fin-top">
        <button type="button" className="fin-home" onClick={onHome}><CaretLeft weight="bold" aria-hidden="true" />Hive</button>
        <h1><Wallet weight="bold" aria-hidden="true" />Finances</h1>
        <nav className="fin-tabs" aria-label="Finances sections">
          {TABS.map((t) => (
            <button key={t.id} type="button" aria-current={tab === t.id ? 'page' : undefined} onClick={() => setTab(t.id)}>
              {t.name}
              {t.id === 'save' && found.ideas.length > 0 && <span className="fin-count">{found.ideas.length}</span>}
            </button>
          ))}
        </nav>
      </header>

      <main className="fin-body">
        <div className="fin-page">
          {note && (
            <div className={`fin-note ${note.ok ? 'is-ok' : 'is-bad'}`} role="status">
              {note.ok ? <Check weight="bold" aria-hidden="true" /> : <Warning weight="bold" aria-hidden="true" />}
              <span>{note.text}</span>
              <button type="button" onClick={() => setNote(null)} aria-label="Dismiss"><X weight="bold" aria-hidden="true" /></button>
            </div>
          )}
          {scanning && (
            <div className="fin-scanning" role="status">
              <ArrowsClockwise weight="bold" className="fin-spin" aria-hidden="true" />
              <div><b>Reading your email</b><span>Receipts, renewals and bills from the last 13 months. This usually takes 2 to 5 minutes; you can leave and come back.</span></div>
            </div>
          )}

          {!signedIn && <Empty title="Sign in to Hive to use Finances">It reads your own email, so it needs to know it’s you.</Empty>}
          {signedIn && state.loading && <Empty title="Loading…" />}
          {signedIn && state.error && <Empty title="Finances couldn’t load">{state.error}</Empty>}

          {signedIn && !state.loading && !state.error && tab === 'recurring' && (
            <Recurring found={found} scan={state.scan} hasAccounts={accounts.length > 0} scanning={scanning} onMark={mark} onAccounts={() => setTab('accounts')} />
          )}
          {signedIn && !state.loading && !state.error && tab === 'save' && (
            <Savings found={found} scan={state.scan} scanning={scanning} onMark={mark} onAccounts={() => setTab('accounts')} />
          )}
          {signedIn && !state.loading && !state.error && tab === 'accounts' && (
            <Accounts accounts={accounts} last={state.last} scan={state.scan} busy={busy} scanning={scanning}
              onConnect={connect} onConnectIcloud={connectIcloud} onScan={scan} onRemove={remove} />
          )}
        </div>
      </main>
    </div>
  );
}

function Empty({ title, children, action }) {
  return <div className="fin-empty"><h2>{title}</h2>{children ? <p>{children}</p> : null}{action}</div>;
}

/* ----------------------------------------------------------- Recurring -- */

function Recurring({ found, scan, hasAccounts, scanning, onMark, onAccounts }) {
  if (!scan) {
    return hasAccounts
      ? <Empty title={scanning ? 'Your first scan is running' : 'No scan yet'}>{scanning ? 'Your subscriptions and bills appear here when it finishes.' : 'Run a scan from Email accounts.'}</Empty>
      : <Empty title="Find what you pay for, again and again" action={<button type="button" className="fin-btn is-primary" onClick={onAccounts}><EnvelopeSimple weight="bold" aria-hidden="true" />Connect an email account</button>}>
          Finances reads the receipts, renewals and bills in your email and lists every subscription and recurring charge, with what each costs a month and when it next charges.
        </Empty>;
  }
  const { active, stopped } = found;
  const perMonth = active.reduce((n, r) => n + monthly(r), 0);
  const unknown = active.filter((r) => !monthly(r)).length;
  const strip = runway(active, new Date());
  return (
    <>
      <section className="fin-lede" aria-label="Summary">
        <p>
          About <b className="fin-num">{money(perMonth)}</b> a month leaves for <b>{active.length}</b> recurring charge{active.length === 1 ? '' : 's'}
          {perMonth > 0 && <>, or <b className="fin-num">{money(perMonth * 12)}</b> a year</>}.
        </p>
        {unknown > 0 && <small>{unknown} of them didn’t show an amount, so they aren’t in the total.</small>}
      </section>

      <Runway strip={strip} />

      {active.length > 0 ? (
        <ul className="fin-list" aria-label="Recurring charges">
          {active.sort(byMonthly).map((r) => <Charge key={r.key} r={r} onMark={onMark} />)}
        </ul>
      ) : <Empty title="Nothing recurring found">Nothing in your email looks like a subscription or a repeating bill.</Empty>}

      {stopped.length > 0 && (
        <details className="fin-stopped">
          <summary><CaretDown weight="bold" aria-hidden="true" />Canceled, ended or not recurring ({stopped.length})</summary>
          <ul className="fin-list is-quiet">
            {stopped.map((r) => <Charge key={r.key} r={r} onMark={onMark} />)}
          </ul>
        </details>
      )}
      <p className="fin-foot">From {scan.result?.accounts?.length || 0} email account{scan.result?.accounts?.length === 1 ? '' : 's'}, scanned {ago(scan.finished_at || scan.started_at)}. Finances can miss things and get amounts wrong: check before you cancel anything.</p>
    </>
  );
}

/** The next 30 days: when each charge lands, each mark as tall as what it costs. */
function Runway({ strip }) {
  if (!strip.charges.length) return null;
  const top = Math.max(...strip.charges.map((c) => c.amount || 0), 1);
  // Names only where there's room: the biggest charges first, none within a few days (a week on a phone) of another named one.
  const gap = typeof window !== 'undefined' && window.matchMedia?.('(max-width: 640px)').matches ? 7 : 4;
  const namedDays = [];
  const named = new Array(strip.charges.length).fill(false);
  strip.charges.map((c, i) => [c, i]).sort(([a], [b]) => (b.amount || 0) - (a.amount || 0)).forEach(([c, i]) => {
    if (namedDays.every((d) => Math.abs(d - c.day) >= gap)) { namedDays.push(c.day); named[i] = true; }
  });
  return (
    <section className="fin-runway" aria-labelledby="fin-runway-h">
      <h2 id="fin-runway-h">The next 30 days <span className="fin-num">{money(strip.total)}</span></h2>
      <div className="fin-track" role="list">
        {strip.weeks.map((w) => <span key={w.day} className="fin-week" style={{ '--x': `${(w.day / 30) * 100}%` }} aria-hidden="true">{w.label}</span>)}
        {strip.charges.map((c, i) => (
          <div key={`${c.key}-${c.day}`} role="listitem" className={`fin-drop ${c.trial ? 'is-trial' : ''}`}
            style={{ '--x': `${(c.day / 30) * 100}%`, '--h': `${18 + 82 * ((c.amount || top * 0.15) / top)}%` }}
            title={`${c.merchant}: ${c.amount != null ? money(c.amount, c.currency) : 'amount unknown'} on ${when(c.date)}`}>
            {named[i]
              ? <span className="fin-drop-label">{c.merchant}<b className="fin-num">{c.amount != null ? money(c.amount, c.currency) : '?'}</b></span>
              : <span className="sr-only">{c.merchant} {c.amount != null ? money(c.amount, c.currency) : ''}</span>}
          </div>
        ))}
      </div>
    </section>
  );
}

function Charge({ r, onMark }) {
  const [open, setOpen] = useState(false);
  const per = monthly(r);
  const stopped = r.markedAs || r.status === 'canceled' || r.status === 'ended';
  return (
    <li className={`fin-charge ${open ? 'is-open' : ''}`}>
      <button type="button" className="fin-charge-row" aria-expanded={open} onClick={() => setOpen(!open)}>
        <span className="fin-merchant">
          <b>{r.merchant}</b>
          <small>{[r.what, r.billed_through && `through ${r.billed_through}`].filter(Boolean).join(', ') || r.category}</small>
        </span>
        <span className="fin-flags">
          {r.stillCharging && <span className="fin-flag is-bad"><Warning weight="bold" aria-hidden="true" />Charged after you canceled</span>}
          {r.status === 'trial' && <span className="fin-flag is-trial"><Hourglass weight="bold" aria-hidden="true" />Trial{r.trial_ends ? ` ends ${when(r.trial_ends)}` : ''}</span>}
          {r.price_change && r.price_change.to > r.price_change.from && <span className="fin-flag is-bad"><TrendUp weight="bold" aria-hidden="true" />Up {money(r.price_change.to - r.price_change.from, r.currency)}</span>}
          {!stopped && r.next_charge && <span className="fin-when">Next {when(r.next_charge)}</span>}
          {stopped && <span className="fin-when">{r.markedAs === 'not_recurring' ? 'Not recurring' : r.markedAs === 'canceled' ? 'You canceled it' : r.status === 'ended' ? 'Ended' : 'Canceled'}</span>}
        </span>
        <span className="fin-amount">
          <b className="fin-num">{r.amount != null ? money(r.amount, r.currency) : '—'}</b>
          <small>{CADENCE[r.cadence]}{per && r.cadence !== 'monthly' ? `, ${money(per, r.currency)}/mo` : ''}</small>
        </span>
        <CaretDown weight="bold" className="fin-caret" aria-hidden="true" />
      </button>
      {open && (
        <div className="fin-detail">
          <dl>
            {r.last_charged && <><dt>Last charged</dt><dd>{when(r.last_charged)}</dd></>}
            {r.next_charge && <><dt>Next charge</dt><dd>{when(r.next_charge)}</dd></>}
            {r.price_change && <><dt>Price change</dt><dd>{money(r.price_change.from, r.currency)} to {money(r.price_change.to, r.currency)}{r.price_change.effective ? ` from ${when(r.price_change.effective)}` : ''}</dd></>}
            {r.account && <><dt>Emails go to</dt><dd>{r.account}</dd></>}
            {r.manage && <><dt>To change or cancel</dt><dd>{r.manage}</dd></>}
          </dl>
          <div className="fin-actions">
            {r.markedAs
              ? <button type="button" className="fin-btn" onClick={() => onMark(r.key, null)}><ArrowClockwise weight="bold" aria-hidden="true" />Undo</button>
              : <>
                  <button type="button" className="fin-btn" onClick={() => onMark(r.key, 'canceled')}><Check weight="bold" aria-hidden="true" />I canceled it</button>
                  <button type="button" className="fin-btn" onClick={() => onMark(r.key, 'not_recurring')}><X weight="bold" aria-hidden="true" />Not a recurring charge</button>
                </>}
          </div>
        </div>
      )}
    </li>
  );
}

/* --------------------------------------------------------- Save money -- */

function Savings({ found, scan, scanning, onMark, onAccounts }) {
  if (!scan) {
    return <Empty title={scanning ? 'Your first scan is running' : 'Nothing to suggest yet'} action={scanning ? null : <button type="button" className="fin-btn is-primary" onClick={onAccounts}><EnvelopeSimple weight="bold" aria-hidden="true" />Email accounts</button>}>
      Ways to save come from what Finances finds in your email: price rises, overlapping services, trials about to charge, and bills that crept up.
    </Empty>;
  }
  const { ideas, hiddenIdeas } = found;
  const total = sumIdeas(ideas);
  return (
    <>
      <section className="fin-lede is-save" aria-label="Summary">
        {ideas.length
          ? <p>{total > 0 ? <>You could keep about <b className="fin-num">{money(total)}</b> a month</> : <>Found <b>{ideas.length}</b> place{ideas.length === 1 ? '' : 's'} to look</>}{total > 0 ? <>, <b className="fin-num">{money(total * 12)}</b> a year.</> : '.'}</p>
          : <p>Nothing stands out right now.</p>}
        {ideas.length > 0 && total > 0 && <small>Estimates from your emails. Some may overlap.</small>}
      </section>
      {ideas.length > 0 && (
        <ol className="fin-ideas" aria-label="Ways to save">
          {ideas.map((i) => (
            <li key={i.key} className={`fin-idea k-${i.kind}`}>
              <PiggyBank weight="bold" aria-hidden="true" className="fin-idea-icon" />
              <div className="fin-idea-text">
                <h3>{i.title}</h3>
                <p>{i.detail}</p>
              </div>
              <div className="fin-idea-side">
                {i.monthly_savings != null && <b className="fin-num">{money(i.monthly_savings, i.currency)}<small>/mo</small></b>}
                <button type="button" className="fin-btn is-quiet" onClick={() => onMark(i.key, 'hidden')}><X weight="bold" aria-hidden="true" />Hide</button>
              </div>
            </li>
          ))}
        </ol>
      )}
      {hiddenIdeas.length > 0 && (
        <details className="fin-stopped">
          <summary><CaretDown weight="bold" aria-hidden="true" />Hidden ({hiddenIdeas.length})</summary>
          <ul className="fin-plain">
            {hiddenIdeas.map((i) => <li key={i.key}><span>{i.title}</span><button type="button" className="fin-btn is-quiet" onClick={() => onMark(i.key, null)}>Show again</button></li>)}
          </ul>
        </details>
      )}
    </>
  );
}

/* ----------------------------------------------------- Email accounts -- */

/** iCloud Mail: email plus an Apple app-specific password, checked with Apple before it is kept. */
function IcloudForm({ email: startEmail = '', busy, onSubmit, onClose }) {
  const [email, setEmail] = useState(startEmail);
  const [password, setPassword] = useState('');
  const [error, setError] = useState('');
  const submit = async (e) => {
    e.preventDefault();
    setError('');
    const err = await onSubmit(email.trim(), password);
    if (err) setError(err); else { setPassword(''); onClose(); }
  };
  return (
    <form className="fin-icloud" onSubmit={submit} data-private>
      <h3><AppleLogo weight="fill" aria-hidden="true" />Connect iCloud Mail</h3>
      <ol>
        <li>Go to <a href="https://account.apple.com" target="_blank" rel="noopener noreferrer">account.apple.com</a> and sign in.</li>
        <li>Open <b>Sign-In and Security</b>, then <b>App-Specific Passwords</b>.</li>
        <li>Make one called “Hive Finances” and paste it below.</li>
      </ol>
      <label>
        <span>iCloud email</span>
        <input type="email" inputMode="email" autoComplete="username" required value={email} onChange={(e) => setEmail(e.target.value)} placeholder="you@icloud.com" />
      </label>
      <label>
        <span>App-specific password</span>
        <input type="password" autoComplete="off" spellCheck={false} autoCapitalize="none" required value={password} onChange={(e) => setPassword(e.target.value)} placeholder="xxxx-xxxx-xxxx-xxxx" />
      </label>
      {error && <p className="fin-icloud-err" role="alert">{error}</p>}
      <p className="fin-icloud-note">It only lets Finances read mail. Your Apple ID password stays with Apple.</p>
      <div className="fin-acc-actions">
        <button type="submit" className="fin-btn is-primary" disabled={!!busy || !email || !password}>{busy === 'icloud' ? 'Checking with Apple…' : 'Connect'}</button>
        <button type="button" className="fin-btn is-quiet" onClick={onClose}>Cancel</button>
      </div>
    </form>
  );
}

function Accounts({ accounts, last, scan, busy, scanning, onConnect, onConnectIcloud, onScan, onRemove }) {
  const [confirm, setConfirm] = useState(null);
  const [icloud, setIcloud] = useState(null); // null, or the email to start the form with
  return (
    <>
      <section className="fin-acc-head">
        <h2>Email accounts</h2>
        <p>Connect each Gmail or iCloud Mail account where receipts and bills arrive. Finances reads them, never changes or sends anything.</p>
      </section>
      {accounts.length > 0 && (
        <ul className="fin-accounts">
          {accounts.map((a) => (
            <li key={a.id}>
              <EnvelopeSimple weight="bold" aria-hidden="true" />
              <div>
                <b>{a.email}</b>
                <small className={a.status === 'reconnect' || a.last_error ? 'is-bad' : ''}>{a.last_error || (a.status === 'reconnect' ? 'It stopped working. Connect it again.' : '') || `${a.provider === 'icloud' ? 'iCloud Mail' : 'Gmail'}, connected ${when(a.created_at)}`}</small>
              </div>
              {a.status === 'reconnect' && <button type="button" className="fin-btn" disabled={!!busy} onClick={() => (a.provider === 'icloud' ? setIcloud(a.email) : onConnect(a.email))}>Reconnect</button>}
              {confirm === a.id
                ? <span className="fin-confirm">
                    <button type="button" className="fin-btn is-danger" disabled={!!busy} onClick={() => { setConfirm(null); onRemove(a); }}>Remove</button>
                    <button type="button" className="fin-btn is-quiet" onClick={() => setConfirm(null)}>Keep</button>
                  </span>
                : <button type="button" className="fin-btn is-quiet" aria-label={`Remove ${a.email}`} onClick={() => setConfirm(a.id)}><Trash weight="bold" aria-hidden="true" /></button>}
            </li>
          ))}
        </ul>
      )}
      {icloud !== null && <IcloudForm key={icloud} email={icloud} busy={busy} onSubmit={onConnectIcloud} onClose={() => setIcloud(null)} />}
      <div className="fin-acc-actions">
        <button type="button" className="fin-btn is-primary" disabled={!!busy} onClick={() => onConnect()}>
          <Plus weight="bold" aria-hidden="true" />{busy === 'connect' ? 'Opening Google…' : accounts.length ? 'Add a Gmail account' : 'Connect Gmail'}
        </button>
        {icloud === null && (
          <button type="button" className="fin-btn" disabled={!!busy} onClick={() => setIcloud('')}>
            <AppleLogo weight="fill" aria-hidden="true" />Add iCloud Mail
          </button>
        )}
        {accounts.length > 0 && (
          <button type="button" className="fin-btn" disabled={!!busy || scanning} onClick={onScan}>
            <ArrowsClockwise weight="bold" aria-hidden="true" />{scanning ? 'Scanning…' : busy === 'scan' ? 'Starting…' : 'Scan now'}
          </button>
        )}
      </div>
      {last && !scanning && (
        <p className="fin-foot">
          {last.status === 'failed' ? <span className="is-bad">The last scan didn’t finish: {last.error || 'try again'}. </span> : null}
          {scan ? `Last full scan ${ago(scan.finished_at || scan.started_at)}, ${scan.emails_read} emails looked at. ` : ''}Finances scans again by itself every Monday.
        </p>
      )}
      <aside className="fin-privacy">
        <ShieldCheck weight="bold" aria-hidden="true" />
        <p>Only you see Finances. It looks at receipts, renewals and bills from the last 13 months, and keeps what it found (names, amounts, dates), never the emails themselves. Removing a Gmail account tells Google to cancel Hive’s access; for iCloud, also delete the app-specific password at account.apple.com.</p>
      </aside>
    </>
  );
}
