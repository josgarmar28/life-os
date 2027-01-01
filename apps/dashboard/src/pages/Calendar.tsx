// Calendario mensual: solo los planes puntuales que él cuenta (comidas y cenas con gente, citas, viajes…),
// sin la rutina diaria. Cada plan también sale en la agenda del día y en Hoy. Se crean y se editan aquí, o Claude
// los apunta por el conector cuando se lo pides en el chat (lifeos_set_event).
import { useEffect, useState } from 'react';
import { addDays, localDate } from '@shared/stats.ts';
import {
  addMonths, EVENT_KIND_LABEL, EVENT_KINDS, eventPayload, eventsBetween, hhmm, lastDayOfMonth, marksOn, monthGrid, monthOf, monthStart, timeLabel, validateEventInput,
  type CalendarMark, type EventInput, type EventKind, type EventRow,
} from '@shared/events.ts';
import { useStructure } from '../data';
import { Link, navigate } from '../router';
import { explainError, rpc } from '../supabase';
import { shortDate, usePlans } from '../plans';
import { SectionNav } from '../components/SectionNav';
import { Icon } from '../components/Icon';
import { Empty } from '../components/Empty';

const DOW = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];
const monthTitle = (month: string) => shortDate(monthStart(month), { month: 'long', year: 'numeric' });
const dayTitle = (d: string) => shortDate(d, { weekday: 'long', day: 'numeric', month: 'long' });
const span = (e: Pick<EventRow, 'date_from' | 'date_to'>) => e.date_from === e.date_to
  ? shortDate(e.date_from, { weekday: 'short', day: 'numeric', month: 'short' })
  : `${shortDate(e.date_from, { day: 'numeric', month: 'short' })} – ${shortDate(e.date_to, { day: 'numeric', month: 'short' })}`;

const markClass = (m: CalendarMark) => (m.kind === 'event' ? `mk ev-${m.eventKind}` : m.kind === 'trip' ? 'mk trip' : 'mk tele');

// ---------------------------------------------------------------------------
// Mes
// ---------------------------------------------------------------------------

