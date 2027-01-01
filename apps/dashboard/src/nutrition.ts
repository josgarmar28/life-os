// Nutrición: menú de la semana, peso semana a semana y medidas. Puro y sin red, para poder probarlo.
// Separa lo que dice el plan (kcal y proteína del menú, que son datos del plan) de lo que él registra
// (estimaciones) y de lo que se calcula aquí (medias, diferencias y ritmo).
import type { Entry, Field } from '@shared/model.ts';
import { addDays, fieldSeries, mean, weekStart, type Point } from '@shared/stats.ts';
import { isoWeekday, type MealDay, type MealsPlan, type Weekday } from '@shared/plans.ts';

export const NUTRITION_AREA = 'nutricion';
export const NUTRITION_DAY_FORM = 'dia';
export const BODY_AREA = 'cuerpo';
export const WEIGHT_FORM = 'peso';
export const TAPE_FORM = 'cinta';

// ---------------------------------------------------------------------------
// Menú de un día y de la semana
// ---------------------------------------------------------------------------

/** Nombre legible de cada hueco del menú; los que no se conocen se enseñan con su propio nombre. */
const SLOT_LABEL: Record<string, string> = {
  batido: 'Batido', intra: 'Durante las pesas', comida: 'Comida', almuerzo: 'Almuerzo', merienda: 'Merienda', cena: 'Cena', aceite: 'Aceite',
  desayuno: 'Desayuno', snack: 'Snack',
};
export function slotLabel(slot: string): string {
  return SLOT_LABEL[slot] ?? (slot ? slot[0].toUpperCase() + slot.slice(1).replace(/_/g, ' ') : slot);
}

export interface MenuMeal {
  slot: string;
  time?: string;
  recipeKey: string;
  /** Nombre de la receta (o su clave si el plan no la define). */
  name: string;
  kcal: number | null;
  protein: number | null;
  note?: string;
  ingredients: { name: string; amount: number; unit: string }[];
  recipeNotes?: string;
}

export interface MenuDay {
  date: string;
  weekday: Weekday;
  kind?: MealDay['kind'];
  meals: MenuMeal[];
  /** Suma de lo que el plan da por comida; solo cuentan las comidas con dato. */
  kcal: number;
  protein: number;
  /** Huecos del día (batido, merienda…) sin kcal o proteína en el plan: no entran en la suma. */
  missing: string[];
}

/** El menú de `date` según el plan que rige ese día, o null si el plan no tiene ese día de la semana. */
export function menuDay(plan: MealsPlan | null, date: string): MenuDay | null {
  if (!plan) return null;
  const weekday = isoWeekday(date);
  const day = plan.days.find((d) => d.weekday === weekday);
  if (!day) return null;
  const meals: MenuMeal[] = day.meals.map((m) => {
    const r = plan.recipes.find((x) => x.key === m.recipe);
    return {
      slot: m.slot,
      time: m.time,
      recipeKey: m.recipe,
      name: r?.name ?? m.recipe,
      kcal: typeof r?.kcal === 'number' ? r.kcal : null,
      protein: typeof r?.protein === 'number' ? r.protein : null,
      note: m.note,
      ingredients: (r?.ingredients ?? []).map((g) => {
        const p = plan.products.find((x) => x.key === g.product);
        return { name: p?.name ?? g.product, amount: g.amount, unit: p?.unit ?? '' };
      }),
      recipeNotes: r?.notes,
    };
  });
  const missing = meals.filter((m) => m.kcal === null || m.protein === null).map((m) => slotLabel(m.slot));
  return {
    date,
    weekday,
    kind: day.kind,
    meals,
    kcal: meals.reduce((s, m) => s + (m.kcal ?? 0), 0),
    protein: meals.reduce((s, m) => s + (m.protein ?? 0), 0),
    missing,
  };
}

export interface WeekMenu {
  days: (MenuDay | null)[];
  /** Huecos que cambian de un día a otro (columnas de la tabla). */
  varying: string[];
  /** Huecos con la misma receta siempre que aparecen: (hueco, receta). */
  constant: { slot: string; name: string }[];
}

