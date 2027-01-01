// Rutina de piel: qué toca hoy (mañana y noche), qué activo esta noche según la pauta y cuándo parar.
// Puro y sin red, para poder probarlo. Los registros son del cuestionario piel/rutina; la pauta vive en
// core.setting 'skin_routine' (propuesta editable por el dueño, no una prescripción: lo clínico lo decide el dermatólogo).
import type { Entry } from '@shared/model.ts';
import { addDays } from '@shared/stats.ts';
import { isoWeekday } from '@shared/plans.ts';

export const SKIN_AREA = 'piel';
export const SKIN_FORM = 'rutina';

export type Active = 'retinol' | 'salicilico' | 'ninguno';

/** Noches (1 = lunes … 7 = domingo) de cada activo en una fase. */
export interface PhaseDays { retinol: number[]; salicilico: number[] }

export interface SkinRoutine {
  /** Primer día de la rutina (YYYY-MM-DD) o null si aún no ha dicho «empiezo». */
  start: string | null;
  /** Días de arranque gradual (fase 1, activos más espaciados) desde `start`; 0 = pauta completa desde el primer día. */
  phase1_days: number;
  phase1: PhaseDays;
  phase2: PhaseDays;
}

/**
 * Pauta completa desde el primer día (decisión de martagon, 1-ene-2027): retinol 0,3 % lun-mié-vie y salicílico dom.
 * El arranque gradual (retinol lun y jue, salicílico sáb) queda disponible con `phase1_days` > 0, pero por defecto no se usa.
 */
export const DEFAULT_SKIN_ROUTINE: SkinRoutine = {
  start: null,
  phase1_days: 0,
  phase1: { retinol: [1, 4], salicilico: [6] },
  phase2: { retinol: [1, 3, 5], salicilico: [7] },
};

export const ACTIVE_LABEL: Record<Active, string> = {
  retinol: 'Retinol 0,3 %',
  salicilico: 'Ácido salicílico (solo frente y nariz)',
  ninguno: 'Sin activo',
};

export const MORNING_STEPS = [
  'Limpiador CeraVe',
  'Niacinamida',
  'Loción CeraVe donde notes sequedad',
  'Protector Eucerin en cara y cuello',
];

export function nightSteps(active: Active): string[] {
  return ['Limpiador CeraVe', ...(active === 'ninguno' ? [] : [ACTIVE_LABEL[active]]), 'Loción CeraVe'];
}

export const REACTIONS: { value: string; label: string }[] = [
  { value: 'escozor', label: 'Escozor' },
  { value: 'rojez', label: 'Rojez' },
  { value: 'descamacion', label: 'Descamación' },
  { value: 'sequedad', label: 'Sequedad' },
  { value: 'granos', label: 'Granos nuevos' },
];

const isDays = (v: unknown): v is number[] =>
  Array.isArray(v) && v.every((d) => Number.isInteger(d) && d >= 1 && d <= 7);
const isPhase = (v: unknown): v is PhaseDays =>
  typeof v === 'object' && v !== null && isDays((v as PhaseDays).retinol) && isDays((v as PhaseDays).salicilico);

/** La pauta guardada, o la propuesta si falta o viene mal formada (p. ej. una copia local antigua). */
export function parseRoutine(raw: unknown): SkinRoutine {
  const r = raw as Partial<SkinRoutine> | null | undefined;
  if (!r || typeof r !== 'object' || !isPhase(r.phase1) || !isPhase(r.phase2) || !Number.isInteger(r.phase1_days)) return DEFAULT_SKIN_ROUTINE;
  return {
    start: typeof r.start === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(r.start) ? r.start : null,
    phase1_days: r.phase1_days as number,
    phase1: { retinol: [...r.phase1.retinol], salicilico: [...r.phase1.salicilico] },
    phase2: { retinol: [...r.phase2.retinol], salicilico: [...r.phase2.salicilico] },
  };
}

/** ¿Hay alguna noche con los dos activos? (la base de datos también lo rechaza). */
export function overlappingNights(p: PhaseDays): number[] {
  return p.retinol.filter((d) => p.salicilico.includes(d)).sort((a, b) => a - b);
}

export type SkinPhase = 'unset' | 'before' | 'phase1' | 'phase2';

export interface SkinDay {
  phase: SkinPhase;
  /** Día de la rutina (1 = el de inicio) cuando ya ha empezado. */
  dayNumber: number | null;
  /** Días que faltan para empezar (solo si `before`). */
  daysToStart: number | null;
  /** Activo de esta noche. */
  tonight: Active;
}

