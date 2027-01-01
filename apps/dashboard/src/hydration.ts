// Agua y sal: totales del día a partir de los registros sueltos (cada toque es un registro) y textos.
// Puro y sin red, para poder probarlo. El cuestionario es nutricion/hidratacion (campos agua_ml y sal_g).
import type { Entry } from '@shared/model.ts';
import { addDays, type Point } from '@shared/stats.ts';

export const HYDRATION_AREA = 'nutricion';
export const HYDRATION_FORM = 'hidratacion';

/**
 * Valores de referencia si aún no se han guardado objetivos: 2,5 L de bebida (rango 2,0-2,8 según el día) y
 * 6 g de sal total (rango 5-7). Vienen de nutricion/17; son una referencia, no un límite médico.
 */
export const DEFAULT_WATER_GOAL_ML = 2500;
export const DEFAULT_SALT_REF_G = 6;

/** A partir de cuántos gramos se avisa «por encima»: 25 % sobre la referencia (7,5 g con 6 g). Un día alto no se compensa. */
export const saltHighG = (refG: number) => Math.round(refG * 1.25 * 10) / 10;

/** Sal que añadir por ración en el menú v0.5b (Suiza) y por plato en la semana de España (nutricion/17 §3-4). */
export const SALT_PER_DISH: { dish: string; add: string; total: string }[] = [
  { dish: 'R1 Boloñesa', add: '1,5 g (¼ cdta)', total: '1,7 g' },
  { dish: 'R2 Curry de garbanzos', add: '1 g (pizca grande)', total: '1,8 g' },
  { dish: 'R3 Lentejas', add: '0,5 g (pizca)', total: '1,9 g' },
  { dish: 'R4 Chili', add: '0,3 g (media pizca)', total: '1,9 g' },
  { dish: 'R5 Bowl de tofu', add: '1,2 g (⅕ cdta)', total: '1,6 g' },
  { dish: 'R6 Burritos', add: 'nada', total: '2,8 g' },
  { dish: 'R7 Pizza', add: 'nada', total: '4 g' },
];

/** Toques rápidos. */
export const WATER_STEPS_ML = [250, 500];
export const SALT_STEPS_G = [0.5, 1, 2];

export interface DayTotals {
  waterMl: number;
  saltG: number;
  /** Momento del último registro de agua del día (ISO), o null. */
  lastWaterAt: string | null;
  drinks: number;
}

const num = (v: unknown): number => (typeof v === 'number' && Number.isFinite(v) ? v : 0);
/** Suma sin arrastrar errores de coma flotante (0,1 + 0,2). */
const round1 = (v: number) => Math.round(v * 10) / 10;

/** Totales de un día. `entries` son versiones vigentes (lo que devuelve la vista api.entries). */
export function dayTotals(entries: Entry[], date: string): DayTotals {
  let waterMl = 0;
  let saltG = 0;
  let drinks = 0;
  let lastWaterAt: string | null = null;
  for (const e of entries) {
    if (e.local_date !== date) continue;
    const w = num(e.data.agua_ml);
    if (w > 0) {
      waterMl += w;
      drinks += 1;
      if (!lastWaterAt || e.occurred_at > lastWaterAt) lastWaterAt = e.occurred_at;
    }
    saltG += num(e.data.sal_g);
  }
  return { waterMl, saltG: round1(saltG), lastWaterAt, drinks };
}

/** Suma por día de un campo (ml o g), en orden de fecha; los días sin registros no aparecen. */
export function dailySums(key: 'agua_ml' | 'sal_g', entries: Entry[], from: string, to: string): Point[] {
  const byDay = new Map<string, number>();
  for (const e of entries) {
    if (e.local_date < from || e.local_date > to) continue;
    const v = num(e.data[key]);
    if (v > 0) byDay.set(e.local_date, (byDay.get(e.local_date) ?? 0) + v);
  }
  return [...byDay.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, value: key === 'sal_g' ? round1(value) : value }));
}

