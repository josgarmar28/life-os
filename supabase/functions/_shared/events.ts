// Planes puntuales y calendario mensual. Código determinista, sin IA: lo usan el dashboard (calendario, agenda, Hoy)
// y el conector (lifeos_events, lifeos_set_event), así que él y Claude ven exactamente lo mismo.
// Un plan puntual es lo que él cuenta (comida o cena con gente, cita, compromiso…); la rutina diaria no entra aquí.
import { addDays, weekStart } from './stats.ts';
import type { TripRow } from './trip.ts';
import type { WeekRow } from './plans.ts';

export const EVENT_KINDS = ['social', 'comida', 'cita', 'trabajo', 'otro'] as const;
export type EventKind = (typeof EVENT_KINDS)[number];
export const EVENT_KIND_LABEL: Record<EventKind, string> = {
  social: 'Quedada', comida: 'Comida o cena', cita: 'Cita', trabajo: 'Trabajo', otro: 'Otro',
};

export interface EventInput {
  title: string;
  kind: EventKind;
  date_from: string;
  date_to: string;
  /** Solo en planes de un día; sin hora = todo el día. */
  start_time?: string | null;
  end_time?: string | null;
  place?: string;
  note?: string;
}

/** Fila de core.event (vista api.events). Las horas llegan como "HH:MM:SS". */
export interface EventRow extends EventInput {
  id: string;
  status: 'planned' | 'cancelled';
}

const TIME = /^([01]\d|2[0-3]):[0-5]\d(:[0-5]\d)?$/;
const DATE = /^\d{4}-\d{2}-\d{2}$/;
export const hhmm = (t: string | null | undefined): string | null => (t ? t.slice(0, 5) : null);

export function validateEventInput(e: EventInput): string[] {
  const errors: string[] = [];
  const title = (e.title ?? '').trim();
  if (!title) errors.push('Falta el nombre del plan.');
  if (title.length > 120) errors.push('El nombre es demasiado largo (máximo 120).');
  if (!EVENT_KINDS.includes(e.kind)) errors.push(`El tipo debe ser uno de: ${EVENT_KINDS.join(', ')}.`);
  if (!DATE.test(e.date_from ?? '') || !DATE.test(e.date_to ?? '')) {
    errors.push('Las fechas deben ser YYYY-MM-DD.');
    return errors;
  }
  if (e.date_to < e.date_from) errors.push('El último día no puede ser anterior al primero.');
  else if (daysBetween(e.date_from, e.date_to) > 60) errors.push('Un plan puntual no puede durar más de 61 días.');
  const s = e.start_time || null;
  const f = e.end_time || null;
  if (s && !TIME.test(s)) errors.push('La hora de inicio debe ser HH:MM.');
  if (f && !TIME.test(f)) errors.push('La hora de fin debe ser HH:MM.');
  if (s && e.date_from !== e.date_to) errors.push('La hora solo vale para planes de un día.');
  if (f && !s) errors.push('Para poner hora de fin hace falta la de inicio.');
  if (s && f && TIME.test(s) && TIME.test(f) && hhmm(f)! <= hhmm(s)!) errors.push('La hora de fin debe ser posterior a la de inicio.');
  if ((e.place ?? '').length > 120) errors.push('El lugar es demasiado largo (máximo 120).');
  if ((e.note ?? '').length > 500) errors.push('La nota es demasiado larga (máximo 500).');
  return errors;
}

/** Cuerpo para api.save_event. */
export function eventPayload(e: EventInput): Record<string, string> {
  return {
    title: e.title.trim(), kind: e.kind, date_from: e.date_from, date_to: e.date_to,
    start_time: e.start_time || '', end_time: e.end_time || '', place: (e.place ?? '').trim(), note: (e.note ?? '').trim(),
  };
}

