import { describe, expect, it } from 'vitest';
import type { Entry, Field } from '@shared/model.ts';
import type { MealsPlan } from '@shared/plans.ts';
import type { Point } from '@shared/stats.ts';
import { loggedDay, measureRows, menuDay, slopePerDay, slotLabel, weekMenu, weeklyRows, weightSummary } from '../src/nutrition';

const plan: MealsPlan = {
  products: [{ key: 'arroz', name: 'Arroz', package: 1000, unit: 'g', storage: 'despensa' }],
  recipes: [
    { key: 'r1', name: 'R1 Boloñesa', kcal: 600, protein: 30, ingredients: [{ product: 'arroz', amount: 80 }], notes: 'Al momento' },
    { key: 'r2', name: 'R2 Curry', kcal: 700, protein: 35, ingredients: [] },
    { key: 'batido', name: 'Batido', ingredients: [] },
  ],
  days: [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
    weekday: weekday as 1,
    kind: weekday === 7 ? 'descanso' : 'pesas',
    meals: [
      { slot: 'batido', recipe: 'batido' },
      { slot: 'comida', recipe: weekday % 2 ? 'r1' : 'r2' },
      { slot: 'cena', recipe: 'r2' },
    ],
  })),
};

describe('menú', () => {
  it('suma kcal y proteína de las comidas con dato y avisa de las que no lo tienen', () => {
    const d = menuDay(plan, '2027-01-11')!; // lunes
    expect(d.weekday).toBe(1);
    expect(d.kcal).toBe(1300);
    expect(d.protein).toBe(65);
    expect(d.missing).toEqual(['Batido']);
    expect(d.meals[1].ingredients).toEqual([{ name: 'Arroz', amount: 80, unit: 'g' }]);
    expect(d.meals[1].recipeNotes).toBe('Al momento');
  });
  it('sin plan o sin ese día de la semana no hay menú', () => {
    expect(menuDay(null, '2027-01-11')).toBeNull();
    expect(menuDay({ ...plan, days: plan.days.slice(1) }, '2027-01-11')).toBeNull();
  });
  it('la semana separa lo que cambia (columnas) de lo que es siempre igual', () => {
    const w = weekMenu(() => plan, '2027-01-11');
    expect(w.days).toHaveLength(7);
    expect(w.varying).toEqual(['comida']); // la cena es siempre R2, el batido siempre el mismo
    expect(w.constant.map((c) => c.slot)).toEqual(['batido', 'cena']);
  });
  it('cada día usa el plan que rige ese día (cambio de versión a mitad de semana)', () => {
    const other: MealsPlan = { ...plan, days: plan.days.map((d) => ({ ...d, meals: [{ slot: 'comida', recipe: 'r1' }] })) };
    const w = weekMenu((d) => (d >= '2027-01-13' ? other : plan), '2027-01-11');
    expect(w.days[1]!.meals).toHaveLength(3);
    expect(w.days[2]!.meals).toHaveLength(1);
  });
  it('un hueco que falta en el primer día (otro plan, o sin intra) no rompe la semana', () => {
    const other: MealsPlan = { ...plan, days: plan.days.map((d) => ({ ...d, meals: [{ slot: 'comida', recipe: 'r1' }] })) };
    const w = weekMenu((d) => (d < '2027-01-13' ? other : plan), '2027-01-11');
    expect(w.constant.map((c) => c.slot)).toContain('batido');
    expect(w.constant.find((c) => c.slot === 'batido')!.name).toBe('Batido');
  });
  it('slotLabel conoce los huecos habituales y pone mayúscula a los demás', () => {
    expect(slotLabel('intra')).toBe('Durante las pesas');
    expect(slotLabel('post_entreno')).toBe('Post entreno');
  });
});

const e = (date: string, time: string, data: Record<string, unknown>) =>
  ({ id: `${date}${time}`, form_id: 'f', local_date: date, occurred_at: `${date}T${time}:00Z`, data }) as unknown as Entry;

describe('registrado', () => {
  it('toma el último registro del día y deja a null lo que no se anotó', () => {
    const l = loggedDay([e('2027-01-11', '09:00', { kcal: 2000, menu: 'casi' }), e('2027-01-11', '21:00', { kcal: 2250, proteina: 110, menu: 'si' })], '2027-01-11');
    expect(l).toEqual({ kcal: 2250, protein: 110, followed: 'si' });
    expect(loggedDay([], '2027-01-11')).toBeNull();
    expect(loggedDay([e('2027-01-11', '09:00', { hambre: 3 })], '2027-01-11')).toEqual({ kcal: null, protein: null, followed: null });
  });
});

