// Progreso de entreno: cálculo puro sobre las sesiones guardadas (sin red ni React, para poder probarlo).
// Todo sale de las series registradas; lo que es una estimación (1RM) se llama así en la pantalla.
import type { Entry } from '@shared/model.ts';
import type { Point } from '@shared/stats.ts';
import { addDays, weekStart } from '@shared/stats.ts';
import { HOME_GYM, type TrainingPlan } from '@shared/plans.ts';

export interface SetLog { kg: number | null; reps: number | null; rir: number | null; molestia: number | null }

export interface LineLog {
  /** Clave de la línea del plan (o el nombre del ejercicio en registros antiguos). */
  key: string;
  name: string;
  machine: string | null;
  sets: SetLog[];
}

export interface Session {
  id: string;
  date: string;
  gym: string;
  /** "Torso A", "Pierna B"…: lo que el modo entreno guarda en la nota, sin el sufijo de confianza. */
  day: string;
  lines: LineLog[];
}

const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

/** Sesiones de pesas en orden de fecha, a partir de las entradas del cuestionario «Sesión de pesas». */
export function parseSessions(entries: Entry[]): Session[] {
  const out: Session[] = [];
  for (const e of entries) {
    const rows = Array.isArray(e.data.series) ? (e.data.series as Record<string, unknown>[]) : [];
    if (!rows.length) continue;
    const lines: LineLog[] = [];
    for (const r of rows) {
      const name = typeof r.ejercicio === 'string' && r.ejercicio.trim() ? r.ejercicio.trim() : '—';
      const key = typeof r.linea === 'string' && r.linea ? r.linea : name;
      const machine = typeof r.maquina === 'string' && r.maquina.trim() ? r.maquina.trim() : null;
      let line = lines.find((l) => l.key === key);
      if (!line) { line = { key, name, machine, sets: [] }; lines.push(line); }
      if (!line.machine && machine) line.machine = machine;
      line.sets.push({ kg: n(r.carga_kg), reps: n(r.reps), rir: n(r.rir), molestia: n(r.molestia) });
    }
    const gym = typeof e.data.gimnasio === 'string' && e.data.gimnasio.trim() ? e.data.gimnasio : HOME_GYM;
    out.push({ id: e.id, date: e.local_date, gym, day: (e.note ?? '').split(' · ')[0].trim(), lines });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || a.id.localeCompare(b.id));
}

/**
 * 1RM estimado de una serie con Epley sobre las repeticiones "al fallo" (reps + RIR): kg × (1 + (reps+RIR)/30).
 * Es una estimación: vale para comparar la misma máquina a lo largo del tiempo, no como marca real. Sin RIR se toma 0
 * (infravalora algo). Por encima de 15 repeticiones efectivas la fórmula deja de ser fiable y no se calcula.
 */
export function e1rm(s: SetLog): number | null {
  if (s.kg === null || s.kg <= 0 || s.reps === null || s.reps <= 0) return null;
  const eff = s.reps + (s.rir !== null && s.rir > 0 ? s.rir : 0);
  if (eff > 15) return null;
  return s.kg * (1 + eff / 30);
}

export interface LineStats {
  sets: number;
  reps: number;
  /** Carga más alta usada. */
  topKg: number | null;
  /** Kilos movidos (carga × reps) en las series con carga. */
  volume: number;
  best1rm: number | null;
  maxMolestia: number;
}

export function lineStats(l: Pick<LineLog, 'sets'>): LineStats {
  let volume = 0;
  let topKg: number | null = null;
  let best: number | null = null;
  let reps = 0;
  let pain = 0;
  for (const s of l.sets) {
    reps += s.reps ?? 0;
    if (s.kg !== null && s.reps !== null) volume += s.kg * s.reps;
    if (s.kg !== null && (topKg === null || s.kg > topKg)) topKg = s.kg;
    const e = e1rm(s);
    if (e !== null && (best === null || e > best)) best = e;
    pain = Math.max(pain, s.molestia ?? 0);
  }
  return { sets: l.sets.length, reps, topKg, volume, best1rm: best, maxMolestia: pain };
}

