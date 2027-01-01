// Puente con Apple Health: normaliza lo que manda el Atajo del iPhone (o cualquier otro emisor) antes de
// pasarlo a la base de datos. Lógica pura, sin red: la prueba vive en apps/dashboard/tests/ingest-health.test.ts.
//
// Formato canónico (todas las claves son opcionales):
//   { "observations": [{ "metric": "resting_hr" | "hrv_sdnn" | "steps", "value": 52, "at": "2026-12-08T06:00:00+01:00" }],
//     (steps = total de pasos del día; `at` se lleva al inicio de ese día local, así reenviarlo durante el día corrige la misma cifra)
//     "sleep":        [{ "start": ISO, "end": ISO, "asleep_min": 430, "in_bed_min": 470, "awake_min": 25 }],
//     "sleep_stages": [{ "stage": "Profond", "start": ISO, "end": ISO }]   // un tramo por fase, tal como lo da Salud
//     "workouts":     [{ "start": ISO, "end": ISO, "sport": "Running", "avg_hr": 128, "max_hr": 151,
//                        "distance_m": 4200, "active_kcal": 310, "hr_recovery_1min": 24 }] }
// `sleep_stages` se agrupa aquí en noches (hueco ≥ 2 h = otra noche) y se convierte en `sleep`: minutos dormido =
// fases de sueño, despierto = fases «despierto», en cama = de la primera a la última muestra.
// Un elemento inválido se rechaza con su motivo; el resto se acepta (el Atajo puede mandar lotes grandes).

export const MAX_BODY_CHARS = 1_000_000;
/** El puente guarda desde el 1-ene-2027 (15-dic: desde el 4-ene; 1-ene: martagon pidió mandar ya pasos y sueño): lo anterior no se guarda. Enero en Suiza y España es +01:00. */
export const INGEST_FROM = '2027-01-01T00:00:00+01:00';
export const MAX_ITEMS = 2000;

export interface Observation { metric: string; value: number; at: string }
export interface SleepItem { start: string; end: string; asleep_min?: number; in_bed_min?: number; awake_min?: number }
export interface WorkoutItem {
  start: string; end: string; sport: string;
  avg_hr?: number; max_hr?: number; distance_m?: number; active_kcal?: number; hr_recovery_1min?: number;
}
export interface StageItem { stage: string; start: string; end: string }
export interface HealthPayload { observations: Observation[]; sleep: SleepItem[]; workouts: WorkoutItem[] }
export interface Rejected { kind: 'observations' | 'sleep' | 'sleep_stages' | 'workouts' | 'session_hr'; index: number; error: string }

export class IngestError extends Error {}

/** Nombres que usa Salud (inglés, español y francés) para las métricas diarias admitidas. */
const METRICS: Record<string, string> = {
  resting_hr: 'resting_hr', 'resting heart rate': 'resting_hr', 'frecuencia cardiaca en reposo': 'resting_hr',
  'frecuencia cardíaca en reposo': 'resting_hr',
  hrv_sdnn: 'hrv_sdnn', hrv: 'hrv_sdnn', 'heart rate variability': 'hrv_sdnn',
  'variabilidad de la frecuencia cardiaca': 'hrv_sdnn', 'variabilidad de la frecuencia cardíaca': 'hrv_sdnn',
  steps: 'steps', 'step count': 'steps', pasos: 'steps', 'nombre de pas': 'steps', pas: 'steps',
};