export function CalendarPage({ month: requested, selected: initialDay }: { month?: string; selected?: string }) {
  const s = useStructure();
  const p = usePlans();
  const today = localDate(new Date(), s.timezone);
  const month = requested ?? monthOf(today);
  const grid = monthGrid(month, p.events, p.trips, p.weeks);
  const [sel, setSel] = useState<string>(() => initialDay && monthOf(initialDay) === month ? initialDay : monthOf(today) === month ? today : monthStart(month));
  // Al cambiar de mes se elige el día 1 (o hoy si es el mes actual).
  useEffect(() => { setSel((cur) => monthOf(cur) === month ? cur : monthOf(today) === month ? today : monthStart(month)); }, [month, today]);

  const selMarks = marksOn(sel, p.events, p.trips, p.weeks);
  const selEvents = p.events.filter((e) => e.status !== 'cancelled' && e.date_from <= sel && e.date_to >= sel);
  const selTrips = p.trips.filter((t) => t.status !== 'cancelled' && t.date_from <= sel && t.date_to >= sel);
  const inMonth = eventsBetween(p.events, monthStart(month), lastDayOfMonth(month));
  const hasTele = selMarks.some((m) => m.kind === 'telework');

  return (
    <main>
      <SectionNav section="plan" />
      <header className="page-head">
        <h1>Calendario</h1>
        <div className="row gap week-nav">
          <Link to={`/calendario/${addMonths(month, -1)}`} className="btn small ghost" aria-label="Mes anterior"><Icon name="chevron-left" size={18} /></Link>
          <span className="grow center cap">{monthTitle(month)}</span>
          <Link to={`/calendario/${addMonths(month, 1)}`} className="btn small ghost" aria-label="Mes siguiente"><Icon name="chevron-right" size={18} /></Link>
        </div>
      </header>
      {p.error ? <p className="error">{p.error}</p> : null}

      <section className="card cal" aria-label={`Calendario de ${monthTitle(month)}`}>
        <div className="cal-head" aria-hidden="true">{DOW.map((d) => <span key={d}>{d}</span>)}</div>
        {grid.map((week) => (
          <div className="cal-week" key={week[0].date}>
            {week.map((d) => (
              <button
                key={d.date} type="button"
                className={`cal-day${d.inMonth ? '' : ' out'}${d.date === today ? ' today' : ''}${d.date === sel ? ' on' : ''}`}
                aria-pressed={d.date === sel} aria-current={d.date === today ? 'date' : undefined}
                aria-label={`${dayTitle(d.date)}${d.marks.length ? `: ${d.marks.map((m) => m.kind === 'telework' ? 'teletrabajo' : m.title).join(', ')}` : ''}`}
                onClick={() => { if (!d.inMonth) navigate(`/calendario/${monthOf(d.date)}?d=${d.date}`); else setSel(d.date); }}
              >
                <span className="cal-num">{Number(d.date.slice(8))}</span>
                <span className="cal-marks" aria-hidden="true">
                  {d.marks.filter((m) => m.kind !== 'telework').slice(0, 3).map((m, i) => <i key={i} className={markClass(m)} />)}
                  {d.marks.length > 3 ? <i className="mk more" /> : null}
                  {d.marks.some((m) => m.kind === 'telework') ? <i className="mk tele" /> : null}
                </span>
              </button>
            ))}
          </div>
        ))}
        <ul className="cal-legend muted small">
          {EVENT_KINDS.filter((k) => k !== 'otro').map((k) => <li key={k}><i className={`mk ev-${k}`} />{EVENT_KIND_LABEL[k]}</li>)}
          <li><i className="mk ev-otro" />Otro</li>
          <li><i className="mk trip" />Viaje</li>
          <li><i className="mk tele" />Teletrabajo elegido</li>
        </ul>
      </section>

      <div className="row gap cal-sel">
        <h2 className="cap grow">{dayTitle(sel)}</h2>
        <Link to={`/calendario/nuevo?fecha=${sel}`} className="btn small primary"><Icon name="plus" size={16} />Añadir plan</Link>
      </div>
      <section className="card" aria-label="Planes del día">
        {selTrips.map((t) => (
          <Link key={t.id} to={`/viaje/${t.id}`} className="cal-item">
            <span className="cal-item-ico trip"><Icon name="plane" size={16} /></span>
            <span className="grow"><strong>{t.kind === 'espana' ? 'Viaje a España' : 'Viene ella'}</strong><span className="muted small block">{span(t)}</span></span>
            <Icon name="chevron-right" size={16} />
          </Link>
        ))}
        {selEvents.map((e) => <EventItem key={e.id} e={e} />)}
        {hasTele ? <p className="muted small">Teletrabajo este día.</p> : null}
        {!selTrips.length && !selEvents.length && !hasTele ? <p className="muted">Nada apuntado este día.</p> : null}
      </section>

      <h2 className="cap">Planes de {monthTitle(month)}</h2>
      {inMonth.length ? (
        <section className="card">
          <ul className="list">
            {inMonth.map((e) => (
              <li key={e.id}>
                <button type="button" className="link cal-jump" onClick={() => setSel(e.date_from < monthStart(month) ? monthStart(month) : e.date_from)}>
                  <span className="grow"><strong>{e.title}</strong><span className="muted small block">{span(e)}{timeLabel(e) ? ` · ${timeLabel(e)}` : ''}</span></span>
                </button>
              </li>
            ))}
          </ul>
        </section>
      ) : (
        <Empty icon="calendar" title="Sin planes este mes."><p>Cuéntaselos a Claude en el chat o añádelos aquí; saldrán también en la agenda y en Hoy.</p></Empty>
      )}
    </main>
  );
}