export const sessionSets = (s: Session) => s.lines.reduce((a, l) => a + l.sets.length, 0);
export const sessionVolume = (s: Session) => s.lines.reduce((a, l) => a + lineStats(l).volume, 0);

function addWeek(d: string): string { return addDays(d, 7); }

/** Valor por semana (lunes) de las sesiones, con las semanas sin entreno a cero. */
export function perWeek(sessions: Session[], from: string, to: string, pick: (s: Session) => number): Point[] {
  const byWeek = new Map<string, number>();
  for (let w = weekStart(from); w <= to; w = addWeek(w)) byWeek.set(w, 0);
  for (const s of sessions) {
    if (s.date < from || s.date > to) continue;
    const w = weekStart(s.date);
    byWeek.set(w, (byWeek.get(w) ?? 0) + pick(s));
  }
  return [...byWeek.entries()].sort(([a], [b]) => a.localeCompare(b)).map(([date, value]) => ({ date, value }));
}

export type Metric = 'e1rm' | 'kg' | 'volume';

export interface ExposureRow {
  date: string;
  day: string;
  machine: string | null;
  sets: SetLog[];
  stats: LineStats;
}

/** Las veces que se ha hecho una línea, de la más antigua a la más reciente. */
export function exposures(sessions: Session[], key: string): ExposureRow[] {
  const out: ExposureRow[] = [];
  for (const s of sessions) {
    const l = s.lines.find((x) => x.key === key);
    if (l) out.push({ date: s.date, day: s.day, machine: l.machine, sets: l.sets, stats: lineStats(l) });
  }
  return out;
}

export function metricSeries(rows: ExposureRow[], metric: Metric): Point[] {
  const out: Point[] = [];
  for (const r of rows) {
    const v = metric === 'e1rm' ? r.stats.best1rm : metric === 'kg' ? r.stats.topKg : r.stats.volume;
    if (v !== null && v > 0) out.push({ date: r.date, value: Math.round(v * 10) / 10 });
  }
  return out;
}

/** Marca personal de la línea (1RM estimado más alto) y la fecha en que se logró. */
export function personalBest(rows: ExposureRow[]): { value: number; date: string } | null {
  let best: { value: number; date: string } | null = null;
  for (const r of rows) {
    const v = r.stats.best1rm;
    if (v !== null && (best === null || v > best.value)) best = { value: v, date: r.date };
  }
  return best;
}

/** Líneas con datos, en el orden del plan y con las que ya no están en él al final. */
export function lineOptions(sessions: Session[], plan: TrainingPlan | null): { key: string; name: string; day: string | null }[] {
  const seen = new Map<string, string>();
  for (const s of sessions) for (const l of s.lines) seen.set(l.key, l.name);
  const out: { key: string; name: string; day: string | null }[] = [];
  const done = new Set<string>();
  for (const d of plan?.days ?? []) {
    for (const x of d.exercises) {
      if ((x.type === 'compuesto' || x.type === 'aislamiento') && seen.has(x.key) && !done.has(x.key)) {
        done.add(x.key);
        out.push({ key: x.key, name: x.name, day: d.name });
      }
    }
  }
  for (const [key, name] of seen) if (!done.has(key)) out.push({ key, name, day: null });
  return out;
}

const MUSCLES: [string, RegExp][] = [
  ['Pecho', /pecho|pectoral/i],
  ['Espalda', /dorsal|espalda|trapecio/i],
  ['Hombro posterior', /posterior/i],
  ['Hombro lateral', /lateral/i],
  ['Hombro anterior', /deltoide|hombro/i],
  ['Bíceps', /b[ií]ceps/i],
  ['Tríceps', /tr[ií]ceps/i],
  ['Abdomen', /abdom|core/i],
  ['Cuádriceps', /cu[aá]dr|recto femoral/i],
  ['Isquios', /isquio/i],
  ['Glúteo', /gl[uú]te/i],
  ['Gemelos', /gemelo|s[oó]leo/i],
  ['Aductores', /aductor/i],
];

