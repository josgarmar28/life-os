// Puente con Apple Health: normaliza lo que manda el Atajo del iPhone (o cualquier otro emisor) antes de
// pasarlo a la base de datos. Lógica pura, sin red: la prueba vive en apps/dashboard/tests/ingest-health.test.ts.
//
// Formato canónico (todas las claves son opcionales):
//   { "observations": [{ "metric": "resting_hr" | "hrv_sdnn", "value": 52, "at": "2026-12-08T06:00:00+01:00" }],
//     "sleep":        [{ "start": ISO, "end": ISO, "asleep_min": 430, "in_bed_min": 470, "awake_min": 25 }],
//     "workouts":     [{ "start": ISO, "end": ISO, "sport": "Running", "avg_hr": 128, "max_hr": 151,
//                        "distance_m": 4200, "active_kcal": 310, "hr_recovery_1min": 24 }] }
// Un elemento inválido se rechaza con su motivo; el resto se acepta (el Atajo puede mandar lotes grandes).

export const MAX_BODY_CHARS = 1_000_000;
/** Todo LIFE OS empieza el 4-ene-2027 (decisión de martagon, 15-dic): lo anterior no se guarda. Enero en Suiza y España es +01:00. */
export const INGEST_FROM = '2027-01-04T00:00:00+01:00';
export const MAX_ITEMS = 2000;

export interface Observation { metric: string; value: number; at: string }
export interface SleepItem { start: string; end: string; asleep_min?: number; in_bed_min?: number; awake_min?: number }
export interface WorkoutItem {
  start: string; end: string; sport: string;
  avg_hr?: number; max_hr?: number; distance_m?: number; active_kcal?: number; hr_recovery_1min?: number;
}
export interface HealthPayload { observations: Observation[]; sleep: SleepItem[]; workouts: WorkoutItem[] }
export interface Rejected { kind: 'observations' | 'sleep' | 'workouts'; index: number; error: string }

export class IngestError extends Error {}

/** Nombres que usa Salud (en inglés y en español) para las dos métricas diarias admitidas. */
const METRICS: Record<string, string> = {
  resting_hr: 'resting_hr', 'resting heart rate': 'resting_hr', 'frecuencia cardiaca en reposo': 'resting_hr',
  'frecuencia cardíaca en reposo': 'resting_hr',
  hrv_sdnn: 'hrv_sdnn', hrv: 'hrv_sdnn', 'heart rate variability': 'hrv_sdnn',
  'variabilidad de la frecuencia cardiaca': 'hrv_sdnn', 'variabilidad de la frecuencia cardíaca': 'hrv_sdnn',
};

// La zona horaria es obligatoria: un instante sin zona se leería como UTC y movería el dato horas.

/** Acepta 52, "52", "52,5" y "52.5 count/min"; rechaza lo demás. */
export function num(v: unknown): number | null {
  if (typeof v === 'number') return Number.isFinite(v) ? v : null;
  if (typeof v !== 'string') return null;
  const m = v.trim().replace(',', '.').match(/^-?\d+(\.\d+)?/);
  if (!m) return null;
  const n = Number(m[0]);
  return Number.isFinite(n) ? n : null;
}

/** Devuelve el instante como ISO 8601 con zona («2026-12-08T06:00:00+01:00»), o null si no es válido. */
function iso(v: unknown): string | null {
  if (typeof v !== 'string') return null;
  const m = v.trim().match(/^(\d{4}-\d{2}-\d{2})[T ](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)\s?(Z|[+-]\d{2}:?\d{2})$/);
  if (!m) return null;
  const zone = m[3] === 'Z' ? 'Z' : m[3].replace(/^([+-]\d{2}):?(\d{2})$/, '$1:$2');
  const out = `${m[1]}T${m[2]}${zone}`;
  return Number.isNaN(Date.parse(out)) ? null : out;
}

const asObj = (v: unknown): Record<string, unknown> | null => (v && typeof v === 'object' && !Array.isArray(v) ? v as Record<string, unknown> : null);