/** Fases de sueño de Salud (inglés, francés, español). Lo no reconocido se rechaza diciendo el texto recibido. */
const ASLEEP_STAGES = new Set([
  'core', 'deep', 'rem', 'asleep', 'asleepcore', 'asleepdeep', 'asleeprem', 'asleepunspecified', 'unspecified',
  'lent', 'profond', 'sommeil paradoxal', 'paradoxal', 'sommeil', 'sommeil léger', 'léger', 'leger', 'sommeil profond', 'sommeil lent',
  'ligero', 'profundo', 'sueño', 'sueño ligero', 'sueño profundo', 'sueño rem', 'dormido',
]);
const AWAKE_STAGES = new Set(['awake', 'réveillé', 'reveille', 'éveil', 'eveil', 'réveil', 'reveil', 'despierto', 'despertar', 'en vigilia']);
const IN_BED_STAGES = new Set(['inbed', 'in bed', 'au lit', 'dans le lit', 'en la cama', 'en cama']);
const SLEEP_GAP_MS = 2 * 3600_000;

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
  const TOO_OLD = 'anterior al 1-ene-2027: el puente solo guarda desde esa fecha';
  const root = asObj(body);
  if (!root) throw new IngestError('El cuerpo debe ser un objeto JSON');
  const list = (k: 'observations' | 'sleep' | 'sleep_stages' | 'workouts'): unknown[] => {
    const v = root[k] ?? [];
    if (!Array.isArray(v)) throw new IngestError(`${k} debe ser una lista`);
    return v;
  };
  const lists = { observations: list('observations'), sleep: list('sleep'), sleep_stages: list('sleep_stages'), workouts: list('workouts') };
  const total = lists.observations.length + lists.sleep.length + lists.sleep_stages.length + lists.workouts.length;
  if (total === 0) throw new IngestError('No hay datos que registrar');
  if (total > MAX_ITEMS) throw new IngestError(`Demasiados elementos (${total}); el máximo por envío es ${MAX_ITEMS}`);

  const payload: HealthPayload = { observations: [], sleep: [], workouts: [] };
  const rejected: Rejected[] = [];
  const stages: Array<{ kind: 'asleep' | 'awake' | 'in_bed'; start: string; end: string }> = [];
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
    // Pasos: un texto con separadores («7 432», «7.432») se leería mal en silencio (7): solo se admite un número o un texto de dígitos.
    const value = metric === 'steps' && typeof o.value === 'string' && !/^\s*\d+\s*$/.test(o.value) ? null : num(o.value);
    const at = iso(o.at);
    if (value === null) throw new IngestError(metric === 'steps' ? 'value no es un número entero (sin separadores de miles)' : 'value no es un número');
    if (!at) throw new IngestError('at necesita fecha ISO con zona horaria');
    if (metric === 'steps') {
      // Total del día: se guarda en el inicio del día local (con la zona que manda el Atajo) para que reenviarlo corrija la cifra.
      if (value < 0) throw new IngestError('los pasos no pueden ser negativos');
      const day = `${at.slice(0, 10)}T00:00:00${at.replace(/^.{19}(?:\.\d+)?/, '')}`;
      if (tooOld(day)) throw new IngestError(TOO_OLD);
      payload.observations.push({ metric, value: Math.round(value), at: day });
      return;
    }
    if (tooOld(at)) throw new IngestError(TOO_OLD);
    payload.observations.push({ metric, value, at });
  });

  run('sleep', lists.sleep, (o) => {
    const start = iso(o.start);
    const end = iso(o.end);
    if (!start || !end) throw new IngestError('start y end necesitan fecha ISO con zona horaria');
    // La noche pertenece al día en que termina (acaba el 1-ene por la mañana = primera noche válida).
    if (tooOld(end)) throw new IngestError(TOO_OLD);
    const item: Record<string, unknown> = { start, end };
    for (const k of ['asleep_min', 'in_bed_min', 'awake_min']) optional(o, k, item);
    payload.sleep.push(item as unknown as SleepItem);
  });

  run('sleep_stages', lists.sleep_stages, (o) => {
    const stage = String(o.stage ?? '').trim().toLowerCase().replace(/\s+/g, ' ');
    const start = iso(o.start);
    const end = iso(o.end);
    if (!start || !end) throw new IngestError('start y end necesitan fecha ISO con zona horaria');
    if (Date.parse(end) <= Date.parse(start)) throw new IngestError('end debe ser posterior a start');
    const kind = ASLEEP_STAGES.has(stage) ? 'asleep' : AWAKE_STAGES.has(stage) ? 'awake' : IN_BED_STAGES.has(stage) ? 'in_bed' : null;
    if (!kind) throw new IngestError(`fase no admitida: ${String(o.stage ?? '').slice(0, 40)}`);
    stages.push({ kind, start, end });
  });
  // Una noche con algún tramo ilegible daría minutos falsos: no se guarda ninguna hasta que se arregle.
  const badStages = rejected.some((r) => r.kind === 'sleep_stages');
  if (badStages && stages.length > 0) rejected.push({ kind: 'sleep_stages', index: -1, error: 'noches no guardadas: hay tramos no válidos; corrígelos y reenvía' });
  (badStages ? [] : groupNights(stages)).forEach((night, i) => {
    // Igual que en `sleep`: la noche cuenta por el día en que termina.
    if (tooOld(night.end)) { rejected.push({ kind: 'sleep_stages', index: i, error: `noche ${TOO_OLD}` }); return; }
    payload.sleep.push(night);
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

/** Agrupa tramos de fase en noches y calcula los minutos. Los tramos «en cama» solo amplían el inicio y el fin. */
function groupNights(stages: Array<{ kind: 'asleep' | 'awake' | 'in_bed'; start: string; end: string }>): SleepItem[] {
  const sorted = [...stages].sort((a, b) => Date.parse(a.start) - Date.parse(b.start));
  const nights: Array<typeof sorted> = [];
  let maxEnd = -Infinity;
  for (const st of sorted) {
    if (nights.length === 0 || Date.parse(st.start) - maxEnd >= SLEEP_GAP_MS) nights.push([]);
    nights[nights.length - 1].push(st);
    maxEnd = Math.max(maxEnd, Date.parse(st.end));
  }
  const min = (a: string, b: string) => (Date.parse(b) - Date.parse(a)) / 60000;
  return nights.map((n) => {
    const first = n.reduce((a, b) => (Date.parse(b.start) < Date.parse(a.start) ? b : a));
    const last = n.reduce((a, b) => (Date.parse(b.end) > Date.parse(a.end) ? b : a));
    const total = (k: string) => Math.round(n.filter((x) => x.kind === k).reduce((acc, x) => acc + min(x.start, x.end), 0));
    return { start: first.start, end: last.end, asleep_min: total('asleep'), in_bed_min: Math.round(min(first.start, last.end)), awake_min: total('awake') };
  });
}

// ---------------------------------------------------------------------------------------------------------
// Pulso por sesión: el Atajo manda las lecturas de Salud de la franja de una sesión de cardio. Salud da casi una
// por segundo; aquí se reducen a un punto cada 5 s (media del tramo) + media, máximo y mínimo.
//   { "session_hr": [{ "session_id": "uuid", "samples": [{ "at": ISO, "bpm": 137 }, ...] }] }
// ---------------------------------------------------------------------------------------------------------

export const MAX_HR_SAMPLES = 8000;
export const HR_BUCKET_S = 5;
export const HR_MIN = 25;
export const HR_MAX = 250;

export interface SessionHrItem {
  session_id: string; n_raw: number; avg_hr: number; max_hr: number; min_hr: number; series: Array<[number, number]>;
}

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reduce lecturas a un punto cada 5 s. Devuelve null si ninguna es válida. Las que están fuera de 25-250 lpm se descartan. */
export function reduceHr(samples: Array<{ t: number; bpm: number }>): Omit<SessionHrItem, 'session_id'> | null {
  const ok = samples.filter((s) => Number.isFinite(s.t) && s.bpm >= HR_MIN && s.bpm <= HR_MAX);
  if (ok.length === 0) return null;
  const buckets = new Map<number, { sum: number; n: number }>();
  for (const s of ok) {
    const k = Math.floor(s.t / HR_BUCKET_S) * HR_BUCKET_S;
    const b = buckets.get(k) ?? { sum: 0, n: 0 };
    b.sum += s.bpm; b.n += 1;
    buckets.set(k, b);
  }
  const series = [...buckets.entries()].sort((a, b) => a[0] - b[0]).map(([k, b]) => [k, Math.round((b.sum / b.n) * 10) / 10] as [number, number]);
  const bpms = ok.map((s) => s.bpm);
  const avg = Math.round((bpms.reduce((a, b) => a + b, 0) / bpms.length) * 10) / 10;
  return { n_raw: ok.length, avg_hr: avg, max_hr: Math.max(...bpms), min_hr: Math.min(...bpms), series };
}

export function normalizeSessionHr(body: unknown, opts: { from?: string | null } = {}): { payload: { session_hr: SessionHrItem[] }; rejected: Rejected[] } {
  const root = asObj(body);
  if (!root) throw new IngestError('El cuerpo debe ser un objeto JSON');
  const list = root.session_hr;
  if (!Array.isArray(list) || list.length === 0) throw new IngestError('session_hr debe ser una lista con datos');
  const from = opts.from === undefined ? INGEST_FROM : opts.from;
  const out: SessionHrItem[] = [];
  const rejected: Rejected[] = [];
  let total = 0;
  list.forEach((raw, index) => {
    try {
      const o = asObj(raw);
      if (!o) throw new IngestError('no es un objeto');
      const id = String(o.session_id ?? '').trim();
      if (!UUID.test(id)) throw new IngestError('session_id no es un identificador válido');
      if (!Array.isArray(o.samples) || o.samples.length === 0) throw new IngestError('samples debe ser una lista con lecturas');
      total += o.samples.length;
      if (total > MAX_HR_SAMPLES) throw new IngestError(`Demasiadas lecturas (máximo ${MAX_HR_SAMPLES} por envío)`);
      let bad = 0;
      let old = 0;
      const samples: Array<{ t: number; bpm: number }> = [];
      for (const r of o.samples) {
        const s = asObj(r);
        const at = s ? iso(s.at) : null;
        const bpm = s ? num(s.bpm) : null;
        if (!at || bpm === null) { bad++; continue; }
        const t = Date.parse(at) / 1000;
        if (from !== null && t * 1000 < Date.parse(from)) { old++; continue; }
        samples.push({ t, bpm });
      }
      if (samples.length === 0 && old > 0) throw new IngestError('anterior al 1-ene-2027: el puente solo guarda desde esa fecha');
      if (bad > samples.length) throw new IngestError(`demasiadas lecturas ilegibles (${bad} de ${bad + samples.length}): fecha ISO con zona y bpm numérico`);
      const reduced = reduceHr(samples);
      if (!reduced) throw new IngestError('ninguna lectura válida (25-250 lpm)');
      out.push({ session_id: id.toLowerCase(), ...reduced });
    } catch (e) {
      rejected.push({ kind: 'session_hr', index, error: e instanceof Error ? e.message : String(e) });
    }
  });
  return { payload: { session_hr: out }, rejected };
}
