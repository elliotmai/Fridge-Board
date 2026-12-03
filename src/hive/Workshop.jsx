import { useMemo, useState } from 'react';
import { ArrowSquareOut, ArrowFatLineUp, CaretLeft, EyeSlash, Flask, Heart, Hammer, Lightbulb, Pause, PauseCircle, Play, RocketLaunch, Warning } from '@phosphor-icons/react';
import '@/styles/workshop.css';
import { ago } from './brainModel';
import { STATUS_LABEL, STATUS_LINE, counts, sections } from './workshopModel';
import { useWorkshop } from './workshopData';

/**
 * Workshop: Claude's side projects and ideas, which Claude logs through the
 * Hive Brain connector (workshop_post) as it has them, with no need to ask
 * first. Each has a status and a one-line pitch; you answer with a tap and
 * nothing else: Like, Not interested, or Make it real. Making a new app or a
 * big feature real still waits on that tap (Claude reads it back with
 * workshop_list). Also shown on the Hive TV (TV.jsx).
 */
const STATUS_ICON = { prototyping: Hammer, brainstorming: Lightbulb, parked: PauseCircle, shipped: RocketLaunch };
const TAPS = [
  { id: 'like', label: 'Like', Icon: Heart },
  { id: 'not_interested', label: 'Not interested', Icon: EyeSlash },
  { id: 'promote', label: 'Make it real', Icon: ArrowFatLineUp },
];

export function Workshop({ onHome, signedIn }) {
  const { items, loading, error, react, paused, pause } = useWorkshop(signedIn);
  return <WorkshopView onHome={onHome} items={items} loading={loading} error={error} react={react} paused={paused} pause={pause} />;
}

/** The tool itself, given its ideas (Workshop reads them live; screenshots and tests pass their own). */
export function WorkshopView({ onHome, items, loading, error, react, paused = false, pause }) {
  const [note, setNote] = useState('');
  const groups = useMemo(() => sections(items || []), [items]);
  const c = useMemo(() => counts(items || []), [items]);
  const now = Date.now();

  const flip = async (on) => {
    setNote('');
    try { await pause(on); } catch { setNote('That didn’t save. Try again.'); }
  };
  const tap = async (x, id) => {
    setNote('');
    try { await react(x.id, x.reaction === id ? null : id); } catch { setNote('That tap didn’t save. Try again.'); }
  };

  return (
    <div className="wk">
      <header className="wk-top">
        <button type="button" className="wk-home" onClick={onHome}><CaretLeft weight="bold" aria-hidden="true" />Hive</button>
        <h1><Flask weight="bold" aria-hidden="true" />Workshop</h1>
        {pause && (
          <button type="button" className="wk-pause" aria-pressed={paused} onClick={() => flip(!paused)}>
            {paused ? <Play weight="fill" aria-hidden="true" /> : <Pause weight="fill" aria-hidden="true" />}
            <span className="wk-pause-full">{paused ? 'Resume wake-ups' : 'Pause wake-ups'}</span><span className="wk-pause-short">{paused ? 'Resume' : 'Pause'}</span>
          </button>
        )}
      </header>
      <div className="wk-body">
        <div className="wk-page">
          <p className="wk-intro">Side projects and ideas Claude is working on between your asks. Claude adds them here on its own, a few times a day. Tap to say what you think; nothing new gets built for real until you tap Make it real.</p>

          {items && items.length > 0 && (
            <ul className="wk-stats" aria-label="Summary">
              <li><b>{c.prototyping}</b><span>prototyping</span></li>
              <li><b>{c.brainstorming}</b><span>brainstorming</span></li>
              <li><b>{c.parked}</b><span>parked</span></li>
              <li><b>{c.shipped}</b><span>shipped</span></li>
            </ul>
          )}

          {paused && <p className="wk-paused" role="status"><Pause weight="fill" aria-hidden="true" />Claude’s wake-ups are paused. Nothing new gets added until you resume.</p>}
          {note && <p className="wk-note" role="alert"><Warning weight="bold" aria-hidden="true" />{note}</p>}
          {error && !items && <p className="wk-note" role="alert"><Warning weight="bold" aria-hidden="true" />The workshop couldn’t load. It will try again in a moment.</p>}
          {loading && !items && !error && <p className="wk-quiet" role="status">Loading…</p>}
          {items && !items.length && (
            <div className="wk-empty">
              <h2>Nothing here yet</h2>
              <p>When Claude has a side project or an idea, it shows up here with its status and a one-line pitch.</p>
            </div>
          )}

          {groups.map((g) => (g.status === 'declined'
            ? (
              <details key={g.status} className="wk-group wk-declined">
                <summary><EyeSlash weight="bold" aria-hidden="true" />Not interested <em>{g.items.length}</em></summary>
                <ul className="wk-list">{g.items.map((x) => <Card key={x.id} x={x} now={now} onTap={tap} />)}</ul>
              </details>
            )
            : (
              <section key={g.status} className={`wk-group s-${g.status}`}>
                <h2>{STATUS_LABEL[g.status]} <em>{g.items.length}</em><small>{STATUS_LINE[g.status]}</small></h2>
                <ul className="wk-list">{g.items.map((x) => <Card key={x.id} x={x} now={now} onTap={tap} />)}</ul>
              </section>
            )))}
        </div>
      </div>
    </div>
  );
}

function Card({ x, now, onTap }) {
  const Icon = STATUS_ICON[x.status] || Lightbulb;
  const who = [x.by_whom, ago(x.updated_at, now)].filter(Boolean).join(' · ');
  return (
    <li className={`wk-card s-${x.status}${x.reaction ? ` r-${x.reaction}` : ''}`}>
      <div className="wk-head">
        <span className="wk-ico" aria-hidden="true"><Icon weight="bold" /></span>
        <div className="wk-title">
          <h3>{x.title}</h3>
          <p className="wk-meta"><span className="wk-chip">{STATUS_LABEL[x.status]}</span>{who}</p>
        </div>
        {x.link && <a className="wk-open" href={x.link} target="_blank" rel="noopener noreferrer" aria-label={`Open ${x.title}`}><ArrowSquareOut weight="bold" aria-hidden="true" /></a>}
      </div>
      {x.pitch && <p className="wk-pitch">{x.pitch}</p>}
      <div className="wk-taps" role="group" aria-label={`What you think of ${x.title}`}>
        {TAPS.map(({ id, label, Icon: T }) => (
          <button key={id} type="button" className={`t-${id}`} aria-pressed={x.reaction === id} onClick={() => onTap(x, id)}>
            <T weight={x.reaction === id ? 'fill' : 'bold'} aria-hidden="true" />{label}
          </button>
        ))}
      </div>
      {x.reaction === 'promote' && <p className="wk-ack">Claude will see this and come back with a plan.</p>}
    </li>
  );
}
