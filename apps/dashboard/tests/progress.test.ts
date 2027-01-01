import { describe, expect, it } from 'vitest';
import type { Entry } from '@shared/model.ts';
import type { TrainingPlan } from '@shared/plans.ts';
import {
  compareSessions, defaultPair, e1rm, exposures, lineOptions, metricSeries, muscleGroup, parseSessions, perWeek, personalBest,
  setsPerMuscle,
} from '../src/progress';

const entry = (id: string, date: string, note: string, series: Record<string, unknown>[], gimnasio?: string): Entry => ({
  id, form_id: 'f', area_id: 'a', occurred_at: `${date}T06:00:00Z`, local_date: date, data: { series, ...(gimnasio ? { gimnasio } : {}) },
  note, source: 'dashboard', quality: 'manual', supersedes_id: null, actor: 'u', created_at: `${date}T07:00:00Z`,
}) as Entry;

const press = (kg: number, reps: number[], rir = 2, machine = 'New Tech') => reps.map((r) => ({ linea: 'press', ejercicio: 'Press', maquina: machine, carga_kg: kg, reps: r, rir }));

const sessions = parseSessions([
  entry('3', '2027-01-18', 'Torso A · baja confianza', press(72.5, [10, 9, 9])),
  entry('1', '2027-01-04', 'Torso A', [...press(70, [10, 9, 8]), { linea: 'curl', ejercicio: 'Curl', carga_kg: 30, reps: 12, rir: 1 }]),
  entry('2', '2027-01-11', 'Torso A', press(70, [10, 10, 9]), 'la_zona'),
]);

describe('parseSessions', () => {
  it('ordena por fecha, separa gimnasio y limpia el sufijo de la nota', () => {
    expect(sessions.map((s) => [s.id, s.gym, s.day])).toEqual([['1', 'elevate', 'Torso A'], ['2', 'la_zona', 'Torso A'], ['3', 'elevate', 'Torso A']]);
    expect(sessions[0].lines.map((l) => [l.key, l.sets.length])).toEqual([['press', 3], ['curl', 1]]);
  });
  it('ignora entradas sin series', () => {
    expect(parseSessions([entry('x', '2027-01-04', '', [])])).toEqual([]);
  });
});

describe('e1rm', () => {
  it('Epley con RIR y sin fiabilidad por encima de 15 reps efectivas', () => {
    expect(e1rm({ kg: 100, reps: 5, rir: 0, molestia: null })).toBeCloseTo(116.67, 1);
    expect(e1rm({ kg: 100, reps: 5, rir: 2, molestia: null })).toBeCloseTo(123.33, 1);
    expect(e1rm({ kg: 40, reps: 15, rir: 2, molestia: null })).toBeNull();
    expect(e1rm({ kg: null, reps: 10, rir: 1, molestia: null })).toBeNull();
  });
});

describe('exposures y series', () => {
  const mine = sessions.filter((s) => s.gym === 'elevate');
  it('una fila por sesión con la línea, de antigua a reciente', () => {
    const rows = exposures(mine, 'press');
    expect(rows.map((r) => r.date)).toEqual(['2027-01-04', '2027-01-18']);
    expect(rows[1].stats).toMatchObject({ sets: 3, reps: 28, topKg: 72.5, volume: 72.5 * 28 });
  });
  it('serie de carga máxima y marca personal', () => {
    const rows = exposures(mine, 'press');
    expect(metricSeries(rows, 'kg')).toEqual([{ date: '2027-01-04', value: 70 }, { date: '2027-01-18', value: 72.5 }]);
    expect(personalBest(rows)?.date).toBe('2027-01-18');
  });
  it('lista las líneas con datos en el orden del plan', () => {
    const plan = { days: [{ weekday: 1, name: 'Torso A', kind: 'pesas', exercises: [
      { key: 'curl', name: 'Curl', type: 'aislamiento', sets: 3 }, { key: 'press', name: 'Press', type: 'compuesto', sets: 3 }, { key: 'otro', name: 'Otro', type: 'aislamiento' }] }] } as unknown as TrainingPlan;
    expect(lineOptions(mine, plan).map((o) => o.key)).toEqual(['curl', 'press']);
  });
});

describe('perWeek', () => {
  it('suma por semana con las vacías a cero', () => {
    const mine = sessions.filter((s) => s.gym === 'elevate');
    expect(perWeek(mine, '2027-01-04', '2027-01-20', (s) => s.lines.reduce((a, l) => a + l.sets.length, 0)))
      .toEqual([{ date: '2027-01-04', value: 4 }, { date: '2027-01-11', value: 0 }, { date: '2027-01-18', value: 3 }]);
  });
});

describe('muscleGroup y series por músculo', () => {
  it('toma el primer músculo nombrado', () => {
    expect(muscleGroup('Cuádriceps, glúteo, aductores')).toBe('Cuádriceps');
    expect(muscleGroup('Isquios, glúteo')).toBe('Isquios');
    expect(muscleGroup('Dorsal (vertical, unilateral)')).toBe('Espalda');
    expect(muscleGroup('Deltoide lateral')).toBe('Hombro lateral');
    expect(muscleGroup('Deltoide posterior')).toBe('Hombro posterior');
    expect(muscleGroup('Deltoide anterior')).toBe('Hombro anterior');
    expect(muscleGroup('Abdomen (zona baja)')).toBe('Abdomen');
    expect(muscleGroup(undefined)).toBeNull();
  });
  it('media semanal frente al plan', () => {
    const plan = { days: [{ weekday: 1, name: 'Torso A', kind: 'pesas', exercises: [
      { key: 'press', name: 'Press', type: 'compuesto', sets: 4, muscle: 'Pecho' }, { key: 'curl', name: 'Curl', type: 'aislamiento', sets: 3, muscle: 'Bíceps' }] }] } as unknown as TrainingPlan;
    const mine = sessions.filter((s) => s.gym === 'elevate');
    expect(setsPerMuscle(mine, plan, '2027-01-04', '2027-01-20')).toEqual([
      { muscle: 'Pecho', avg: 3, last: 3, planned: 4 },
      { muscle: 'Bíceps', avg: 0.5, last: 0, planned: 3 },
    ]);
    expect(setsPerMuscle([], plan, '2027-01-04', '2027-01-20')).toEqual([]);
  });
});

describe('compareSessions', () => {
  it('cambio del 1RM y del volumen; avisa si cambió la máquina', () => {
    const [a, , b] = sessions;
    const rows = compareSessions(a, b);
    const press = rows.find((r) => r.key === 'press')!;
    expect(press.delta1rm).toBeGreaterThan(0);
    expect(press.machineChanged).toBe(false);
    expect(rows.find((r) => r.key === 'curl')).toMatchObject({ b: null });
    const other = parseSessions([entry('9', '2027-01-25', 'Torso A', press72())]);
    expect(compareSessions(b, other[0]).find((r) => r.key === 'press')!.machineChanged).toBe(true);
  });
  it('par por defecto: última y anterior del mismo día', () => {
    expect(defaultPair(sessions)).toEqual({ a: '2', b: '3' });
    expect(defaultPair(sessions.slice(0, 1))).toBeNull();
  });
});

function press72() { return [{ linea: 'press', ejercicio: 'Press', maquina: 'Prime', carga_kg: 72.5, reps: 8, rir: 2 }]; }