/** Media diaria de los días con registros en los últimos `days` días (hasta `today` incluido), o null si no hay ninguno. */
export function recentAverage(key: 'agua_ml' | 'sal_g', entries: Entry[], today: string, days = 7): { value: number; n: number } | null {
  const sums = dailySums(key, entries, addDays(today, -(days - 1)), today);
  if (!sums.length) return null;
  return { value: sums.reduce((a, p) => a + p.value, 0) / sums.length, n: sums.length };
}

/** 1250 → «1,25 L»; 800 → «0,8 L»; 2500 → «2,5 L». */
export function formatLiters(ml: number): string {
  const l = Math.round(ml) / 1000;
  return `${String(Number(l.toFixed(2))).replace('.', ',')} L`;
}

/** 3.5 → «3,5 g»; 5 → «5 g». */
export function formatGrams(g: number): string {
  return `${String(round1(g)).replace('.', ',')} g`;
}

/** «hace 25 min», «hace 1 h 40 min» (a partir de dos instantes ISO). */
export function sinceLabel(fromIso: string, now: Date): string {
  const mins = Math.max(0, Math.floor((now.getTime() - new Date(fromIso).getTime()) / 60000));
  if (mins < 1) return 'ahora mismo';
  if (mins < 60) return `hace ${mins} min`;
  const h = Math.floor(mins / 60);
  const m = mins % 60;
  return m ? `hace ${h} h ${String(m).padStart(2, '0')} min` : `hace ${h} h`;
}

/** Lee «250», «0,5» o «0.5» de un campo de texto; null si no es un número positivo. */
export function parseAmount(text: string): number | null {
  const n = Number(text.trim().replace(',', '.'));
  return Number.isFinite(n) && n > 0 ? n : null;
}

// ---------------------------------------------------------------------------
// Sal del menú de hoy (nutricion/17 §3-4): lo que llevan los platos y lo que hay que añadir
// ---------------------------------------------------------------------------

/** Sal (g) que lleva un plato tal cual (`base`) y la que nutrición dice añadir (`add`), por ración. */
const SALT_BY_RECIPE: Record<string, { base: number; add: number }> = {
  r1: { base: 0.2, add: 1.5 }, r2: { base: 0.8, add: 1 }, r3: { base: 1.4, add: 0.5 }, r4: { base: 1.6, add: 0.3 },
  r5: { base: 0.4, add: 1.2 }, r6: { base: 2.8, add: 0 }, r7: { base: 4, add: 0 },
  batido: { base: 0.5, add: 0 }, merienda: { base: 0.2, add: 0 }, aceite_crudo: { base: 0, add: 0 },
  // España (nutricion/03d): el arroz, el pollo y la patata no llevan sal; ≈ 1,5 g por plato de P1, P2 y P3.
  p1: { base: 0, add: 1.5 }, p2: { base: 0, add: 1.5 }, p3: { base: 0, add: 1.5 },
};

export interface MenuSalt {
  /** Sal que llevan los platos reconocidos de hoy, sin añadir nada (estimación, ±0,5 g al día). */
  base: number;
  /** Sal que conviene añadir hoy según nutrición. */
  add: number;
  /** Lo que hay que añadir en cada plato. */
  dishes: { name: string; add: number }[];
  /** Hay al menos un plato reconocido: solo entonces la estimación del menú tiene sentido. */
  known: boolean;
  /** Platos que no se han podido estimar (no suman). */
  unknown: string[];
}

/** Sal de los platos de un día de menú. `intra` depende del producto (Wild Train o Evocarbs), por su nombre. */
export function menuSalt(meals: { recipeKey: string; name: string }[]): MenuSalt {
  let base = 0;
  let add = 0;
  let known = false;
  const dishes: MenuSalt['dishes'] = [];
  const unknown: string[] = [];
  for (const m of meals) {
    const intra = m.recipeKey === 'intra' ? (/wild/i.test(m.name) ? { base: 1.7, add: 0 } : /evocarbs/i.test(m.name) ? { base: 0.86, add: 0 } : undefined) : undefined;
    const t = SALT_BY_RECIPE[m.recipeKey] ?? intra;
    if (!t) { unknown.push(m.name); continue; }
    known = true;
    base += t.base;
    add += t.add;
    if (t.add > 0) dishes.push({ name: m.name, add: t.add });
  }
  return { base: round1(base), add: round1(add), dishes, known, unknown };
}
