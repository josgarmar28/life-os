import { describe, expect, it } from 'vitest';
import { IngestError, MAX_ITEMS, normalizePayload, num } from '@shared/ingest-health.ts';

const at = '2026-12-08T06:00:00+01:00';

describe('puente con Salud: normalización', () => {
  it('acepta nombres de Salud en español e inglés, y números como texto', () => {
    const { payload, rejected } = normalizePayload({
      observations: [
        { metric: 'Resting Heart Rate', value: '52', at },
        { metric: 'Frecuencia cardíaca en reposo', value: '52,5 lpm', at: '2026-12-09 06:00:00 +01:00' },
        { metric: 'Heart Rate Variability', value: 48.5, at },
        { metric: 'hrv_sdnn', value: 50, at: '2026-12-10T06:00:00+0100' },
      ],
    });
    expect(rejected).toEqual([]);
    expect(payload.observations.map((o) => [o.metric, o.value])).toEqual([['resting_hr', 52], ['resting_hr', 52.5], ['hrv_sdnn', 48.5], ['hrv_sdnn', 50]]);
    expect(payload.observations[3].at).toBe('2026-12-10T06:00:00+01:00');
    expect(payload.observations[1].at).toBe('2026-12-09T06:00:00+01:00');
  });

  it('rechaza un elemento malo sin tumbar el lote y dice por qué', () => {
    const { payload, rejected } = normalizePayload({
      observations: [
        { metric: 'resting_hr', value: 52, at },
        { metric: 'pasos', value: 1000, at },
        { metric: 'resting_hr', value: 'abc', at },
        { metric: 'resting_hr', value: 52, at: '2026-12-08T06:00:00' },
        'texto',
      ],
    });
    expect(payload.observations).toHaveLength(1);
    expect(rejected.map((r) => [r.index, r.error.split(':')[0]])).toEqual([
      [1, 'métrica no admitida'], [2, 'value no es un número'], [3, 'at necesita fecha ISO con zona horaria'], [4, 'no es un objeto'],
    ]);
  });

  it('exige zona horaria: un instante sin zona movería el dato horas', () => {
    const { payload, rejected } = normalizePayload({ sleep: [{ start: '2026-12-07T20:35:00', end: '2026-12-08T05:02:00' }] });
    expect(payload.sleep).toEqual([]);
    expect(rejected).toHaveLength(1);
  });

  it('sueño y entrenos: campos opcionales numéricos', () => {
    const { payload, rejected } = normalizePayload({
      sleep: [{ start: '2026-12-07T20:35:00+01:00', end: '2026-12-08T05:02:00+01:00', asleep_min: '452', awake_min: 31 }],
      workouts: [
        { start: at, end: '2026-12-08T06:40:00+01:00', sport: ' Running ', avg_hr: '128', max_hr: 151, distance_m: '4200', hr_recovery_1min: '' },
        { start: at, end: '2026-12-08T06:40:00+01:00', avg_hr: 'rápido' },
      ],
    });
    expect(payload.sleep[0]).toMatchObject({ asleep_min: 452, awake_min: 31 });
    expect(payload.workouts).toHaveLength(1);
    expect(payload.workouts[0]).toMatchObject({ sport: 'Running', avg_hr: 128, max_hr: 151, distance_m: 4200 });
    expect('hr_recovery_1min' in payload.workouts[0]).toBe(false);
    expect(rejected).toEqual([{ kind: 'workouts', index: 1, error: 'avg_hr no es un número' }]);
  });

  it('rechaza cuerpos que no son datos', () => {
    expect(() => normalizePayload(null)).toThrow(IngestError);
    expect(() => normalizePayload([])).toThrow(IngestError);
    expect(() => normalizePayload({})).toThrow('No hay datos');
    expect(() => normalizePayload({ observations: 'x' })).toThrow('debe ser una lista');
    const many = Array.from({ length: MAX_ITEMS + 1 }, () => ({ metric: 'resting_hr', value: 50, at }));
    expect(() => normalizePayload({ observations: many })).toThrow('Demasiados');
  });

  it('num', () => {
    expect([num(3), num('3,5'), num(' 7 count/min'), num('x'), num(NaN), num(null)]).toEqual([3, 3.5, 7, null, null, null]);
  });
});