function optional(o: Record<string, unknown>, key: string, out: Record<string, unknown>) {
  if (o[key] === undefined || o[key] === null || o[key] === '') return;
  const n = num(o[key]);
  if (n === null) throw new IngestError(`${key} no es un número`);
  out[key] = n;
}

/** `opts.from`: instante mínimo admitido (por defecto INGEST_FROM; null = sin corte, solo para pruebas). */
export function normalizePayload(body: unknown, opts: { from?: string | null } = {}): { payload: HealthPayload; rejected: Rejected[] } {
  const from = opts.from === undefined ? INGEST_FROM : opts.from;
  const tooOld = (instant: string) => from !== null && Date.parse(instant) < Date.parse(from);
  const TOO_OLD = 'anterior al 4-ene-2027: el puente solo guarda desde esa fecha';
  const root = asObj(body);
  if (!root) throw new IngestError('El cuerpo debe ser un objeto JSON');
  const list = (k: 'observations' | 'sleep' | 'workouts'): unknown[] => {
    const v = root[k] ?? [];
    if (!Array.isArray(v)) throw new IngestError(`${k} debe ser una lista`);
    return v;
  };
  const lists = { observations: list('observations'), sleep: list('sleep'), workouts: list('workouts') };
  const total = lists.observations.length + lists.sleep.length + lists.workouts.length;
  if (total === 0) throw new IngestError('No hay datos que registrar');
  if (total > MAX_ITEMS) throw new IngestError(`Demasiados elementos (${total}); el máximo por envío es ${MAX_ITEMS}`);

  const payload: HealthPayload = { observations: [], sleep: [], workouts: [] };
  const rejected: Rejected[] = [];
  const run = (kind: Rejected['kind'], list: unknown[], one: (o: Record<string, unknown>) => void) => {
    list.forEach((raw, index) => {
      try {
        const o = asObj(raw);
        if (!o) throw new IngestError('no es un objeto');
        one(o);
      } catch (e) {
        rejected.push({ kind, index, error: e instanceof Error ? e.message : String(e) });
      }
    });
  };

  run('observations', lists.observations, (o) => {
    const metric = METRICS[String(o.metric ?? '').trim().toLowerCase()];
    if (!metric) throw new IngestError(`métrica no admitida: ${String(o.metric ?? '').slice(0, 40)}`);
    const value = num(o.value);
    const at = iso(o.at);
    if (value === null) throw new IngestError('value no es un número');
    if (!at) throw new IngestError('at necesita fecha ISO con zona horaria');
    if (tooOld(at)) throw new IngestError(TOO_OLD);
    payload.observations.push({ metric, value, at });
  });

  run('sleep', lists.sleep, (o) => {
    const start = iso(o.start);
    const end = iso(o.end);
    if (!start || !end) throw new IngestError('start y end necesitan fecha ISO con zona horaria');
    // La noche pertenece al día en que termina (acaba el 4-ene por la mañana = primera noche válida).
    if (tooOld(end)) throw new IngestError(TOO_OLD);
    const item: Record<string, unknown> = { start, end };
    for (const k of ['asleep_min', 'in_bed_min', 'awake_min']) optional(o, k, item);
    payload.sleep.push(item as unknown as SleepItem);
  });

  run('workouts', lists.workouts, (o) => {
    const start = iso(o.start);
    const end = iso(o.end);
    if (!start || !end) throw new IngestError('start y end necesitan fecha ISO con zona horaria');
    if (tooOld(start)) throw new IngestError(TOO_OLD);
    const item: Record<string, unknown> = { start, end, sport: String(o.sport ?? 'unknown').trim().slice(0, 40) || 'unknown' };
    for (const k of ['avg_hr', 'max_hr', 'distance_m', 'active_kcal', 'hr_recovery_1min']) optional(o, k, item);
    payload.workouts.push(item as unknown as WorkoutItem);
  });

  return { payload, rejected };
}
