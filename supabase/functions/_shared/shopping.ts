// Despensa y lista de la compra a partir del menú.
// Stock estimado = último recuento + compras y ajustes posteriores − lo que el menú gasta cada día
// desde el recuento (los días marcados "fuera de casa" no gastan). Lo que falta = lo que el menú
// necesita desde la entrega hasta la siguiente (más un margen) − lo que quedará al llegar el pedido.
import { addDays } from './stats.ts';
import type { MealsPlan, Product, Weekday } from './plans.ts';
import { isoWeekday } from './plans.ts';

export interface StockMove {
  product: string;
  kind: 'count' | 'purchase' | 'adjust';
  qty: number;
  occurred_at: string;
  local_date: string;
}

/** Consumo de un día de la semana por producto (una ración de cada comida del menú). */
export function dailyUse(plan: MealsPlan, wd: Weekday): Map<string, number> {
  const out = new Map<string, number>();
  const day = plan.days.find((d) => d.weekday === wd);
  for (const m of day?.meals ?? []) {
    const r = plan.recipes.find((x) => x.key === m.recipe);
    for (const g of r?.ingredients ?? []) out.set(g.product, (out.get(g.product) ?? 0) + g.amount);
  }
  return out;
}

/**
 * Menú que rige cada día (null = ese día no se come de la despensa, p. ej. antes del primer menú).
 * Permite que el consumo cruce un cambio de versión del menú.
 */
export type MenuAt = (date: string) => MealsPlan | null;

/** Consumo total entre dos fechas incluidas, saltando los días fuera de casa. */
export function useBetween(plan: MealsPlan | MenuAt, from: string, to: string, away: Set<string> = new Set()): Map<string, number> {
  const out = new Map<string, number>();
  const cache = new Map<MealsPlan, Map<Weekday, Map<string, number>>>();
  for (let d = from; d <= to; d = addDays(d, 1)) {
    if (away.has(d)) continue;
    const menu = typeof plan === 'function' ? plan(d) : plan;
    if (!menu) continue;
    const wd = isoWeekday(d);
    if (!cache.has(menu)) cache.set(menu, new Map());
    const byDay = cache.get(menu)!;
    if (!byDay.has(wd)) byDay.set(wd, dailyUse(menu, wd));
    for (const [k, v] of byDay.get(wd)!) out.set(k, (out.get(k) ?? 0) + v);
  }
  return out;
}

/** Menú por día a partir de las versiones: la que rige ese día, o nada antes de la primera. */
export function menuAtFrom(rows: { kind: string; valid_from: string; status: string; version: number; content: unknown }[]): MenuAt {
  const own = rows.filter((r) => r.kind === 'meals' && r.status === 'active')
    .sort((a, b) => b.valid_from.localeCompare(a.valid_from) || b.version - a.version);
  return (date) => (own.find((r) => r.valid_from <= date)?.content as MealsPlan | undefined) ?? null;
}

export interface StockLine {
  product: Product;
  /** Cantidad estimada en la unidad del producto (puede ser negativa si el recuento es viejo). */
  qty: number | null;
  /** Fecha del último recuento, o null si nunca se contó. */
  counted: string | null;
  /** Consumo medio diario según el menú. */
  perDay: number;
  /** Días que dura lo que hay, o null si no se consume. */
  daysLeft: number | null;
}

/** Stock de los productos de `plan`; el consumo usa `menu` (por defecto, `plan` todos los días). */
export function estimateStock(plan: MealsPlan, moves: StockMove[], today: string, away: Set<string> = new Set(), menu: MealsPlan | MenuAt = plan): StockLine[] {
  const week = useBetween(plan, addDays(today, -6), today);
  return plan.products.map((p) => {
    const mine = moves.filter((m) => m.product === p.key).sort((a, b) => a.occurred_at.localeCompare(b.occurred_at));
    const perDay = (week.get(p.key) ?? 0) / 7;
    if (!mine.length) return { product: p, qty: null, counted: null, perDay, daysLeft: null };
    let lastCount = -1;
    mine.forEach((m, i) => { if (m.kind === 'count') lastCount = i; });
    const base = lastCount >= 0 ? mine[lastCount] : mine[0];
    let qty = lastCount >= 0 ? base.qty : 0;
    for (const m of mine.slice(lastCount >= 0 ? lastCount + 1 : 0)) qty += m.qty;
    // El día del recuento se da por gastado ya; se restan los días siguientes hasta hoy incluido.
    if (base.local_date < today) qty -= useBetween(menu, addDays(base.local_date, 1), today, away).get(p.key) ?? 0;
    const daysLeft = perDay > 0 ? Math.max(0, qty) / perDay : null;
    return { product: p, qty, counted: lastCount >= 0 ? base.local_date : null, perDay, daysLeft };
  });
}

