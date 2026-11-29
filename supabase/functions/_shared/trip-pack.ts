// Maleta del viaje: de las noches, los días de gimnasio y la estación a «qué necesitas», «qué ya tienes allí»,
// «qué falta» y una propuesta de qué llevar desde el armario de casa. Código determinista, sin IA: lo usa el
// dashboard y, más adelante, el conector. Las cantidades salen de la propuesta aprobada
// (life-os/dashboard/viaje/01-propuesta-maleta-v0.1.md) y sus respuestas del 29-nov: lavadora en Utrera,
// una equipación de gimnasio por sesión y mochila de mano.
import type { Closet, Garment } from './wardrobe.ts';
import { isoWeekday } from './plans.ts';
import type { TripPlan } from './trip.ts';

export type PackKey = 'underwear' | 'socks' | 'gym' | 'tops' | 'bottoms' | 'layer' | 'outer' | 'shoes';

export interface PackOptions {
  /** Hay lavadora allí: en viajes largos no hace falta una prenda por noche. */
  washer: boolean;
  /** Tope de prendas en la mochila (las puestas durante el viaje y los lotes de calcetines/ropa interior cuentan 1 o 0). */
  cap: number;
}
export const PACK_DEFAULTS: PackOptions = { washer: true, cap: 14 };

export interface NeedRule {
  key: PackKey;
  label: string;
  categories: string[];
  /** Se lleva puesta en el viaje: no ocupa mochila. */
  worn: boolean;
  /** Se cuenta en unidades de `quantity` (lotes) en vez de prendas. */
  units: boolean;
}

/** Orden de prioridad al llenar la mochila (lo que menos puede faltar, primero). */
export const NEEDS: NeedRule[] = [
  { key: 'underwear', label: 'Ropa interior', categories: ['interior'], worn: false, units: true },
  { key: 'socks', label: 'Calcetines', categories: ['calcetines'], worn: false, units: true },
  { key: 'gym', label: 'Ropa de gimnasio', categories: ['deporte'], worn: false, units: false },
  { key: 'tops', label: 'Camisetas y camisas', categories: ['camiseta', 'camisa', 'polo'], worn: false, units: false },
  { key: 'bottoms', label: 'Pantalones y shorts', categories: ['pantalon', 'vaquero', 'short'], worn: false, units: false },
  { key: 'layer', label: 'Jerséis y sudaderas', categories: ['jersey', 'sudadera'], worn: false, units: false },
  { key: 'outer', label: 'Chaqueta o abrigo', categories: ['chaqueta', 'abrigo'], worn: true, units: false },
  { key: 'shoes', label: 'Calzado de diario', categories: ['calzado'], worn: true, units: false },
];

export type SeasonKey = 'primavera' | 'verano' | 'otono' | 'invierno';
export function seasonOf(date: string): SeasonKey {
  const m = Number(date.slice(5, 7));
  return m === 12 || m <= 2 ? 'invierno' : m <= 5 ? 'primavera' : m <= 8 ? 'verano' : 'otono';
}

export interface NeedLine extends NeedRule {
  need: number;
  have: number;
  gap: number;
  /** Por qué sale esa cantidad (una línea). */
  why: string;
}

/** Cuánto hace falta de cada tipo para este viaje. */
export function packNeeds(
  plan: Pick<TripPlan, 'nights' | 'days' | 'input'>,
  opts: PackOptions = PACK_DEFAULTS,
  supply: Garment[] = [],
  /** Días de la semana (1 = lunes … 7 = domingo) con sesión en la rutina de allí; por defecto lunes a sábado. */
  sessionWeekdays: number[] = [1, 2, 3, 4, 5, 6],
): NeedLine[] {
  const n = Math.max(1, plan.nights);
  const season = seasonOf(plan.input.date_from);
  const gymSessions = plan.days.filter((d) => d.gym && sessionWeekdays.includes(isoWeekday(d.date))).length;
  const daily = (cap: number) => Math.min(n, opts.washer && n > 4 ? Math.min(cap, 4) : cap);
  const need: Record<PackKey, [number, string]> = {
    underwear: [opts.washer && n > 4 ? 6 : n + 1, opts.washer && n > 4 ? 'una por noche más una, hasta 6 porque hay lavadora' : 'una por noche más una'],
    socks: [opts.washer && n > 4 ? 6 : n + 1, opts.washer && n > 4 ? 'un par por noche más uno, hasta 6 porque hay lavadora' : 'un par por noche más uno'],
    gym: [gymSessions, gymSessions ? `una equipación por sesión (${gymSessions})` : 'sin sesiones de gimnasio allí'],
    tops: [daily(7), opts.washer && n > 4 ? 'hasta 4 porque hay lavadora' : `una por noche, máximo 7`],
    bottoms: [Math.min(3, Math.max(2, Math.ceil(n / 3))), 'uno por cada 3 noches, entre 2 y 3'],
    layer: [season === 'verano' ? 0 : season === 'primavera' ? 1 : Math.min(2, Math.ceil(n / 4)), season === 'verano' ? 'verano: ninguno' : `capa de ${season}`],
    outer: [1, `uno según la estación (${season}); lo llevas puesto`],
    shoes: [1, 'el de diario; lo llevas puesto'],
  };
  return NEEDS.map((r) => {
    const have = supply.filter((g) => r.categories.includes(g.category)).reduce((a, g) => a + (r.units ? g.quantity : 1), 0);
    const [count, why] = need[r.key];
    return { ...r, need: count, have, gap: Math.max(0, count - have), why };
  });
}