const daysBetween = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** Planes vigentes (no cancelados) que tocan `date`, ordenados: con hora primero por hora, luego todo el día. */
export function eventsOn(events: EventRow[], date: string): EventRow[] {
  return events
    .filter((e) => e.status !== 'cancelled' && e.date_from <= date && e.date_to >= date)
    .sort((a, b) => (hhmm(a.start_time) ?? '99:99').localeCompare(hhmm(b.start_time) ?? '99:99') || a.title.localeCompare(b.title, 'es'));
}

/** Planes vigentes que tocan el rango [from, to], por fecha de inicio. */
export function eventsBetween(events: EventRow[], from: string, to: string): EventRow[] {
  return events
    .filter((e) => e.status !== 'cancelled' && e.date_from <= to && e.date_to >= from)
    .sort((a, b) => a.date_from.localeCompare(b.date_from) || (hhmm(a.start_time) ?? '').localeCompare(hhmm(b.start_time) ?? '') || a.title.localeCompare(b.title, 'es'));
}

/** "19:30" o "19:30–21:00"; null si es de todo el día. */
export function timeLabel(e: Pick<EventRow, 'start_time' | 'end_time'>): string | null {
  const s = hhmm(e.start_time);
  if (!s) return null;
  const f = hhmm(e.end_time);
  return f ? `${s}–${f}` : s;
}

// ---------------------------------------------------------------------------
// Calendario mensual
// ---------------------------------------------------------------------------

export type CalendarMark =
  | { kind: 'event'; id: string; title: string; eventKind: EventKind; time: string | null }
  | { kind: 'trip'; id: string; title: string }
  | { kind: 'telework' };

export interface CalendarDay {
  date: string;
  inMonth: boolean;
  marks: CalendarMark[];
}

export const monthOf = (date: string): string => date.slice(0, 7);
export const monthStart = (month: string): string => `${month}-01`;
export const addMonths = (month: string, n: number): string => {
  const total = Number(month.slice(0, 4)) * 12 + (Number(month.slice(5, 7)) - 1) + n;
  return `${Math.floor(total / 12)}-${String((total % 12) + 1).padStart(2, '0')}`;
};
export const lastDayOfMonth = (month: string): string => addDays(monthStart(addMonths(month, 1)), -1);

const TRIP_TITLE = { espana: 'Viaje a España', visita: 'Viene ella' } as const;

/** Marcas de un día: planes puntuales, viajes y (solo en semanas que él ha elegido) teletrabajo. */
export function marksOn(date: string, events: EventRow[], trips: TripRow[], weeks: WeekRow[]): CalendarMark[] {
  const marks: CalendarMark[] = [];
  for (const t of trips) {
    if (t.status !== 'cancelled' && t.date_from <= date && t.date_to >= date) marks.push({ kind: 'trip', id: t.id, title: TRIP_TITLE[t.kind] });
  }
  for (const e of eventsOn(events, date)) marks.push({ kind: 'event', id: e.id, title: e.title, eventKind: e.kind, time: timeLabel(e) });
  const wd = ((new Date(`${date}T12:00:00Z`).getUTCDay() + 6) % 7) + 1;
  const week = weeks.find((w) => w.week_start === weekStart(date));
  if (week && week.telework.includes(wd) && !week.away.includes(wd) && !trips.some((t) => t.status !== 'cancelled' && t.remote_dates?.includes(date))) {
    marks.push({ kind: 'telework' });
  }
  return marks;
}

/** Cuadrícula del mes de lunes a domingo (semanas completas, con los días de los meses vecinos atenuados). */
export function monthGrid(month: string, events: EventRow[], trips: TripRow[], weeks: WeekRow[]): CalendarDay[][] {
  const first = monthStart(month);
  const start = weekStart(first);
  const last = lastDayOfMonth(month);
  const end = addDays(weekStart(last), 6);
  const rows: CalendarDay[][] = [];
  for (let d = start; d <= end; d = addDays(d, 7)) {
    rows.push(Array.from({ length: 7 }, (_, i) => {
      const date = addDays(d, i);
      return { date, inMonth: monthOf(date) === month, marks: marksOn(date, events, trips, weeks) };
    }));
  }
  return rows;
}
