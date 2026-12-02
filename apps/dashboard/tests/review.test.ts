import { describe, expect, it } from 'vitest';
import type { Area, Entry, Field, Form } from '@shared/model.ts';
import { buildReview, reviewRange, type ReviewInput } from '@shared/review.ts';
import { deriveTrip } from '@shared/trip.ts';
import type { TripRow } from '@shared/trip.ts';

const area = (id: string, slug: string): Area => ({ id, slug, name: slug, description: '', icon: '', sort_order: 1, status: 'active', created_at: '', updated_at: '', archived_at: null });
const form = (id: string, area_id: string, slug: string): Form => ({ id, area_id, slug, name: slug, description: '', cadence: 'daily', sort_order: 1, status: 'active', created_at: '', updated_at: '', archived_at: null });
const field = (form_id: string, key: string, type: Field['type'] = 'number', over: Partial<Field> = {}): Field => ({ id: `${form_id}.${key}`, form_id, key, label: key, help: '', type, unit: '', min: null, max: null, step: null, options: [], columns: [], required: false, on_overview: true, sort_order: 1, status: 'active', ...over });
let n = 0;
const entry = (form_id: string, local_date: string, data: Record<string, unknown>): Entry => ({ id: `e${++n}`, form_id, area_id: '', occurred_at: `${local_date}T06:00:00Z`, local_date, data, note: '', source: 'dashboard', quality: 'manual', supersedes_id: null, actor: 'owner', created_at: '' });

const areas = [area('cuerpo', 'cuerpo'), area('sueno', 'sueno'), area('entreno', 'entreno'), area('nutri', 'nutricion'), area('fin', 'finanzas'), area('plan', 'planificacion')];
const forms = [
  form('peso', 'cuerpo', 'peso'), form('cinta', 'cuerpo', 'cinta'), form('manana', 'sueno', 'manana'), form('sesion', 'entreno', 'sesion'),
  form('dia', 'nutri', 'dia'), form('mov', 'fin', 'movimiento'), form('rev', 'plan', 'revision'),
];
const fields = [
  field('peso', 'peso', 'number', { unit: 'kg' }), field('cinta', 'cintura_ombligo', 'number', { unit: 'cm' }),
  field('manana', 'zepp_duracion', 'duration'), field('manana', 'energia', 'scale'), field('manana', 'calidad', 'scale'),
  field('manana', 'etiquetas', 'multiselect' as Field['type']),
  field('sesion', 'series', 'table' as Field['type']),
  field('dia', 'kcal'), field('dia', 'menu', 'select' as Field['type'], { options: [{ value: 'si', label: 'Sí' }, { value: 'no', label: 'No' }] }),
  field('mov', 'importe'), field('rev', 'horas_frances'),
];

const base = (over: Partial<ReviewInput> = {}): ReviewInput => ({
  areas, forms, fields, entries: [], date: '2027-01-14', today: '2027-01-14', trips: [], weeks: [], orders: [], schedule: null, training: null, ...over,
});
const trip = (over: Partial<TripRow> = {}): TripRow => {
  const input = { kind: 'espana' as const, date_from: '2027-01-15', date_to: '2027-01-17', leave_time: '13:00', return_leave_time: '11:30', return_home_time: '18:30', gym: 'la_zona', gym_opens: '07:00', commute_min: 15 };
  const p = deriveTrip(input);
  return { ...input, id: 't1', status: 'planned', gym_from: '2027-01-16', gym_to: '2027-01-17', away_dates: p.days.filter((d) => d.away).map((d) => d.date), remote_dates: [], night_dates: [], checklist: {}, ...over };
};

