import { describe, expect, it } from 'vitest';
import type { Entry } from '@shared/model.ts';
import { DEFAULT_SKIN_ROUTINE, dayList, nightSteps, overlappingNights, parseRoutine, reactionAlert, skinDay, todayState, type SkinRoutine } from '../src/skin';

const e = (date: string, time: string, data: Record<string, unknown>) =>
  ({ id: `${date}-${time}`, form_id: 'r', local_date: date, occurred_at: `${date}T${time}:00Z`, data }) as unknown as Entry;

const started: SkinRoutine = { ...DEFAULT_SKIN_ROUTINE, start: '2027-01-04' };

describe('skinDay', () => {
  it('sin fecha de inicio no hay rutina ni activo', () => {
    expect(skinDay(DEFAULT_SKIN_ROUTINE, '2027-01-11')).toEqual({ phase: 'unset', dayNumber: null, daysToStart: null, tonight: 'ninguno' });
  });
  it('antes de empezar cuenta los días que faltan', () => {
    expect(skinDay(started, '2027-01-02')).toMatchObject({ phase: 'before', daysToStart: 2, tonight: 'ninguno' });
  });
  it('por defecto la pauta es completa desde el primer día: retinol lun-mié-vie, salicílico domingo', () => {
    // 4-ene-2027 es lunes.
    const tonight = (d: string) => skinDay(started, d).tonight;
    expect(tonight('2027-01-04')).toBe('retinol');
    expect(tonight('2027-01-05')).toBe('ninguno');
    expect(tonight('2027-01-06')).toBe('retinol');
    expect(tonight('2027-01-07')).toBe('ninguno');
    expect(tonight('2027-01-08')).toBe('retinol');
    expect(tonight('2027-01-09')).toBe('ninguno');
    expect(tonight('2027-01-10')).toBe('salicilico');
    expect(skinDay(started, '2027-01-04')).toMatchObject({ phase: 'phase2', dayNumber: 1 });
  });
  it('con arranque gradual, los primeros días rige la fase 1 y luego la completa', () => {
    const gradual: SkinRoutine = { ...started, phase1_days: 14 };
    expect(skinDay(gradual, '2027-01-04')).toMatchObject({ phase: 'phase1', dayNumber: 1, tonight: 'retinol' });
    expect(skinDay(gradual, '2027-01-06').tonight).toBe('ninguno'); // miércoles: solo lun y jue
    expect(skinDay(gradual, '2027-01-07').tonight).toBe('retinol');
    expect(skinDay(gradual, '2027-01-09').tonight).toBe('salicilico'); // sábado
    expect(skinDay(gradual, '2027-01-17')).toMatchObject({ phase: 'phase1', dayNumber: 14, tonight: 'ninguno' });
    expect(skinDay(gradual, '2027-01-18')).toMatchObject({ phase: 'phase2', dayNumber: 15, tonight: 'retinol' });
  });
});

describe('pauta', () => {
  it('parseRoutine usa la propuesta si falta o está mal formada', () => {
    expect(parseRoutine(undefined)).toEqual(DEFAULT_SKIN_ROUTINE);
    expect(parseRoutine({ start: '2027-01-04', phase1_days: 'x' })).toEqual(DEFAULT_SKIN_ROUTINE);
    expect(parseRoutine({ ...started, phase2: { retinol: [9], salicilico: [] } })).toEqual(DEFAULT_SKIN_ROUTINE);
    expect(parseRoutine(started)).toEqual(started);
  });
  it('detecta los dos activos la misma noche', () => {
    expect(overlappingNights({ retinol: [1, 3, 5], salicilico: [3, 7] })).toEqual([3]);
    expect(overlappingNights(DEFAULT_SKIN_ROUTINE.phase2)).toEqual([]);
  });
  it('dayList y pasos de la noche', () => {
    expect(dayList([5, 1, 3])).toBe('lunes, miércoles y viernes');
    expect(dayList([7])).toBe('domingo');
    expect(dayList([])).toBe('ninguna noche');
    expect(nightSteps('ninguno')).toEqual(['Limpiador CeraVe', 'Loción CeraVe']);
    expect(nightSteps('retinol')).toEqual(['Limpiador CeraVe', 'Retinol 0,3 %', 'Loción CeraVe']);
  });
});

describe('todayState', () => {
  it('lee mañana, noche, activo y reacciones solo de hoy', () => {
    const entries = [
      e('2027-01-11', '05:30', { manana: true }),
      e('2027-01-11', '19:50', { noche: true, activo: 'retinol' }),
      e('2027-01-11', '20:00', { reaccion: ['escozor', 'rojez'] }),
      e('2027-01-10', '19:50', { noche: true, activo: 'salicilico' }),
    ];
    expect(todayState(entries, '2027-01-11')).toEqual({ morningDone: true, nightDone: true, nightActive: 'retinol', reactions: ['escozor', 'rojez'] });
    expect(todayState(entries, '2027-01-12')).toEqual({ morningDone: false, nightDone: false, nightActive: null, reactions: [] });
  });
});

describe('reactionAlert (criterio de parada)', () => {
  const night = (d: string, a: string) => e(d, '19:50', { noche: true, activo: a });
  const react = (d: string, r: string[]) => e(d, '20:00', { reaccion: r });
  it('un solo día con reacción no avisa', () => {
    expect(reactionAlert([night('2027-01-11', 'retinol'), react('2027-01-11', ['escozor'])], '2027-01-11')).toBeNull();
  });
  it('dos días seguidos hasta hoy avisan y nombran el último activo', () => {
    const entries = [night('2027-01-11', 'retinol'), react('2027-01-11', ['escozor']), react('2027-01-12', ['descamacion'])];
    expect(reactionAlert(entries, '2027-01-12')).toEqual({ days: 2, lastActive: 'retinol' });
  });
  it('también avisa si la última reacción fue ayer, y no si fue hace más', () => {
    const entries = [react('2027-01-11', ['rojez']), react('2027-01-12', ['rojez'])];
    expect(reactionAlert(entries, '2027-01-13')).toMatchObject({ days: 2 });
    expect(reactionAlert(entries, '2027-01-14')).toBeNull();
  });
  it('días con hueco no cuentan como seguidos', () => {
    expect(reactionAlert([react('2027-01-10', ['rojez']), react('2027-01-12', ['rojez'])], '2027-01-12')).toBeNull();
  });
  it('sequedad y granos nuevos no son criterio de parada', () => {
    expect(reactionAlert([react('2027-01-11', ['sequedad']), react('2027-01-12', ['granos'])], '2027-01-12')).toBeNull();
  });
});