/** Grupo muscular de un ejercicio a partir del texto libre del plan: el primero que nombra ("Isquios, glúteo" → Isquios). */
export function muscleGroup(text: string | undefined): string | null {
  const first = (text ?? '').replace(/\(.*?\)/g, '').split(',')[0];
  if (!first.trim()) return null;
  return MUSCLES.find(([, re]) => re.test(first))?.[0] ?? null;
}

export interface MuscleRow {
  muscle: string;
  /** Series por semana: media de las semanas con entreno del periodo. */
  avg: number;
  /** Series de la semana más reciente del periodo. */
  last: number;
  /** Series por semana que pide el plan. */
  planned: number;
}

/** Series directas por grupo muscular y semana, frente a lo que pide el plan. Una serie cuenta para el primer músculo que nombra el plan. */
export function setsPerMuscle(sessions: Session[], plan: TrainingPlan | null, from: string, to: string): MuscleRow[] {
  const groupOf = new Map<string, string>();
  const planned = new Map<string, number>();
  for (const d of plan?.days ?? []) {
    for (const x of d.exercises) {
      if (x.type !== 'compuesto' && x.type !== 'aislamiento') continue;
      const g = muscleGroup(x.muscle);
      if (!g) continue;
      groupOf.set(x.key, g);
      planned.set(g, (planned.get(g) ?? 0) + (x.sets ?? 0));
    }
  }
  const weeks = new Map<string, Map<string, number>>();
  for (const s of sessions) {
    if (s.date < from || s.date > to) continue;
    const w = weekStart(s.date);
    const m = weeks.get(w) ?? new Map<string, number>();
    for (const l of s.lines) {
      const g = groupOf.get(l.key);
      if (g) m.set(g, (m.get(g) ?? 0) + l.sets.length);
    }
    weeks.set(w, m);
  }
  const ws = [...weeks.keys()].sort();
  if (!ws.length) return [];
  const lastWeek = weeks.get(ws[ws.length - 1])!;
  return [...planned.entries()].map(([muscle, p]) => {
    const total = ws.reduce((a, w) => a + (weeks.get(w)!.get(muscle) ?? 0), 0);
    return { muscle, avg: total / ws.length, last: lastWeek.get(muscle) ?? 0, planned: p };
  });
}

export interface CompareRow {
  key: string;
  name: string;
  a: LineStats | null;
  b: LineStats | null;
  machineChanged: boolean;
  /** Variación del 1RM estimado de B respecto a A, en %. */
  delta1rm: number | null;
  /** Variación del volumen en %. */
  deltaVolume: number | null;
}

const pct = (from: number | null, to: number | null) => (from && to !== null && from > 0 ? ((to - from) / from) * 100 : null);

/** Compara dos sesiones línea a línea (las líneas que solo están en una salen con la otra vacía). */
export function compareSessions(a: Session, b: Session): CompareRow[] {
  const keys = [...new Set([...b.lines.map((l) => l.key), ...a.lines.map((l) => l.key)])];
  return keys.map((key) => {
    const la = a.lines.find((l) => l.key === key);
    const lb = b.lines.find((l) => l.key === key);
    const sa = la ? lineStats(la) : null;
    const sb = lb ? lineStats(lb) : null;
    return {
      key, name: (lb ?? la)!.name, a: sa, b: sb,
      machineChanged: Boolean(la?.machine && lb?.machine && la.machine !== lb.machine),
      delta1rm: pct(sa?.best1rm ?? null, sb?.best1rm ?? null),
      deltaVolume: pct(sa?.volume ?? null, sb?.volume ?? null),
    };
  });
}

/** Par por defecto para comparar: la última sesión y la anterior del mismo día del plan (o la anterior a secas). */
export function defaultPair(sessions: Session[]): { a: string; b: string } | null {
  if (sessions.length < 2) return null;
  const last = sessions[sessions.length - 1];
  const prev = [...sessions.slice(0, -1)].reverse().find((s) => s.day && s.day === last.day) ?? sessions[sessions.length - 2];
  return { a: prev.id, b: last.id };
}