function EventItem({ e }: { e: EventRow }) {
  return (
    <Link to={`/calendario/plan/${e.id}/editar`} className="cal-item" aria-label={`Editar ${e.title}`}>
      <span className={`cal-item-ico ev-${e.kind}`}><Icon name={e.kind === 'comida' ? 'utensils' : e.kind === 'trabajo' ? 'briefcase' : 'calendar-days'} size={16} /></span>
      <span className="grow">
        <strong>{e.title}</strong>
        <span className="muted small block">
          {timeLabel(e) ?? (e.date_from === e.date_to ? 'Todo el día' : span(e))} · {EVENT_KIND_LABEL[e.kind]}{e.place ? ` · ${e.place}` : ''}
        </span>
        {e.note ? <span className="muted small block">{e.note}</span> : null}
      </span>
      <Icon name="chevron-right" size={16} />
    </Link>
  );
}

// ---------------------------------------------------------------------------
// Crear y editar
// ---------------------------------------------------------------------------

export function EventForm({ id, search }: { id?: string; search?: string }) {
  const s = useStructure();
  const p = usePlans();
  const today = localDate(new Date(), s.timezone);
  const editing = id ? p.events.find((e) => e.id === id) ?? null : null;
  const fecha = new URLSearchParams(search ?? '').get('fecha');
  const startDate = fecha && /^\d{4}-\d{2}-\d{2}$/.test(fecha) ? fecha : today;
  const fromRow = (e: EventRow): EventInput => ({
    title: e.title, kind: e.kind, date_from: e.date_from, date_to: e.date_to, start_time: hhmm(e.start_time) ?? '', end_time: hhmm(e.end_time) ?? '', place: e.place, note: e.note,
  });
  const [input, setInput] = useState<EventInput>(() => editing ? fromRow(editing) : {
    title: '', kind: 'comida', date_from: startDate, date_to: startDate, start_time: '', end_time: '', place: '', note: '',
  });
  const [loaded, setLoaded] = useState(Boolean(editing));
  const [busy, setBusy] = useState(false);
  const [confirm, setConfirm] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reqId] = useState(() => crypto.randomUUID());
  // Con la edición cargada tarde (el teléfono abre sin red), se rellena cuando llega.
  useEffect(() => {
    if (editing && !loaded) { setInput(fromRow(editing)); setLoaded(true); }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editing?.id]);

  const set = (patch: Partial<EventInput>) => setInput((cur) => ({ ...cur, ...patch }));
  const multi = input.date_to > input.date_from;
  const errors = validateEventInput({ ...input, start_time: input.start_time || null, end_time: input.end_time || null });
  const back = `/calendario/${monthOf(input.date_from || today)}?d=${input.date_from || today}`;

  async function run(fn: () => Promise<unknown>, to: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await p.reload();
      navigate(to, true);
    } catch (e) {
      setError(explainError(e));
    } finally {
      setBusy(false);
    }
  }

  if (id && !editing) {
    return <main><header className="page-head"><h1>Plan</h1></header><p>{p.loading ? 'Cargando…' : 'No encuentro ese plan.'}</p><Link to="/calendario">Volver al calendario</Link></main>;
  }
  if (editing && editing.status !== 'planned') {
    return <main><header className="page-head"><h1>Plan</h1></header><p>Este plan está cancelado.</p><Link to="/calendario">Volver al calendario</Link></main>;
  }

  return (
    <main>
      <header className="page-head"><h1>{editing ? 'Editar plan' : 'Nuevo plan'}</h1><p className="muted">Sale en el calendario, en la agenda del día y en Hoy.</p></header>
      <section className="card">
        <div className="stack">
          <label>Qué es<input value={input.title} maxLength={120} placeholder="Cena con Pablo" onChange={(e) => set({ title: e.target.value })} /></label>
          <div><span className="label">Tipo</span>
            <div className="chips" role="group" aria-label="Tipo de plan">
              {EVENT_KINDS.map((k: EventKind) => (
                <button key={k} type="button" className={input.kind === k ? 'chip on' : 'chip'} aria-pressed={input.kind === k} onClick={() => set({ kind: k })}>{EVENT_KIND_LABEL[k]}</button>
              ))}
            </div>
          </div>
          <div className="row gap">
            <label className="grow">Día<input type="date" value={input.date_from} onChange={(e) => set({ date_from: e.target.value, date_to: input.date_to < e.target.value ? e.target.value : input.date_to })} /></label>
            <label className="grow">Hasta (si dura varios días)<input type="date" value={input.date_to} min={input.date_from} onChange={(e) => set({ date_to: e.target.value, ...(e.target.value > input.date_from ? { start_time: '', end_time: '' } : {}) })} /></label>
          </div>
          {!multi ? (
            <div className="row gap">
              <label className="grow">Hora de inicio<input type="time" value={input.start_time ?? ''} onChange={(e) => set({ start_time: e.target.value, ...(e.target.value ? {} : { end_time: '' }) })} /></label>
              <label className="grow">Hora de fin<input type="time" value={input.end_time ?? ''} disabled={!input.start_time} onChange={(e) => set({ end_time: e.target.value })} /></label>
            </div>
          ) : <p className="muted small">Un plan de varios días ocupa el día entero; la hora solo vale para planes de un día.</p>}
          <label>Lugar (opcional)<input value={input.place ?? ''} maxLength={120} onChange={(e) => set({ place: e.target.value })} /></label>
          <label>Nota (opcional)<input value={input.note ?? ''} maxLength={500} onChange={(e) => set({ note: e.target.value })} /></label>
          <p className="muted small">Los viajes a España se preparan en Plan › Viaje, y la rutina diaria vive en el horario.</p>
        </div>
      </section>
      {error ? <p className="error">{error}</p> : errors.length && input.title ? <p className="muted small">{errors[0]}</p> : null}
      <div className="row gap">
        <button className="btn primary grow" disabled={busy || errors.length > 0}
          onClick={() => void run(async () => {
            const payload = eventPayload({ ...input, start_time: input.start_time || null, end_time: input.end_time || null });
            await rpc('save_event', { p_event: payload, p_request_id: reqId, p_id: editing?.id ?? null });
          }, back)}>
          {busy ? 'Guardando…' : editing ? 'Guardar cambios' : 'Guardar plan'}
        </button>
        <Link to={editing ? back : '/calendario'} className="btn ghost">Cancelar</Link>
      </div>
      {editing ? (
        <section className="card" aria-label="Cancelar el plan">
          {!confirm ? <button className="btn danger wide" onClick={() => setConfirm(true)}>Cancelar este plan</button> : (
            <div className="stack">
              <p>¿Cancelar «{editing.title}»? Dejará de salir en el calendario y en la agenda.</p>
              <div className="row gap">
                <button className="btn danger grow" disabled={busy} onClick={() => void run(() => rpc('cancel_event', { p_id: editing.id }), back)}>Sí, cancelar el plan</button>
                <button className="btn ghost" onClick={() => setConfirm(false)}>No</button>
              </div>
            </div>
          )}
        </section>
      ) : null}
    </main>
  );
}