describe('revisión semanal', () => {
  it('rango: lunes-domingo y cuatro semanas atrás para el gasto', () => {
    expect(reviewRange('2027-01-14')).toEqual({ start: '2027-01-11', end: '2027-01-17', fetchFrom: '2026-12-14' });
  });

  it('sin registros dice que no hay datos y no inventa cifras', () => {
    const r = buildReview(base());
    expect(r.has_data).toBe(false);
    expect(r.sections.flatMap((s) => s.metrics).every((m) => m.avg === null)).toBe(true);
  });

  it('peso: media de la semana, cambio frente a la anterior y cintura', () => {
    const r = buildReview(base({ entries: [
      entry('peso', '2027-01-05', { peso: 80 }), entry('peso', '2027-01-07', { peso: 79 }),
      entry('peso', '2027-01-11', { peso: 78 }), entry('peso', '2027-01-13', { peso: 77 }),
      entry('cinta', '2027-01-04', { cintura_ombligo: 84 }), entry('cinta', '2027-01-11', { cintura_ombligo: 83.5 }),
    ] }));
    const cuerpo = r.sections.find((s) => s.key === 'cuerpo')!;
    expect(cuerpo.metrics[0]).toMatchObject({ avg: 77.5, prev: 79.5, delta: -2, n: 2 });
    expect(cuerpo.lines[0]).toContain('83,5');
  });

  it('los días de viaje son atípicos y no entran en las medias', () => {
    const r = buildReview(base({
      trips: [trip({ date_from: '2027-01-12', date_to: '2027-01-13' })],
      entries: [entry('peso', '2027-01-11', { peso: 78 }), entry('peso', '2027-01-12', { peso: 80 }), entry('peso', '2027-01-14', { peso: 79 })],
    }));
    expect(r.atypical.map((a) => a.date)).toEqual(['2027-01-12', '2027-01-13']);
    expect(r.sections[0].metrics[0]).toMatchObject({ avg: 78.5, n: 2 });
  });

  it('un día etiquetado «viaje» o «atípico» también se excluye', () => {
    const r = buildReview(base({ entries: [
      entry('manana', '2027-01-11', { energia: 4 }), entry('manana', '2027-01-12', { energia: 1, etiquetas: ['atipico'] }),
    ] }));
    expect(r.atypical).toEqual([{ date: '2027-01-12', label: 'Día atípico' }]);
    expect(r.sections.find((s) => s.key === 'sueno')!.metrics.find((m) => m.label === 'Energía')).toMatchObject({ avg: 4, n: 1 });
  });

  it('entreno: sesiones frente a las planeadas y molestias repetidas', () => {
    const row = (zona: string, molestia: number) => ({ zona, molestia });
    const r = buildReview(base({
      training: { days: [{ weekday: 1, name: 'A', kind: 'pesas', exercises: [{} as never] }, { weekday: 2, name: 'B', kind: 'pesas', exercises: [{} as never] }, { weekday: 7, name: 'D', kind: 'descanso', exercises: [] }] },
      entries: [entry('sesion', '2027-01-11', { series: [row('hombro', 4), row('codo', 1)] }), entry('sesion', '2027-01-13', { series: [row('hombro', 3)] })],
    }));
    const e = r.sections.find((s) => s.key === 'entreno')!;
    expect(e.lines[0]).toBe('Sesiones hechas: 2 de 2 planeadas.');
    expect(e.lines[1]).toContain('hombro');
    expect(e.lines[1]).toContain('en 2 días');
    expect(e.lines.join(' ')).not.toContain('codo');
  });

  it('gasto: suma por moneda frente a la media de las cuatro semanas anteriores', () => {
    const g = (d: string, importe: number, moneda = 'CHF') => entry('mov', d, { tipo: 'gasto', importe, moneda });
    const r = buildReview(base({ entries: [g('2027-01-12', 40), g('2027-01-13', 10), g('2026-12-20', 80), g('2026-12-28', 40), entry('mov', '2027-01-12', { tipo: 'ingreso', importe: 999, moneda: 'CHF' })] }));
    expect(r.sections.find((s) => s.key === 'gasto')!.lines).toEqual(['Gasto registrado en CHF: 50,00 esta semana · media de las 4 anteriores 30,00.']);
  });

  it('cruce sueño-energía solo con 5 pares o más, y sin conclusiones', () => {
    const night = (d: string, m: number, e: number) => entry('manana', d, { zepp_duracion: m, energia: e });
    const few = buildReview(base({ entries: [night('2027-01-11', 400, 2), night('2027-01-12', 480, 4)] }));
    expect(few.crosses).toEqual([]);
    const r = buildReview(base({ entries: [night('2027-01-11', 400, 2), night('2027-01-12', 410, 3), night('2027-01-13', 480, 4), night('2027-01-14', 490, 5), night('2027-01-15', 500, 4)] }));
    expect(r.crosses).toHaveLength(1);
    expect(r.crosses[0]).toContain('energía media 2,5 frente a 4,3');
    expect(r.crosses[0]).toContain('no una conclusión');
  });

  it('choques de la semana siguiente: entrega en día fuera, viaje, teletrabajo y pedido', () => {
    const r = buildReview(base({
      trips: [trip({ date_from: '2027-01-22', date_to: '2027-01-24', away_dates: ['2027-01-22', '2027-01-23'] })],
      orders: [{ delivery_date: '2027-01-22', status: 'ordered' }],
      weeks: [],
      schedule: { blocks: [], default_telework: [1, 5] },
    }));
    const kinds = r.clashes.map((c) => c.kind);
    expect(kinds).toContain('entrega');
    expect(kinds).toContain('viaje');
    expect(kinds.filter((k) => k === 'teletrabajo')).toHaveLength(2); // sin elegir y sin miércoles/jueves
  });

  it('pedido de Migros: aviso si el último llegó hace 12 días o más y no hay otro', () => {
    const r = buildReview(base({ orders: [{ delivery_date: '2027-01-01', status: 'received' }] }));
    expect(r.clashes.find((c) => c.kind === 'pedido')?.text).toContain('13 días');
    const ok = buildReview(base({ orders: [{ delivery_date: '2027-01-05', status: 'received' }] }));
    expect(ok.clashes.find((c) => c.kind === 'pedido')).toBeUndefined();
  });

  it('indica si ya guardó su revisión de la semana', () => {
    const none = buildReview(base());
    expect(none.review_form).toEqual({ area: 'planificacion', form: 'revision', done: false });
    const done = buildReview(base({ entries: [entry('rev', '2027-01-10', {}), entry('rev', '2027-01-17', {})] }));
    expect(done.review_form?.done).toBe(true);
  });
});