/** Los siete días de la semana que empieza en `ws`, cada uno con el plan que rige ese día. */
export function weekMenu(menuAt: (date: string) => MealsPlan | null, ws: string): WeekMenu {
  const days = Array.from({ length: 7 }, (_, i) => menuDay(menuAt(addDays(ws, i)), addDays(ws, i)));
  const slots: string[] = [];
  for (const d of days) for (const m of d?.meals ?? []) if (!slots.includes(m.slot)) slots.push(m.slot);
  const varying: string[] = [];
  const constant: { slot: string; name: string }[] = [];
  for (const slot of slots) {
    const recipes = days.map((d) => d?.meals.find((m) => m.slot === slot)?.recipeKey ?? null);
    const present = recipes.filter((r): r is string => r !== null);
    const same = present.every((r) => r === present[0]);
    if (same && present.length > 1) {
      const first = days.flatMap((d) => d?.meals ?? []).find((m) => m.slot === slot)!;
      constant.push({ slot, name: first.name });
    } else varying.push(slot);
  }
  return { days, varying, constant };
}

/** Lo que registró él un día en «Día de comida» (estimaciones). */
export interface LoggedDay {
  kcal: number | null;
  protein: number | null;
  followed: string | null;
}

export function loggedDay(entries: Entry[], date: string): LoggedDay | null {
  const own = entries.filter((e) => e.local_date === date);
  if (!own.length) return null;
  const last = [...own].sort((a, b) => b.occurred_at.localeCompare(a.occurred_at))[0];
  const num = (v: unknown) => (typeof v === 'number' && Number.isFinite(v) ? v : null);
  return { kcal: num(last.data.kcal), protein: num(last.data.proteina), followed: typeof last.data.menu === 'string' ? last.data.menu : null };
}

// ---------------------------------------------------------------------------
// Peso
// ---------------------------------------------------------------------------

export interface WeightSummary {
  last: Point | null;
  /** Media de los últimos 7 días (con los días que tienen dato) y cuántos días la forman. */
  avg7: number | null;
  n7: number;
  /** Media de los 7 días anteriores y diferencia con la actual. */
  avgPrev7: number | null;
  delta: number | null;
  /** Ritmo de las últimas 4 semanas (kg por semana) por mínimos cuadrados; null si hay pocos datos. */
  ratePerWeek: number | null;
  ratePct: number | null;
  rateDays: number;
  min: Point | null;
  max: Point | null;
}

const DAY_MS = 86_400_000;

/** Pendiente (valor por día) de una recta por mínimos cuadrados. */
export function slopePerDay(points: Point[]): number | null {
  if (points.length < 2) return null;
  const x0 = Date.parse(points[0].date);
  const xs = points.map((p) => (Date.parse(p.date) - x0) / DAY_MS);
  const mx = mean(xs)!;
  const my = mean(points.map((p) => p.value))!;
  let num = 0;
  let den = 0;
  points.forEach((p, i) => { num += (xs[i] - mx) * (p.value - my); den += (xs[i] - mx) ** 2; });
  return den === 0 ? null : num / den;
}

/** Mínimo de lecturas y de días entre la primera y la última para hablar de ritmo. */
export const RATE_MIN_POINTS = 6;
export const RATE_MIN_SPAN_DAYS = 14;

export function weightSummary(series: Point[], today: string): WeightSummary {
  const upto = series.filter((p) => p.date <= today);
  const inWindow = (from: string, to: string) => upto.filter((p) => p.date >= from && p.date <= to).map((p) => p.value);
  const cur = inWindow(addDays(today, -6), today);
  const prev = inWindow(addDays(today, -13), addDays(today, -7));
  const avg7 = mean(cur);
  const avgPrev7 = mean(prev);
  const recent = upto.filter((p) => p.date >= addDays(today, -27));
  const span = recent.length ? (Date.parse(recent[recent.length - 1].date) - Date.parse(recent[0].date)) / DAY_MS : 0;
  const slope = recent.length >= RATE_MIN_POINTS && span >= RATE_MIN_SPAN_DAYS ? slopePerDay(recent) : null;
  const ratePerWeek = slope === null ? null : slope * 7;
  const ref = mean(recent.map((p) => p.value));
  const sorted = [...upto].sort((a, b) => a.value - b.value);
  return {
    last: upto.length ? upto[upto.length - 1] : null,
    avg7,
    n7: cur.length,
    avgPrev7,
    delta: avg7 !== null && avgPrev7 !== null ? avg7 - avgPrev7 : null,
    ratePerWeek,
    ratePct: ratePerWeek !== null && ref ? (ratePerWeek / ref) * 100 : null,
    rateDays: Math.round(span),
    min: sorted[0] ?? null,
    max: sorted[sorted.length - 1] ?? null,
  };
}