// ---------------------------------------------------------------------------
// Tarjeta de Hoy: planes de hoy y de los próximos días
// ---------------------------------------------------------------------------

export function PlansCard() {
  const s = useStructure();
  const p = usePlans();
  const today = localDate(new Date(), s.timezone);
  const todays = eventsBetween(p.events, today, today);
  const soon = eventsBetween(p.events, addDays(today, 1), addDays(today, 7)).filter((e) => e.date_from > today).slice(0, 4);
  if (!todays.length && !soon.length) return null;
  return (
    <section className="card" aria-label="Planes">
      <div className="card-head"><h2>Planes</h2><Link to="/calendario" className="small">Calendario</Link></div>
      <ul className="list">
        {todays.map((e) => (
          <li key={e.id}><Link to={`/calendario/plan/${e.id}/editar`} className="grow block-link">
            <strong>{e.title}</strong><span className="muted small block">Hoy{timeLabel(e) ? ` · ${timeLabel(e)}` : ''}{e.place ? ` · ${e.place}` : ''}</span>
          </Link></li>
        ))}
        {soon.map((e) => (
          <li key={e.id}><Link to={`/calendario/plan/${e.id}/editar`} className="grow block-link">
            <strong>{e.title}</strong><span className="muted small block">{span(e)}{timeLabel(e) ? ` · ${timeLabel(e)}` : ''}</span>
          </Link></li>
        ))}
      </ul>
    </section>
  );
}
