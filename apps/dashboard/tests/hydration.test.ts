import { describe, expect, it } from 'vitest';
import type { Entry } from '@shared/model.ts';
import { dailySums, dayTotals, DEFAULT_SALT_REF_G, formatGrams, formatLiters, menuSalt, parseAmount, recentAverage, saltHighG, sinceLabel } from '../src/hydration';

const e = (date: string, time: string, data: Record<string, unknown>) =>
  ({ id: `${date}-${time}`, form_id: 'h', local_date: date, occurred_at: `${date}T${time}:00Z`, data }) as unknown as Entry;

const entries = [
  e('2027-01-12', '07:00', { agua_ml: 500 }),
  e('2027-01-12', '10:30', { agua_ml: 250 }),
  e('2027-01-12', '12:00', { sal_g: 0.5 }),
  e('2027-01-12', '13:00', { sal_g: 0.1 }),
  e('2027-01-12', '13:05', { sal_g: 0.2 }),
  e('2027-01-11', '09:00', { agua_ml: 1000 }),
  e('2027-01-11', '15:00', { agua_ml: 750, sal_g: 2 }),
];

describe('dayTotals', () => {
  it('suma agua y sal solo del día pedido y recuerda la última bebida', () => {
    expect(dayTotals(entries, '2027-01-12')).toEqual({ waterMl: 750, saltG: 0.8, lastWaterAt: '2027-01-12T10:30:00Z', drinks: 2 });
  });
  it('un día sin registros da ceros', () => {
    expect(dayTotals(entries, '2027-01-13')).toEqual({ waterMl: 0, saltG: 0, lastWaterAt: null, drinks: 0 });
  });
  it('ignora valores que no son números', () => {
    expect(dayTotals([e('2027-01-12', '07:00', { agua_ml: 'mucha', sal_g: null })], '2027-01-12').waterMl).toBe(0);
  });
});

describe('dailySums y recentAverage', () => {
  it('suma por día y en orden', () => {
    expect(dailySums('agua_ml', entries, '2027-01-01', '2027-01-31')).toEqual([
      { date: '2027-01-11', value: 1750 }, { date: '2027-01-12', value: 750 },
    ]);
    expect(dailySums('sal_g', entries, '2027-01-12', '2027-01-12')).toEqual([{ date: '2027-01-12', value: 0.8 }]);
  });
  it('la media cuenta solo los días con registros', () => {
    expect(recentAverage('agua_ml', entries, '2027-01-12')).toEqual({ value: 1250, n: 2 });
    expect(recentAverage('agua_ml', entries, '2027-02-20')).toBeNull();
  });
});

describe('formato', () => {
  it('litros con coma y sin ceros de sobra', () => {
    expect(formatLiters(0)).toBe('0 L');
    expect(formatLiters(800)).toBe('0,8 L');
    expect(formatLiters(1250)).toBe('1,25 L');
    expect(formatLiters(2500)).toBe('2,5 L');
  });
  it('gramos con coma', () => {
    expect(formatGrams(5)).toBe('5 g');
    expect(formatGrams(3.5)).toBe('3,5 g');
  });
  it('tiempo desde la última bebida', () => {
    const now = new Date('2027-01-12T12:30:00Z');
    expect(sinceLabel('2027-01-12T12:29:40Z', now)).toBe('ahora mismo');
    expect(sinceLabel('2027-01-12T12:05:00Z', now)).toBe('hace 25 min');
    expect(sinceLabel('2027-01-12T10:50:00Z', now)).toBe('hace 1 h 40 min');
    expect(sinceLabel('2027-01-12T10:30:00Z', now)).toBe('hace 2 h');
  });
  it('lee cantidades con coma o punto y rechaza lo demás', () => {
    expect(parseAmount('250')).toBe(250);
    expect(parseAmount(' 0,5 ')).toBe(0.5);
    expect(parseAmount('0.5')).toBe(0.5);
    expect(parseAmount('')).toBeNull();
    expect(parseAmount('-3')).toBeNull();
    expect(parseAmount('mucho')).toBeNull();
  });
});

describe('referencia de sal', () => {
  it('6 g de referencia y aviso a partir de 7,5 g (25 % más)', () => {
    expect(DEFAULT_SALT_REF_G).toBe(6);
    expect(saltHighG(6)).toBe(7.5);
    expect(saltHighG(5)).toBe(6.3);
  });
});

describe('menuSalt (sal del menú de hoy)', () => {
  const meal = (recipeKey: string, name = recipeKey) => ({ recipeKey, name });
  it('suma lo que llevan los platos y lo que hay que añadir (menú de Suiza, lunes)', () => {
    const m = menuSalt([meal('batido'), meal('intra', 'Wild Train 65 g'), meal('r1', 'R1 Boloñesa de soja'), meal('merienda'), meal('r2', 'R2 Curry de garbanzos'), meal('aceite_crudo')]);
    expect(m.base).toBe(3.4);
    expect(m.add).toBe(2.5);
    expect(m.known).toBe(true);
    expect(m.dishes.map((d) => d.add)).toEqual([1.5, 1]);
    expect(m.unknown).toEqual([]);
  });
  it('sábado: burritos y pizza ya llevan la sal, no hay que añadir', () => {
    const m = menuSalt([meal('batido'), meal('r6'), meal('merienda'), meal('r7')]);
    expect(m.base).toBe(7.5);
    expect(m.add).toBe(0);
  });
  it('España: 1,5 g por plato de P1 a P3 y el Evocarbs, por su nombre; P4 queda sin estimar', () => {
    const m = menuSalt([meal('intra', 'Evocarbs 2.0, 2 cacitos'), meal('p1', 'P1 Arroz con pollo'), meal('p4', 'P4 Arroz frío con atún')]);
    expect(m.base).toBe(0.9);
    expect(m.add).toBe(1.5);
    expect(m.unknown).toEqual(['P4 Arroz frío con atún']);
  });
  it('sin platos reconocidos no hay estimación del menú', () => {
    const m = menuSalt([meal('e2e_r1'), meal('intra', 'Algo raro')]);
    expect(m.known).toBe(false);
    expect(m.base).toBe(0);
    expect(m.unknown).toHaveLength(2);
  });
});