export interface NeedLine {
  product: Product;
  /** Cantidad que hará falta en el periodo del pedido. */
  need: number;
  /** Lo que quedará cuando llegue el pedido. */
  atDelivery: number;
  missing: number;
  packages: number;
  cost: number | null;
  /** Sin recuento: se ha supuesto que no hay nada. */
  unknown: boolean;
}

export interface ShoppingList {
  delivery: string;
  until: string;
  lines: NeedLine[];
  total: number;
  /** Productos de otras tiendas (pedido aparte). */
  other: NeedLine[];
}

function needLines(stock: StockLine[], before: Map<string, number>, during: Map<string, number>): NeedLine[] {
  const out: NeedLine[] = [];
  for (const s of stock) {
    const p = s.product;
    const need = during.get(p.key) ?? 0;
    if (need <= 0) continue;
    const now = s.qty ?? 0;
    const atDelivery = Math.max(0, now - (before.get(p.key) ?? 0));
    const missing = Math.max(0, need - atDelivery);
    const packages = missing <= p.package * 0.1 ? 0 : Math.ceil(missing / p.package - 0.1);
    out.push({
      product: p, need, atDelivery, missing, packages,
      cost: p.price !== undefined ? Math.round(packages * p.price * 100) / 100 : null,
      unknown: s.qty === null,
    });
  }
  return out;
}

const sumCost = (lines: NeedLine[]) => Math.round(lines.reduce((a, l) => a + (l.cost ?? 0), 0) * 100) / 100;
const usedBefore = (plan: MealsPlan | MenuAt, today: string, day: string, away: Set<string>) =>
  (day > addDays(today, 1) ? useBetween(plan, addDays(today, 1), addDays(day, -1), away) : new Map<string, number>());

/** Productos frescos que se compran en la tienda cada semana, fuera del pedido. */
export const boughtInStore = (p: Product) => p.buy === 'tienda';

/**
 * Lo que falta para el pedido que llega el día `delivery` y cubre `cover` días más `buffer` de margen.
 * Un faltante menor del 10 % de un envase no se compra. Los productos de tienda van en storeList.
 */
export function shoppingList(plan: MealsPlan, stock: StockLine[], today: string, delivery: string, opts: { cover?: number; buffer?: number; away?: Set<string>; menu?: MenuAt } = {}): ShoppingList {
  const cover = opts.cover ?? plan.cover_days ?? 14;
  const buffer = opts.buffer ?? plan.buffer_days ?? 2;
  const away = opts.away ?? new Set<string>();
  const until = addDays(delivery, cover + buffer - 1);
  const menu = opts.menu ?? plan;
  const all = needLines(stock.filter((s) => !boughtInStore(s.product)), usedBefore(menu, today, delivery, away), useBetween(menu, delivery, until, away));
  const mainShop = plan.shop;
  const isOther = (l: NeedLine) => Boolean(mainShop && l.product.shop && l.product.shop !== mainShop);
  const lines = all.filter((l) => !isOther(l));
  return { delivery, until, lines, total: sumCost(lines), other: all.filter(isOther) };
}

export interface StoreList {
  day: string;
  until: string;
  lines: NeedLine[];
  total: number;
}

/**
 * Lo que hay que comprar en la tienda el día `day` (hoy o después) para las comidas de ese día y los
 * siguientes hasta la próxima compra (store_every_days, 7 por defecto). El stock de hoy ya descuenta
 * las comidas de hoy, así que si la compra es hoy se suman de vuelta: lo comprado hoy también es para hoy.
 */
export function storeList(plan: MealsPlan, stock: StockLine[], today: string, day: string, opts: { every?: number; away?: Set<string>; menu?: MenuAt } = {}): StoreList {
  const every = opts.every ?? plan.store_every_days ?? 7;
  const away = opts.away ?? new Set<string>();
  const until = addDays(day, every - 1);
  const menu = opts.menu ?? plan;
  const before = day > today
    ? usedBefore(menu, today, day, away)
    : new Map([...useBetween(menu, today, today, away)].map(([k, v]) => [k, -v] as [string, number]));
  const lines = needLines(stock.filter((s) => boughtInStore(s.product)), before, useBetween(menu, day, until, away));
  return { day, until, lines, total: sumCost(lines) };
}

/** "1,5 envases (450 g)" o "8 ud". */
export function formatQty(p: Pick<Product, 'package' | 'unit' | 'package_label'>, qty: number): string {
  const n = (x: number, d = 1) => (Math.round(x * 10 ** d) / 10 ** d).toLocaleString('es-ES');
  if (p.unit === 'ud' && p.package === 1) return `${n(qty, 0)} ud`;
  const packs = qty / p.package;
  return `${n(packs)} ${p.package_label ?? 'env.'} (${n(qty, 0)} ${p.unit})`;
}
