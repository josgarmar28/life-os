import { describe, expect, it } from 'vitest';
import { addMonths, eventsBetween, eventsOn, lastDayOfMonth, marksOn, monthGrid, timeLabel, validateEventInput, type EventInput, type EventRow } from '@shared/events.ts';
import { agendaFor } from '@shared/plans.ts';
import type { TripRow } from '@shared/trip.ts';

const ev = (over: Partial<EventRow> = {}): EventRow => ({
  id: 'e1', title: 'Cena con Pablo', kind: 'comida', date_from: '2027-01-15', date_to: '2027-01-15', start_time: '20:00:00', end_time: null, place: '', note: '', status: 'planned', ...over,
});
const trip = (over: Partial<TripRow> = {}): TripRow => ({
  id: 't1', kind: 'espana', date_from: '2027-01-08', date_to: '2027-01-10', status: 'planned', gym: null, gym_from: null, gym_to: null,
  away_dates: [], remote_dates: [], night_dates: [], checklist: {}, note: '', ...over,
});

describe('validación', () => {
  const ok: EventInput = { title: 'Cita', kind: 'cita', date_from: '2027-02-01', date_to: '2027-02-01', start_time: '10:00', end_time: '11:00' };
  it('acepta un plan de un día con hora', () => expect(validateEventInput(ok)).toEqual([]));
  it('acepta HH:MM:SS (lo que devuelve la base de datos)', () => expect(validateEventInput({ ...ok, start_time: '10:00:00', end_time: '11:00:00' })).toEqual([]));
  it('rechaza lo que no cuadra', () => {
    expect(validateEventInput({ ...ok, title: '  ' })).toContain('Falta el nombre del plan.');
    expect(validateEventInput({ ...ok, date_to: '2027-01-31' })).toContain('El último día no puede ser anterior al primero.');
    expect(validateEventInput({ ...ok, date_to: '2027-02-03' }).join(' ')).toMatch(/solo vale para planes de un día/);
    expect(validateEventInput({ ...ok, start_time: null })).toContain('Para poner hora de fin hace falta la de inicio.');
    expect(validateEventInput({ ...ok, end_time: '09:00' })).toContain('La hora de fin debe ser posterior a la de inicio.');
    expect(validateEventInput({ ...ok, kind: 'raro' as never })[0]).toMatch(/tipo/);
    expect(validateEventInput({ ...ok, date_from: '2027-02-01', date_to: '2027-05-01', start_time: null, end_time: null })[0]).toMatch(/61 días/);
  });
});

describe('planes por día', () => {
  it('un plan de varios días sale cada día; uno cancelado no sale', () => {
    const rows = [ev({ id: 'a', start_time: null, date_from: '2027-01-15', date_to: '2027-01-17', title: 'Boda' }), ev({ id: 'b', status: 'cancelled' })];
    expect(eventsOn(rows, '2027-01-16').map((e) => e.id)).toEqual(['a']);
    expect(eventsOn(rows, '2027-01-18')).toEqual([]);
    expect(eventsBetween(rows, '2027-01-17', '2027-02-01').map((e) => e.id)).toEqual(['a']);
  });
  it('con hora primero por hora; todo el día al final', () => {
    const rows = [ev({ id: 'd', start_time: null, title: 'Todo el día' }), ev({ id: 'c', start_time: '19:00:00', title: 'Cena' }), ev({ id: 'b', start_time: '09:00:00', title: 'Cita' })];
    expect(eventsOn(rows, '2027-01-15').map((e) => e.id)).toEqual(['b', 'c', 'd']);
    expect(timeLabel(ev({ end_time: '22:00:00' }))).toBe('20:00–22:00');
    expect(timeLabel(ev({ start_time: null }))).toBeNull();
  });
});

describe('calendario mensual', () => {
  it('meses', () => {
    expect(addMonths('2027-01', -1)).toBe('2026-12');
    expect(addMonths('2027-12', 1)).toBe('2028-01');
    expect(lastDayOfMonth('2028-02')).toBe('2028-02-29');
  });
  it('cuadrícula de semanas completas de lunes a domingo con los días de los meses vecinos', () => {
    const g = monthGrid('2027-01', [], [], []);
    expect(g[0][0].date).toBe('2026-12-28');
    expect(g[0][0].inMonth).toBe(false);
    expect(g[0][4].date).toBe('2027-01-01');
    expect(g.every((w) => w.length === 7)).toBe(true);
    expect(g.at(-1)!.at(-1)!.date).toBe('2027-01-31');
  });
  it('marca planes, viajes y teletrabajo solo en semanas elegidas; no la rutina', () => {
    const weeks = [{ week_start: '2027-01-11', telework: [1, 3], away: [], note: '' }];
    const marks = (d: string) => marksOn(d, [ev()], [trip()], weeks).map((m) => m.kind);
    expect(marks('2027-01-09')).toEqual(['trip']);
    expect(marks('2027-01-15')).toEqual(['event']);
    expect(marks('2027-01-11')).toEqual(['telework']);
    expect(marks('2027-01-12')).toEqual([]);
    expect(marks('2027-01-20')).toEqual([]);
  });
  it('el teletrabajo que puso un viaje no se repite como teletrabajo', () => {
    const weeks = [{ week_start: '2027-01-04', telework: [4, 5], away: [], note: '' }];
    const t = trip({ date_from: '2027-01-02', date_to: '2027-01-10', remote_dates: ['2027-01-07', '2027-01-08'] });
    expect(marksOn('2027-01-07', [], [t], weeks).map((m) => m.kind)).toEqual(['trip']);
  });
});

describe('agenda', () => {
  const base = { schedule: null, training: null, meals: null, weeks: [] };
  it('un plan con hora entra en la agenda y uno de todo el día va aparte', () => {
    const events = [ev(), ev({ id: 'f', title: 'Cumple', start_time: null })];
    const a = agendaFor({ ...base, date: '2027-01-15', events });
    expect(a.items.map((i) => [i.id, i.start, i.title])).toEqual([['plan-e1', '20:00', 'Cena con Pablo']]);
    expect(a.allDay.map((e) => e.title)).toEqual(['Cumple']);
    expect(agendaFor({ ...base, date: '2027-01-16', events }).items).toEqual([]);
  });
});