describe('revisión semanal: filtro de nutrición antes de tocar las kcal (§3c)', () => {
  const kf = [...fields, field('dia', 'comidas_plan', 'integer'), field('dia', 'comidas_libres', 'integer'), field('dia', 'plan_social', 'boolean'), field('manana', 'estres', 'scale')];
  const kb = (over: Partial<ReviewInput> = {}) => base({ fields: kf, today: '2027-01-18', ...over });
  /** Siete días desde `from` con estas comidas según el plan (2 = almuerzo y cena). */
  const week = (from: string, plan: number[], extra: Record<string, unknown>[] = []) =>
    plan.map((v, k) => entry('dia', addDaysTest(from, k), { comidas_plan: v, ...(extra[k] ?? {}) }));

  it('sin el campo de cumplimiento no hay filtro', () => {
    expect(buildReview(base()).kcal_filter).toBeNull();
  });

  it('12 de 14 es semana limpia y cuenta las semanas limpias seguidas', () => {
    const r = buildReview(kb({ entries: [...week('2027-01-04', [2, 2, 2, 2, 2, 2, 2]), ...week('2027-01-11', [2, 2, 2, 0, 2, 2, 2])] }));
    const f = r.kcal_filter!;
    expect(f.verdict).toBe('limpia');
    expect(f.compliance).toMatchObject({ done: 12, of: 14, days: 7 });
    expect(f.clean_streak).toBe(2);
    expect(f.lines[0]).toBe('Semana limpia.');
    expect(f.lines.join(' ')).toContain('12 de 14 almuerzos y cenas (86 %)');
    expect(f.lines.join(' ')).toContain('2 semanas limpias seguidas');
  });

  it('por debajo del 80 % no es limpia y pide buscar la causa antes de recortar', () => {
    const f = buildReview(kb({ entries: week('2027-01-11', [2, 1, 2, 1, 2, 1, 2]) })).kcal_filter!;
    expect(f.verdict).toBe('no_limpia');
    expect(f.clean_streak).toBe(0);
    expect(f.lines.join(' ')).toContain('averiguar la causa');
  });

  it('semana atípica: 3 comidas libres, visita o enfermedad; no cuenta para las kcal', () => {
    const libres = buildReview(kb({ entries: week('2027-01-11', [2, 2, 2, 2, 2, 1, 1], [{}, {}, {}, {}, { comidas_libres: 1, plan_social: true }, { comidas_libres: 1 }, { comidas_libres: 1 }]) })).kcal_filter!;
    expect(libres.verdict).toBe('atipica');
    expect(libres.free_meals).toBe(3);
    expect(libres.social_days).toBe(1);
    expect(libres.atypical).toEqual(['3 comidas libres']);
    expect(libres.lines.join(' ')).toContain('1 día con plan social');
    const visita = buildReview(kb({ trips: [trip({ kind: 'visita', date_from: '2027-01-15', date_to: '2027-01-17' })], entries: week('2027-01-11', [2, 2, 2, 2, 2, 2, 2]) })).kcal_filter!;
    expect(visita.atypical).toEqual(['visita']);
    const enfermo = buildReview(kb({ entries: [...week('2027-01-11', [2, 2, 2, 2, 2, 2, 2]), entry('manana', '2027-01-12', { calidad: 2, etiquetas: ['enfermedad'] })] })).kcal_filter!;
    expect(enfermo.verdict).toBe('atipica');
    expect(enfermo.atypical).toEqual(['enfermedad']);
  });

  it('sueño o estrés malos: el recorte se aplaza una semana', () => {
    const noche = (d: string, calidad: number, estres: number) => entry('manana', d, { calidad, estres });
    const f = buildReview(kb({ entries: [...week('2027-01-11', [2, 2, 2, 2, 2, 2, 2]), noche('2027-01-11', 4, 2), noche('2027-01-12', 4, 2), noche('2027-01-13', 2, 4), noche('2027-01-14', 4, 4)] })).kcal_filter!;
    expect(f.verdict).toBe('limpia');
    expect(f.sleep).toMatchObject({ bad_days: 3, days: 4, bad: true });
    expect(f.lines.join(' ')).toContain('se aplaza 1 semana');
    const ok = buildReview(kb({ entries: [noche('2027-01-11', 4, 4), noche('2027-01-12', 3, 4)] })).kcal_filter!;
    expect(ok.sleep.bad).toBe(false);
  });

  it('semana en curso: dice cuántos días faltan y la racha cuenta hasta la anterior', () => {
    const f = buildReview(kb({ today: '2027-01-14', entries: [...week('2027-01-04', [2, 2, 2, 2, 2, 2, 2]), ...week('2027-01-11', [2, 2, 2])] })).kcal_filter!;
    expect(f.verdict).toBe('incompleta');
    expect(f.lines[0]).toBe('Semana en curso.');
    expect(f.lines.join(' ')).toContain('faltan 4 días por registrar');
    expect(f.clean_streak).toBe(1);
  });
});

function addDaysTest(d: string, k: number) {
  const x = new Date(`${d}T12:00:00Z`);
  x.setUTCDate(x.getUTCDate() + k);
  return x.toISOString().slice(0, 10);
}
