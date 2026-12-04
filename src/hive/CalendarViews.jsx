import { useEffect, useMemo, useRef, useState } from 'react';
import { MapPin, Warning } from '@phosphor-icons/react';
import { iso } from '@/lib/dates';
import { HOUR_END, HOUR_START, colorOf, groupByDay, layoutDay, minLabel, shifted, snap, spanLabel, timeLabel } from './calendarModel';

/*
 * The Calendar's four ways of looking: a time grid (day and week), a month,
 * and an agenda. Events on your own accounts can be dragged to a new time or
 * day, and resized from their bottom edge, in the time grid.
 */

const PX = 52; // pixels per hour in the time grid
const DRAG_FROM = 5; // pixels the pointer must travel before a press becomes a drag
const HOLD = 320; // ms a finger must rest before it drags (so scrolling still scrolls)

const dayName = (d, o) => d.toLocaleDateString(undefined, o);
const editable = (e) => e.mine && e.canWrite;

/** Who an event belongs to, when it is not you. */
const ownerTag = (e) => (e.mine ? '' : e.owner);

/* ------------------------------------------------------------------ */
/* Time grid: day and week                                             */
/* ------------------------------------------------------------------ */

export function TimeGrid({ days, events, conflicts, today, onOpen, onCreate, onMove, narrow }) {
  const scroller = useRef(null);
  const colsRef = useRef(null);
  const [now, setNow] = useState(() => new Date());
  const [drag, setDrag] = useState(null); // { key, kind, dMin, dDays }
  useEffect(() => { const t = setInterval(() => setNow(new Date()), 60000); return () => clearInterval(t); }, []);

  const grouped = useMemo(() => groupByDay(events, days), [events, days]);
  const [h0, h1] = useMemo(() => {
    let lo = HOUR_START + 1, hi = 21;
    for (const e of events) {
      if (e.allDay) continue;
      lo = Math.min(lo, new Date(e.start).getHours());
      hi = Math.max(hi, new Date(e.end).getHours() + 1);
    }
    return [Math.max(0, lo), Math.min(24, Math.max(hi, HOUR_END - 2))];
  }, [events]);
  const hours = Array.from({ length: h1 - h0 }, (_, i) => h0 + i);
  const height = (h1 - h0) * PX;
  const hasAllDay = grouped.some((d) => d.events.some((e) => e.allDay));
  const firstKey = iso(days[0]);

  // Open on the morning, or an hour before now when looking at today.
  useEffect(() => {
    const el = scroller.current;
    if (!el) return;
    const showsToday = days.some((d) => iso(d) === today);
    const target = showsToday ? Math.max(0, now.getHours() - 1 - h0) : Math.max(0, 7 - h0);
    el.scrollTop = target * PX;
    // Run when the range changes, not each minute.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstKey, days.length]);

  // On a phone's week, start with today's column in view.
  useEffect(() => {
    const el = scroller.current;
    if (!el || !narrow || days.length < 2) return;
    const i = days.findIndex((d) => iso(d) === today);
    el.scrollLeft = i > 0 ? Math.max(0, (i - 1)) * el.querySelector('.cal-col')?.getBoundingClientRect().width || 0 : 0;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [firstKey, narrow]);

  const startDrag = (ev, item, kind) => {
    if (!editable(item.event) || ev.button > 0) return;
    ev.stopPropagation();
    const el = ev.currentTarget;
    const x0 = ev.clientX, y0 = ev.clientY;
    const touch = ev.pointerType === 'touch' || ev.pointerType === 'pen';
    let armed = !touch;
    let moved = false;
    let last = null;
    const cols = colsRef.current?.getBoundingClientRect();
    const colW = cols ? cols.width / days.length : 0;
    const hold = touch ? setTimeout(() => { armed = true; el.setPointerCapture?.(ev.pointerId); navigator.vibrate?.(8); }, HOLD) : null;
    if (!touch) el.setPointerCapture?.(ev.pointerId);
    const move = (m) => {
      const dx = m.clientX - x0, dy = m.clientY - y0;
      if (!armed) { if (Math.abs(dx) + Math.abs(dy) > DRAG_FROM) { clearTimeout(hold); cleanup(); } return; }
      if (!moved && Math.abs(dx) + Math.abs(dy) < DRAG_FROM) return;
      moved = true;
      m.preventDefault?.();
      const dMin = snap((dy / PX) * 60);
      const dDays = kind === 'move' && days.length > 1 && colW ? Math.round(dx / colW) : 0;
      last = { dMin, dDays };
      setDrag({ key: item.event.key, kind, ...last });
    };
    const up = () => {
      clearTimeout(hold);
      cleanup();
      setDrag(null);
      if (!moved || !last) { onOpen(item.event); return; }
      if (last.dMin || last.dDays) onMove(item.event, kind === 'resize' ? shifted(item.event, { dMin: last.dMin, resize: true }) : shifted(item.event, last));
    };
    const cleanup = () => { window.removeEventListener('pointermove', move); window.removeEventListener('pointerup', up); window.removeEventListener('pointercancel', cancel); };
    const cancel = () => { clearTimeout(hold); cleanup(); setDrag(null); };
    window.addEventListener('pointermove', move, { passive: false });
    window.addEventListener('pointerup', up);
    window.addEventListener('pointercancel', cancel);
  };

  const clickSlot = (e, d) => {
    if (e.target !== e.currentTarget) return;
    const r = e.currentTarget.getBoundingClientRect();
    const min = Math.floor(((e.clientY - r.top) / PX) * 2) * 30 + h0 * 60;
    onCreate(d, min);
  };

  const nowMin = now.getHours() * 60 + now.getMinutes();
  const showNow = days.some((d) => iso(d) === today) && nowMin >= h0 * 60 && nowMin <= h1 * 60;

  return (
    <div className={`cal-grid${narrow && days.length > 1 ? ' is-scroll' : ''}`} ref={scroller} style={{ '--cols': days.length }}>
      <div className="cal-gridhead">
        <div className="cal-gutter" />
        <div className="cal-heads">
          {days.map((d) => (
            <div key={iso(d)} className={`cal-head${iso(d) === today ? ' is-today' : ''}`}>
              <span>{dayName(d, { weekday: 'short' })}</span><b>{d.getDate()}</b>
            </div>
          ))}
        </div>
      </div>
      {hasAllDay && (
        <div className="cal-allday">
          <div className="cal-gutter"><small>All day</small></div>
          <div className="cal-cols">
            {grouped.map((d) => (
              <div key={d.key} className="cal-allcol">
                {d.events.filter((e) => e.allDay).map((e) => (
                  <button key={`${e.key}:${d.key}`} type="button" className="cal-chip" style={{ '--ev': colorOf(e.color) }} onClick={() => onOpen(e)}>
                    <span className="cal-title">{e.title}</span>{ownerTag(e) && <em>{ownerTag(e)}</em>}
                  </button>
                ))}
              </div>
            ))}
          </div>
        </div>
      )}
      <div className="cal-scroll">
        <div className="cal-body-grid" style={{ height }}>
          <div className="cal-gutter">
            {hours.map((h, i) => <span key={h} style={{ top: i * PX }}>{i === 0 ? '' : minLabel(h * 60)}</span>)}
          </div>
          <div className="cal-cols" ref={colsRef}>
            {hours.map((h, i) => <i key={h} className="cal-line" style={{ top: i * PX }} />)}
            {grouped.map((d) => {
              const placed = layoutDay(d.events, d.date);
              return (
                <div key={d.key} className={`cal-col${d.key === today ? ' is-today' : ''}`} onClick={(e) => clickSlot(e, d.date)}>
                  {placed.map((p) => {
                    const e = p.event;
                    const dragging = drag?.key === e.key;
                    const dy = dragging ? (drag.kind === 'resize' ? 0 : (drag.dMin / 60) * PX) : 0;
                    const dh = dragging && drag.kind === 'resize' ? (drag.dMin / 60) * PX : 0;
                    const dx = dragging ? drag.dDays * 100 : 0;
                    const top = ((p.top - h0 * 60) / 60) * PX;
                    const h = Math.max(20, (p.height / 60) * PX - 2);
                    const clash = conflicts.has(e.key);
                    return (
                      <div
                        key={e.key}
                        className={`cal-block${editable(e) ? ' is-mine' : ''}${dragging ? ' is-drag' : ''}${clash ? ' is-clash' : ''}${h < 38 ? ' is-short' : ''}`}
                        style={{ '--ev': colorOf(e.color), top: top + dy, height: Math.max(20, h + dh), left: `${(p.col / p.cols) * 100}%`, width: `calc(${100 / p.cols}% - 3px)`, transform: dx ? `translateX(${dx}%)` : undefined }}
                        onPointerDown={(ev) => startDrag(ev, p, 'move')}
                        onClick={(ev) => { ev.stopPropagation(); if (!editable(e)) onOpen(e); }}
                        role="button"
                        tabIndex={0}
                        aria-label={`${e.title}, ${spanLabel(e)}${ownerTag(e) ? `, ${ownerTag(e)}` : ''}${clash ? ', overlaps another event' : ''}`}
                        onKeyDown={(ev) => { if (ev.key === 'Enter' || ev.key === ' ') { ev.preventDefault(); onOpen(e); } }}
                      >
                        <span className="cal-title">{clash && <Warning weight="fill" aria-label="Overlaps another event" />}{e.title}</span>
                        <time>{dragging ? minLabel(((new Date(e.start).getHours() * 60 + new Date(e.start).getMinutes()) + (drag.kind === 'resize' ? 0 : drag.dMin)) % 1440) : spanLabel(e)}{ownerTag(e) ? ` · ${ownerTag(e)}` : ''}</time>
                        {h >= 62 && e.location && <small><MapPin weight="bold" aria-hidden="true" />{e.location}</small>}
                        {editable(e) && <i className="cal-grip" onPointerDown={(ev) => startDrag(ev, p, 'resize')} aria-hidden="true" />}
                      </div>
                    );
                  })}
                  {d.key === today && showNow && <b className="cal-now" style={{ top: ((nowMin - h0 * 60) / 60) * PX }} aria-hidden="true" />}
                </div>
              );
            })}
          </div>
        </div>
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Month                                                               */
/* ------------------------------------------------------------------ */

export function MonthGrid({ days, events, anchor, today, onOpen, onDay }) {
  const grouped = useMemo(() => groupByDay(events, days), [events, days]);
  const heads = days.slice(0, 7);
  return (
    <div className="cal-month">
      <div className="cal-mhead">{heads.map((d) => <span key={iso(d)}>{dayName(d, { weekday: 'short' })}</span>)}</div>
      <div className="cal-mcells" style={{ '--rows': days.length / 7 }}>
        {grouped.map((d) => {
          const out = d.date.getMonth() !== anchor.getMonth();
          const shown = d.events.slice(0, 3);
          return (
            <div key={d.key} className={`cal-cell${d.key === today ? ' is-today' : ''}${out ? ' is-out' : ''}`}>
              <button type="button" className="cal-cellnum" onClick={() => onDay(d.date)} aria-label={`${dayName(d.date, { weekday: 'long', month: 'long', day: 'numeric' })}, ${d.events.length} events`}>{d.date.getDate()}</button>
              {shown.map((e) => (
                <button key={`${e.key}:${d.key}`} type="button" className={`cal-pill${e.allDay ? ' is-allday' : ''}`} style={{ '--ev': colorOf(e.color) }} onClick={() => onOpen(e)}>
                  {!e.allDay && <time>{timeLabel(e).replace(' ', '').toLowerCase()}</time>}<span>{e.title}</span>
                </button>
              ))}
              {d.events.length > shown.length && <button type="button" className="cal-more" onClick={() => onDay(d.date)}>+{d.events.length - shown.length} more</button>}
              {d.events.length > 0 && <span className="cal-dots" aria-hidden="true">{[...new Set(d.events.map((e) => e.color))].slice(0, 4).map((c) => <i key={c} style={{ background: colorOf(c) }} />)}</span>}
            </div>
          );
        })}
      </div>
    </div>
  );
}

/* ------------------------------------------------------------------ */
/* Agenda                                                              */
/* ------------------------------------------------------------------ */

export function Agenda({ days, events, conflicts, today, onOpen }) {
  const grouped = useMemo(() => groupByDay(events, days).filter((d) => d.events.length || d.key === today), [events, days, today]);
  if (!grouped.length) return <p className="cal-quiet">Nothing coming up in this stretch.</p>;
  return (
    <ol className="cal-agenda">
      {grouped.map((d) => (
        <li key={d.key} className={d.key === today ? 'is-today' : ''}>
          <h2><b>{d.date.getDate()}</b><span>{d.key === today ? 'Today' : dayName(d.date, { weekday: 'long' })}<small>{dayName(d.date, { month: 'long' })}</small></span></h2>
          <ul>
            {d.events.length === 0 && <li className="cal-quiet">Nothing planned.</li>}
            {d.events.map((e) => {
              return (
                <li key={`${e.key}:${d.key}`} style={{ '--ev': colorOf(e.color) }} className={conflicts.has(e.key) ? 'is-clash' : ''}>
                  <button type="button" className="cal-arow" onClick={() => onOpen(e)}>
                    <time>{e.allDay ? 'All day' : timeLabel(e)}</time>
                    <span className="cal-title">{e.title}</span>
                    <small>{[e.location, ownerTag(e)].filter(Boolean).join(' · ')}</small>
                  </button>
                </li>
              );
            })}
          </ul>
        </li>
      ))}
    </ol>
  );
}