export interface WeekRow {
  /** Lunes de la semana y último día contado (hoy en la semana en curso). */
  start: string;
  end: string;
  current: boolean;
  weight: number | null;
  weightDays: number;
  /** Diferencia con la media de la semana anterior (si ambas tienen peso). */
  weightDelta: number | null;
  kcal: number | null;
  kcalDays: number;
  protein: number | null;
  proteinDays: number;
}

/** Las últimas `weeks` semanas (de lunes a domingo), de la más reciente a la más antigua. */
export function weeklyRows(weight: Point[], kcal: Point[], protein: Point[], today: string, weeks = 8): WeekRow[] {
  const thisWeek = weekStart(today);
  const avgOf = (series: Point[], from: string, to: string) => {
    const v = series.filter((p) => p.date >= from && p.date <= to).map((p) => p.value);
    return { value: mean(v), n: v.length };
  };
  const rows: WeekRow[] = [];
  for (let i = 0; i <= weeks; i++) {
    const start = addDays(thisWeek, -7 * i);
    const end = i === 0 ? today : addDays(start, 6);
    const w = avgOf(weight, start, end);
    const k = avgOf(kcal, start, end);
    const p = avgOf(protein, start, end);
    rows.push({ start, end, current: i === 0, weight: w.value, weightDays: w.n, weightDelta: null, kcal: k.value, kcalDays: k.n, protein: p.value, proteinDays: p.n });
  }
  // La semana extra solo sirve para comparar con la anterior.
  for (let i = 0; i < rows.length - 1; i++) {
    const a = rows[i].weight;
    const b = rows[i + 1].weight;
    rows[i].weightDelta = a !== null && b !== null ? a - b : null;
  }
  return rows.slice(0, weeks);
}

// ---------------------------------------------------------------------------
// Medidas con cinta
// ---------------------------------------------------------------------------

export interface MeasureRow {
  field: Field;
  series: Point[];
  last: Point | null;
  prev: Point | null;
  first: Point | null;
  /** Último menos el anterior y último menos el primero (en la unidad del campo). */
  deltaPrev: number | null;
  deltaFirst: number | null;
}

/** Una fila por punto medido que tenga al menos una lectura, en el orden del formulario. */
export function measureRows(fields: Field[], entries: Entry[], today: string): MeasureRow[] {
  return fields
    .filter((f) => f.status === 'active' && (f.type === 'number' || f.type === 'integer'))
    .sort((a, b) => a.sort_order - b.sort_order)
    .map((field) => {
      const series = fieldSeries(field, entries, undefined, today);
      const last = series.length ? series[series.length - 1] : null;
      const prev = series.length > 1 ? series[series.length - 2] : null;
      const first = series.length > 1 ? series[0] : null;
      return {
        field, series, last, prev, first,
        deltaPrev: last && prev ? last.value - prev.value : null,
        deltaFirst: last && first ? last.value - first.value : null,
      };
    })
    .filter((r) => r.last !== null);
}

// ---------------------------------------------------------------------------
// Formato
// ---------------------------------------------------------------------------

const nf = (v: number, d: number) => v.toLocaleString('es-ES', { minimumFractionDigits: d, maximumFractionDigits: d });
/** "73,4 kg". */
export const fmtKg = (v: number) => `${nf(v, 1)} kg`;
/** "+0,3" / "−0,4" / "0,0" con un decimal (diferencias de peso y medidas). */
export function fmtSigned(v: number, d = 1, unit = ''): string {
  const r = Math.round(v * 10 ** d) / 10 ** d;
  const sign = r > 0 ? '+' : r < 0 ? '−' : '';
  return `${sign}${nf(Math.abs(r), d)}${unit ? ` ${unit}` : ''}`;
}
export const fmtInt = (v: number) => Math.round(v).toLocaleString('es-ES');

/** "11 ene" a partir de YYYY-MM-DD. */
export function shortDay(date: string): string {
  return new Intl.DateTimeFormat('es-ES', { day: 'numeric', month: 'short', timeZone: 'UTC' }).format(new Date(`${date}T12:00:00Z`)).replace('.', '');
}