const series = (start: string, values: number[]): Point[] => values.map((value, i) => ({ date: new Date(Date.parse(`${start}T12:00:00Z`) + i * 86400000).toISOString().slice(0, 10), value }));

describe('peso', () => {
  it('pendiente de una recta exacta', () => {
    expect(slopePerDay(series('2027-01-04', [70, 69.9, 69.8, 69.7]))).toBeCloseTo(-0.1, 10);
    expect(slopePerDay(series('2027-01-04', [70]))).toBeNull();
  });
  it('medias de 7 días, cambio y ritmo por semana', () => {
    // 28 días bajando 0,05 kg/día (0,35 kg/semana), del 4 de enero al 31.
    const s = series('2027-01-04', Array.from({ length: 28 }, (_, i) => 75 - i * 0.05));
    const w = weightSummary(s, '2027-01-31');
    expect(w.n7).toBe(7);
    expect(w.avg7).toBeCloseTo(75 - 0.05 * 24, 6);
    expect(w.delta).toBeCloseTo(-0.35, 6);
    expect(w.ratePerWeek).toBeCloseTo(-0.35, 6);
    expect(w.ratePct!).toBeLessThan(0);
    expect(w.last).toEqual({ date: '2027-01-31', value: 75 - 27 * 0.05 });
    expect(w.min!.date).toBe('2027-01-31');
    expect(w.max!.date).toBe('2027-01-04');
  });
  it('con pocos datos no hay ritmo ni comparación', () => {
    const w = weightSummary(series('2027-01-04', [74, 73.9, 74.1]), '2027-01-06');
    expect(w.ratePerWeek).toBeNull();
    expect(w.delta).toBeNull();
    expect(w.avg7).toBeCloseTo(74, 6);
    expect(weightSummary([], '2027-01-06')).toMatchObject({ last: null, avg7: null, ratePerWeek: null, min: null });
  });
  it('sin dos semanas de recorrido tampoco se inventa un ritmo', () => {
    const w = weightSummary(series('2027-01-04', [74, 73.9, 73.8, 73.7, 73.6, 73.5, 73.4, 73.3]), '2027-01-11');
    expect(w.ratePerWeek).toBeNull(); // 8 lecturas pero solo 7 días de recorrido
  });
});

describe('semana a semana', () => {
  it('medias por semana de lunes a domingo y cambio con la anterior', () => {
    const weight = [...series('2027-01-04', [74, 74, 74]), ...series('2027-01-11', [73.4, 73.6])];
    const kcal = series('2027-01-11', [2200, 2300]);
    const rows = weeklyRows(weight, kcal, [], '2027-01-12', 3);
    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ start: '2027-01-11', end: '2027-01-12', current: true, weightDays: 2, kcalDays: 2 });
    expect(rows[0].weight).toBeCloseTo(73.5, 6);
    expect(rows[0].weightDelta).toBeCloseTo(-0.5, 6);
    expect(rows[0].kcal).toBe(2250);
    expect(rows[0].protein).toBeNull();
    expect(rows[1]).toMatchObject({ start: '2027-01-04', end: '2027-01-10', current: false, weight: 74, weightDays: 3, weightDelta: null });
    expect(rows[2].weight).toBeNull();
  });
});

describe('medidas', () => {
  const field = (key: string, sort: number, extra: Partial<Field> = {}) =>
    ({ id: key, form_id: 'c', key, label: key, type: 'number', unit: 'cm', options: [], columns: [], sort_order: sort, status: 'active', ...extra }) as unknown as Field;
  const fields = [field('cintura', 1), field('pecho', 2), field('cuello', 3), field('nota', 4, { type: 'text' })];
  it('última, anterior y primera por punto; los puntos sin lecturas no salen', () => {
    const rows = measureRows(fields, [
      e('2027-01-04', '08:00', { cintura: 84, pecho: 100 }),
      e('2027-01-11', '08:00', { cintura: 83.5 }),
      e('2027-01-18', '08:00', { cintura: 82.8, nota: 'x' }),
    ], '2027-01-18');
    expect(rows.map((r) => r.field.key)).toEqual(['cintura', 'pecho']);
    expect(rows[0].last).toEqual({ date: '2027-01-18', value: 82.8 });
    expect(rows[0].deltaPrev).toBeCloseTo(-0.7, 6);
    expect(rows[0].deltaFirst).toBeCloseTo(-1.2, 6);
    expect(rows[1].deltaPrev).toBeNull(); // una sola lectura
  });
  it('sin registros no hay filas', () => {
    expect(measureRows(fields, [], '2027-01-18')).toEqual([]);
  });
});
