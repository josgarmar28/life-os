import { describe, expect, it } from 'vitest';
import { INGEST_FROM, IngestError, MAX_HR_SAMPLES, MAX_ITEMS, normalizePayload, normalizeSessionHr, num, reduceHr } from '@shared/ingest-health.ts';

// Las pruebas de formato usan fechas de diciembre: sin corte. El corte del 1-ene se prueba aparte.
const norm = (b: unknown) => normalizePayload(b, { from: null });

const at = '2026-12-08T06:00:00+01:00';

describe('puente con Salud: normalización', () => {
  it('acepta nombres de Salud en español e inglés, y números como texto', () => {
    const { payload, rejected } = norm({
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
    const { payload, rejected } = norm({
      observations: [
        { metric: 'resting_hr', value: 52, at },
        { metric: 'temperatura', value: 1000, at },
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
    const { payload, rejected } = norm({ sleep: [{ start: '2026-12-07T20:35:00', end: '2026-12-08T05:02:00' }] });
    expect(payload.sleep).toEqual([]);
    expect(rejected).toHaveLength(1);
  });

  it('sueño y entrenos: campos opcionales numéricos', () => {
    const { payload, rejected } = norm({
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
    expect(() => norm(null)).toThrow(IngestError);
    expect(() => norm([])).toThrow(IngestError);
    expect(() => norm({})).toThrow('No hay datos');
    expect(() => norm({ observations: 'x' })).toThrow('debe ser una lista');
    const many = Array.from({ length: MAX_ITEMS + 1 }, () => ({ metric: 'resting_hr', value: 50, at }));
    expect(() => norm({ observations: many })).toThrow('Demasiados');
  });

  it('num', () => {
    expect([num(3), num('3,5'), num(' 7 count/min'), num('x'), num(NaN), num(null)]).toEqual([3, 3.5, 7, null, null, null]);
  });
});

describe('puente con Salud: solo desde el 1-ene-2027', () => {
  it('rechaza lo anterior al corte y acepta desde la medianoche del 1-ene', () => {
    expect(INGEST_FROM).toBe('2027-01-01T00:00:00+01:00');
    const { payload, rejected } = normalizePayload({
      observations: [
        { metric: 'resting_hr', value: 52, at: '2026-12-08T06:00:00+01:00' },
        { metric: 'resting_hr', value: 52, at: '2026-12-31T23:59:00+01:00' },
        { metric: 'resting_hr', value: 52, at: '2027-01-01T00:00:00+01:00' },
        { metric: 'resting_hr', value: 51, at: '2026-12-31T23:30:00Z' },
      ],
    });
    expect(payload.observations.map((o) => o.at)).toEqual(['2027-01-01T00:00:00+01:00', '2026-12-31T23:30:00Z']);
    expect(rejected.map((r) => [r.index, r.error.split(':')[0]])).toEqual([[0, 'anterior al 1-ene-2027'], [1, 'anterior al 1-ene-2027']]);
  });

  it('el sueño cuenta por el día en que termina; el entreno, por el día en que empieza', () => {
    const { payload, rejected } = normalizePayload({
      sleep: [
        { start: '2026-12-30T20:30:00+01:00', end: '2026-12-31T05:00:00+01:00' },
        { start: '2026-12-31T20:30:00+01:00', end: '2027-01-01T05:00:00+01:00' },
      ],
      workouts: [
        { start: '2026-12-31T18:00:00+01:00', end: '2026-12-31T18:30:00+01:00' },
        { start: '2027-01-01T07:00:00+01:00', end: '2027-01-01T07:30:00+01:00' },
      ],
    });
    expect(payload.sleep).toHaveLength(1);
    expect(payload.sleep[0].end).toBe('2027-01-01T05:00:00+01:00');
    expect(payload.workouts).toHaveLength(1);
    expect(rejected.map((r) => [r.kind, r.index])).toEqual([['sleep', 0], ['workouts', 0]]);
  });
});

describe('puente con Salud: pasos diarios', () => {
  it('guarda el total del día en el inicio del día local, redondeado, con cualquier nombre de Salud', () => {
    const { payload, rejected } = normalizePayload({
      observations: [
        { metric: 'steps', value: 7432.4, at: '2027-01-01T18:45:10+01:00' },
        { metric: 'Nombre de pas', value: '8 100', at: '2027-01-02T23:59:59.500+01:00' },
        { metric: 'pasos', value: '9000', at: '2027-01-03T07:00:00Z' },
        { metric: 'steps', value: '7.432', at: '2027-01-03T07:00:00Z' },
      ],
    });
    expect(payload.observations).toEqual([
      { metric: 'steps', value: 7432, at: '2027-01-01T00:00:00+01:00' },
      { metric: 'steps', value: 9000, at: '2027-01-03T00:00:00Z' },
    ]);
    expect(rejected.map((r) => [r.index, r.error.split(' (')[0]])).toEqual([[1, 'value no es un número entero'], [3, 'value no es un número entero']]);
  });

  it('rechaza negativos y días anteriores al corte; reenviar el mismo día da la misma clave', () => {
    const { payload, rejected } = normalizePayload({
      observations: [
        { metric: 'steps', value: -5, at: '2027-01-01T10:00:00+01:00' },
        { metric: 'steps', value: 3000, at: '2026-12-31T22:00:00+01:00' },
        { metric: 'steps', value: 3000, at: '2027-01-01T09:00:00+01:00' },
        { metric: 'steps', value: 5200, at: '2027-01-01T21:00:00+01:00' },
      ],
    });
    expect(rejected.map((r) => [r.index, r.error.split(':')[0]])).toEqual([[0, 'los pasos no pueden ser negativos'], [1, 'anterior al 1-ene-2027']]);
    expect(payload.observations.map((o) => o.at)).toEqual(['2027-01-01T00:00:00+01:00', '2027-01-01T00:00:00+01:00']);
  });
});

describe('puente con Salud: noche a partir de las fases', () => {
  const stage = (stage: string, start: string, end: string) => ({ stage, start, end });
  const night = [
    stage('Éveil', '2027-01-05T20:30:00+01:00', '2027-01-05T20:40:00+01:00'),
    stage('Lent', '2027-01-05T20:40:00+01:00', '2027-01-05T21:40:00+01:00'),
    stage('Profond', '2027-01-05T21:40:00+01:00', '2027-01-05T22:40:00+01:00'),
    stage('Sommeil paradoxal', '2027-01-05T22:40:00+01:00', '2027-01-05T23:10:00+01:00'),
    stage('Éveil', '2027-01-05T23:10:00+01:00', '2027-01-05T23:13:00+01:00'),
    stage('Lent', '2027-01-05T23:13:00+01:00', '2027-01-06T05:00:00+01:00'),
  ];

  it('agrupa los tramos en una noche y suma los minutos por tipo de fase', () => {
    const { payload, rejected } = normalizePayload({ sleep_stages: night });
    expect(rejected).toEqual([]);
    expect(payload.sleep).toEqual([{
      start: '2027-01-05T20:30:00+01:00', end: '2027-01-06T05:00:00+01:00',
      asleep_min: 60 + 60 + 30 + 347, awake_min: 13, in_bed_min: 510,
    }]);
  });

  it('entiende exactamente las palabras que da Salud en francés en el iPhone de martagon', () => {
    const { payload, rejected } = normalizePayload({ sleep_stages: [
      stage('Au lit', '2027-01-05T20:30:00+01:00', '2027-01-06T05:10:00+01:00'),
      stage('Réveillé', '2027-01-05T20:35:00+01:00', '2027-01-05T20:45:00+01:00'),
      stage('Lent', '2027-01-05T20:45:00+01:00', '2027-01-05T22:45:00+01:00'),
      stage('Profond', '2027-01-05T22:45:00+01:00', '2027-01-05T23:45:00+01:00'),
      stage('Paradoxal', '2027-01-05T23:45:00+01:00', '2027-01-06T00:15:00+01:00'),
    ] });
    expect(rejected).toEqual([]);
    expect(payload.sleep).toEqual([{ start: '2027-01-05T20:30:00+01:00', end: '2027-01-06T05:10:00+01:00', asleep_min: 210, awake_min: 10, in_bed_min: 520 }]);
  });

  it('entiende los nombres en inglés y separa noches con un hueco de 2 h o más', () => {
    const { payload } = normalizePayload({ sleep_stages: [
      stage('Core', '2027-01-05T21:00:00+01:00', '2027-01-06T05:00:00+01:00'),
      stage('REM', '2027-01-06T14:00:00+01:00', '2027-01-06T14:30:00+01:00'),
    ] });
    expect(payload.sleep.map((n) => n.asleep_min)).toEqual([480, 30]);
  });

  it('un tramo ilegible impide guardar la noche (saldrían minutos falsos)', () => {
    const { payload, rejected } = normalizePayload({ sleep_stages: [...night, stage('Siesta rara', '2027-01-06T05:00:00+01:00', '2027-01-06T05:10:00+01:00')] });
    expect(payload.sleep).toEqual([]);
    expect(rejected.map((r) => r.error.split(':')[0])).toEqual(['fase no admitida', 'noches no guardadas']);
  });

  it('aplica el corte del 1-ene por el día en que termina la noche', () => {
    const { payload, rejected } = normalizePayload({ sleep_stages: [
      stage('Lent', '2026-12-30T21:00:00+01:00', '2026-12-31T05:00:00+01:00'),
      stage('Lent', '2026-12-31T21:00:00+01:00', '2027-01-01T05:00:00+01:00'),
    ] });
    expect(payload.sleep).toHaveLength(1);
    expect(payload.sleep[0].end).toBe('2027-01-01T05:00:00+01:00');
    expect(rejected).toHaveLength(1);
    expect(rejected[0].error).toContain('anterior al 1-ene-2027');
  });
});

describe('puente con Salud: pulso por sesión', () => {
  const id = '3f2b8c5e-1d4a-4e6b-9c7d-0a1b2c3d4e5f';
  const at = (sec: number) => new Date(Date.parse('2027-01-06T05:00:00Z') + sec * 1000).toISOString().replace('.000Z', '+00:00');

  it('reduce casi un dato por segundo a un punto cada 5 s y calcula media, máximo y mínimo', () => {
    const samples = Array.from({ length: 30 }, (_, i) => ({ t: 1000 + i, bpm: 100 + i }));
    const r = reduceHr(samples)!;
    expect(r.n_raw).toBe(30);
    expect(r.series).toHaveLength(6);
    expect(r.series[0]).toEqual([1000, 102]);
    expect([r.avg_hr, r.max_hr, r.min_hr]).toEqual([114.5, 129, 100]);
    expect(reduceHr([{ t: 1, bpm: 10 }, { t: 2, bpm: 300 }])).toBeNull();
  });

  it('normaliza el envío del Atajo (fechas con zona, bpm como texto) y fija el session_id en minúsculas', () => {
    const { payload, rejected } = normalizeSessionHr({ session_hr: [{ session_id: id.toUpperCase(), samples: [
      { at: at(0), bpm: '95' }, { at: at(1), bpm: '97,0' }, { at: at(6), bpm: 120 },
      { at: 'ayer', bpm: 100 }, { at: at(8), bpm: 'x' },
    ] }] });
    expect(rejected).toEqual([]);
    expect(payload.session_hr).toHaveLength(1);
    expect(payload.session_hr[0].session_id).toBe(id);
    expect(payload.session_hr[0].n_raw).toBe(3);
    expect(payload.session_hr[0].series).toHaveLength(2);
  });

  it('rechaza una sesión mal formada sin tumbar las demás, y dice por qué', () => {
    const { payload, rejected } = normalizeSessionHr({ session_hr: [
      { session_id: 'no-es-uuid', samples: [{ at: at(0), bpm: 90 }] },
      { session_id: id, samples: [] },
      { session_id: id, samples: [{ at: 'x', bpm: 'y' }, { at: 'z', bpm: 'w' }, { at: at(1), bpm: 90 }] },
      { session_id: id, samples: [{ at: at(1), bpm: 90 }] },
    ] });
    expect(payload.session_hr).toHaveLength(1);
    expect(rejected.map((r) => [r.index, r.error.split(':')[0].split(' (')[0]])).toEqual([
      [0, 'session_id no es un identificador válido'], [1, 'samples debe ser una lista con lecturas'], [2, 'demasiadas lecturas ilegibles'],
    ]);
  });

  it('aplica el corte del 1-ene y limita el tamaño', () => {
    const old = normalizeSessionHr({ session_hr: [{ session_id: id, samples: [{ at: '2026-12-08T06:00:00+01:00', bpm: 90 }] }] });
    expect(old.payload.session_hr).toEqual([]);
    expect(old.rejected[0].error).toContain('anterior al 1-ene-2027');
    const many = Array.from({ length: MAX_HR_SAMPLES + 1 }, (_, i) => ({ at: at(i), bpm: 100 }));
    expect(normalizeSessionHr({ session_hr: [{ session_id: id, samples: many }] }).rejected[0].error).toContain('Demasiadas lecturas');
    expect(() => normalizeSessionHr({ session_hr: [] })).toThrow(IngestError);
    expect(() => normalizeSessionHr({})).toThrow(IngestError);
  });
});