const daysBetween = (a: string, b: string) =>
  Math.round((new Date(`${b}T00:00:00Z`).getTime() - new Date(`${a}T00:00:00Z`).getTime()) / 86_400_000);

/** Qué toca en `date` según la pauta. Antes de empezar (o sin fecha) no hay activo. */
export function skinDay(routine: SkinRoutine, date: string): SkinDay {
  if (!routine.start) return { phase: 'unset', dayNumber: null, daysToStart: null, tonight: 'ninguno' };
  const n = daysBetween(routine.start, date);
  if (n < 0) return { phase: 'before', dayNumber: null, daysToStart: -n, tonight: 'ninguno' };
  const phase = n < routine.phase1_days ? 'phase1' : 'phase2';
  const days = phase === 'phase1' ? routine.phase1 : routine.phase2;
  const wd = isoWeekday(date);
  // La base de datos no deja guardar los dos activos la misma noche; si aun así vinieran, gana el retinol (lo que más irrita, el que hay que vigilar).
  const tonight: Active = days.retinol.includes(wd) ? 'retinol' : days.salicilico.includes(wd) ? 'salicilico' : 'ninguno';
  return { phase, dayNumber: n + 1, daysToStart: null, tonight };
}

const list = (v: unknown): string[] => (Array.isArray(v) ? v.filter((x): x is string => typeof x === 'string') : []);

export interface SkinToday {
  morningDone: boolean;
  nightDone: boolean;
  /** Activo usado anoche registrado hoy, si lo hay. */
  nightActive: Active | null;
  /** Reacciones anotadas hoy. */
  reactions: string[];
}

/** Estado de hoy a partir de los registros vigentes de piel/rutina. */
export function todayState(entries: Entry[], date: string): SkinToday {
  const today = entries.filter((e) => e.local_date === date);
  const night = today.filter((e) => e.data.noche === true);
  const act = night.map((e) => e.data.activo).find((a) => a === 'retinol' || a === 'salicilico' || a === 'ninguno');
  return {
    morningDone: today.some((e) => e.data.manana === true),
    nightDone: night.length > 0,
    nightActive: (act as Active | undefined) ?? null,
    reactions: [...new Set(today.flatMap((e) => list(e.data.reaccion)))],
  };
}

export interface ReactionAlert {
  /** Días seguidos con reacción hasta hoy (o hasta ayer). */
  days: number;
  /** Último activo usado (registrado), para nombrarlo en el aviso. */
  lastActive: Active | null;
}

/**
 * Criterio de parada (piel/01 §9): si el escozor, la rojez o la descamación duran más de 1-2 días, se pausa el último
 * activo. Aviso cuando hay reacción anotada en 2 o más días seguidos que llegan hasta hoy o ayer.
 */
export function reactionAlert(entries: Entry[], today: string): ReactionAlert | null {
  const reacted = new Set(entries.filter((e) => list(e.data.reaccion).some((r) => r !== 'sequedad' && r !== 'granos') ).map((e) => e.local_date));
  // La reacción más reciente debe ser de hoy o ayer; se cuenta hacia atrás.
  let end = reacted.has(today) ? today : reacted.has(addDays(today, -1)) ? addDays(today, -1) : null;
  if (!end) return null;
  let days = 0;
  while (reacted.has(end)) { days += 1; end = addDays(end, -1); }
  if (days < 2) return null;
  const used = entries
    .filter((e) => e.data.noche === true && (e.data.activo === 'retinol' || e.data.activo === 'salicilico'))
    .sort((a, b) => (a.local_date < b.local_date ? 1 : a.local_date > b.local_date ? -1 : a.occurred_at < b.occurred_at ? 1 : -1))[0];
  return { days, lastActive: (used?.data.activo as Active | undefined) ?? null };
}

const DAY_NAME = ['', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado', 'domingo'];
export const DAY_LETTER = ['', 'L', 'M', 'X', 'J', 'V', 'S', 'D'];

/** «lunes y jueves», «lunes, miércoles y viernes». */
export function dayList(days: number[]): string {
  const names = [...days].sort((a, b) => a - b).map((d) => DAY_NAME[d]);
  if (!names.length) return 'ninguna noche';
  return names.length === 1 ? names[0] : `${names.slice(0, -1).join(', ')} y ${names[names.length - 1]}`;
}