export function homeCloset(closets: Closet[]): Closet | null {
  const live = closets.filter((c) => c.status === 'active');
  return live.find((c) => c.country === 'CH') ?? live.find((c) => c.slug === 'suiza') ?? null;
}
export function awayCloset(closets: Closet[]): Closet | null {
  const live = closets.filter((c) => c.status === 'active');
  return live.find((c) => c.country === 'ES') ?? live.find((c) => c.slug === 'espana') ?? null;
}

/** Prendas disponibles (activas y limpias) de un armario. */
export const usable = (garments: Garment[], closetId: string | null | undefined): Garment[] =>
  closetId ? garments.filter((g) => g.closet_id === closetId && g.status === 'active' && !g.worn) : [];

export interface PackPick {
  garment: Garment;
  key: PackKey;
  /** Entra en la mochila (cabe en el tope) y se marca por defecto. */
  fits: boolean;
}

export interface PackProposal {
  picks: PackPick[];
  /** Lo que falta por no haber prendas suficientes en casa. */
  missing: { key: PackKey; label: string; count: number }[];
  /** Piezas que ocupan mochila entre las elegidas por defecto. */
  pieces: number;
  /** Piezas de más respecto al tope si se llevara todo lo necesario. */
  over: number;
}

const score = (g: Garment, season: SeasonKey, rule: NeedRule): number => {
  let s = 0;
  if (!g.seasons.length || g.seasons.includes(season)) s += 4;
  if (g.formality !== null && g.formality <= 3) s += 1;
  if (season === 'invierno' && (rule.key === 'outer' || rule.key === 'layer') && g.warmth) s += g.warmth / 5;
  return s;
};

/** Qué llevar desde casa para cubrir lo que falta, respetando el tope de la mochila. */
export function packProposal(needs: NeedLine[], home: Garment[], season: SeasonKey, opts: PackOptions = PACK_DEFAULTS): PackProposal {
  const taken = new Set<string>();
  const picks: PackPick[] = [];
  const missing: PackProposal['missing'] = [];
  let pieces = 0;
  let wanted = 0;
  for (const line of needs) {
    if (!line.gap) continue;
    const pool = home.filter((g) => line.categories.includes(g.category) && !taken.has(g.id))
      .sort((a, b) => score(b, season, line) - score(a, season, line) || (a.worn_at ?? '').localeCompare(b.worn_at ?? '') || a.name.localeCompare(b.name));
    let left = line.gap;
    for (const g of pool) {
      if (left <= 0) break;
      taken.add(g.id);
      left -= line.units ? g.quantity : 1;
      const takes = line.worn ? 0 : 1;
      wanted += takes;
      const fits = pieces + takes <= opts.cap;
      if (fits) pieces += takes;
      picks.push({ garment: g, key: line.key, fits });
    }
    if (left > 0) missing.push({ key: line.key, label: line.label, count: left });
  }
  return { picks, missing, pieces, over: Math.max(0, wanted - opts.cap) };
}

/** Piezas que ocupan mochila en una selección (las puestas no cuentan). */
export function bagPieces(keys: PackKey[]): number {
  return keys.filter((k) => !NEEDS.find((n) => n.key === k)?.worn).length;
}

/** A la vuelta: qué regresa a casa y qué se queda, según lo que él marque. */
export function returnPlan(packed: string[], keep: string[]): { back: string[]; keep: string[] } {
  const k = new Set(keep);
  return { back: packed.filter((id) => !k.has(id)), keep: packed.filter((id) => k.has(id)) };
}
