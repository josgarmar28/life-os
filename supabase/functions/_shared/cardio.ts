// Modo cardio y carrera: protocolos del temporizador (airbike y carrera suave), reloj de sesión con pausas
// y nivel que sugiere la regla de `entrenamiento/10` §5 y §18. Lógica pura, sin red ni DOM: la prueba vive
// en apps/dashboard/tests/cardio.test.ts. Los protocolos están aprobados por martagon (15-dic).
//
// Sin zonas de pulso por fórmula: el criterio es el esfuerzo percibido (RPE) y la prueba de la conversación.

export type PhaseKind = 'calentar' | 'fuerte' | 'maximo' | 'suave' | 'pausa' | 'enfriar' | 'andar' | 'trotar';

export interface Phase {
  kind: PhaseKind;
  label: string;
  seconds: number;
  /** Esfuerzo percibido orientativo (texto: «7-8»). */
  rpe?: string;
}

export interface Protocol {
  id: string;
  name: string;
  modality: 'airbike' | 'carrera';
  /** Nivel de carrera (1-9) o null. Los escalones alternativos A y B no tienen número. */
  level: number | null;
  phases: Phase[];
}

const min = (m: number) => m * 60;

function repeat(n: number, make: () => Phase[]): Phase[] {
  return Array.from({ length: n }, make).flat();
}

const airbikeA: Phase[] = [
  { kind: 'calentar', label: 'Calentamiento', seconds: min(5), rpe: '3-4' },
  ...repeat(8, () => [
    { kind: 'fuerte', label: 'Fuerte', seconds: 40, rpe: '7-8' } as Phase,
    { kind: 'suave', label: 'Suave', seconds: 20, rpe: '2-3' } as Phase,
  ]),
  { kind: 'pausa', label: 'Pausa media', seconds: min(2), rpe: '4-5' },
  // RPE 9, no 10: en déficit no se llega al máximo absoluto.
  ...repeat(4, () => [
    { kind: 'maximo', label: 'Máximo', seconds: 30, rpe: '9' } as Phase,
    { kind: 'suave', label: 'Suave', seconds: 90, rpe: '2-3' } as Phase,
  ]),
  { kind: 'enfriar', label: 'Enfriamiento', seconds: min(5), rpe: '2' },
];

const airbikeB: Phase[] = [
  { kind: 'calentar', label: 'Calentamiento', seconds: min(5), rpe: '3' },
  { kind: 'suave', label: 'Continuo suave', seconds: min(20), rpe: '4-5' },
  { kind: 'enfriar', label: 'Enfriamiento', seconds: min(5), rpe: '2' },
];

const walk = (m: number): Phase => ({ kind: 'andar', label: 'Andar', seconds: min(m) });
const run = (m: number): Phase => ({ kind: 'trotar', label: 'Trotar', seconds: min(m), rpe: '≤4' });
const intervals = (n: number, r: number, w: number): Phase[] => repeat(n, () => [run(r), walk(w)]);

/** Siempre: 5 min andando, bloque, 5 min andando (`10` §18.2). */
const runBlock = (block: Phase[]): Phase[] => [
  { ...walk(5), kind: 'calentar', label: 'Andar (calentar)' }, ...block, { ...walk(5), kind: 'enfriar', label: 'Andar (enfriar)' },
];

const RUN_BLOCKS: Record<string, { name: string; level: number | null; block: Phase[] }> = {
  'carrera-1': { name: 'Nivel 1: 8 × (1 min trote + 2 min andar)', level: 1, block: intervals(8, 1, 2) },
  'carrera-2': { name: 'Nivel 2: 6 × (2 + 2)', level: 2, block: intervals(6, 2, 2) },
  'carrera-3': { name: 'Nivel 3: 5 × (3 + 2)', level: 3, block: intervals(5, 3, 2) },
  'carrera-4': { name: 'Nivel 4: 4 × (5 + 2)', level: 4, block: intervals(4, 5, 2) },
  'carrera-5': { name: 'Nivel 5: 12 trote + 2 andar + 5 trote', level: 5, block: [run(12), walk(2), run(5)] },
  'carrera-6': { name: 'Nivel 6: 15 trote seguidos', level: 6, block: [run(15)] },
  'carrera-7': { name: 'Nivel 7: 20 seguidos', level: 7, block: [run(20)] },
  'carrera-8': { name: 'Nivel 8: 25 seguidos', level: 8, block: [run(25)] },
  'carrera-9': { name: 'Nivel 9: 30 seguidos', level: 9, block: [run(30)] },
  'carrera-alt-a': { name: 'Alternativa A (antes del 7): 3 × (8 trote + 2 andar)', level: null, block: intervals(3, 8, 2) },
  'carrera-alt-b': { name: 'Alternativa B (antes del 8): 15 trote + 2 andar + 12 trote', level: null, block: [run(15), walk(2), run(12)] },
};

export const PROTOCOLS: Record<string, Protocol> = {
  'airbike-a': { id: 'airbike-a', name: 'Airbike A: intervalos (28 min)', modality: 'airbike', level: null, phases: airbikeA },
  'airbike-b': { id: 'airbike-b', name: 'Airbike B: continuo suave (30 min)', modality: 'airbike', level: null, phases: airbikeB },
  ...Object.fromEntries(Object.entries(RUN_BLOCKS).map(([id, b]) => [id, {
    id, name: b.name, modality: 'carrera' as const, level: b.level, phases: runBlock(b.block),
  }])),
};

export const RUN_LEVELS = [1, 2, 3, 4, 5, 6, 7, 8, 9];
/** Primera salida de carrera aprobada (domingo 24-ene-2027, `10` §4). Antes de esa fecha no se ofrece. */
export const RUN_START = '2027-01-24';

export const totalSeconds = (p: Protocol) => p.phases.reduce((a, x) => a + x.seconds, 0);
/** Minutos de trote del protocolo (campo `trote_min` del formulario Carrera). */
export const trotMinutes = (p: Protocol) => Math.round(p.phases.filter((x) => x.kind === 'trotar').reduce((a, x) => a + x.seconds, 0) / 60);

/** Protocolo de airbike que toca según el día ISO (1 = lunes): miércoles A, sábado B (`10` §18.1). */
export function airbikeFor(weekday: number): 'airbike-a' | 'airbike-b' {
  return weekday === 6 ? 'airbike-b' : 'airbike-a';
}

// ---------------------------------------------------------------------------
// Reloj de sesión: cuenta contra la hora de inicio, así que sobrevive a bloquear el móvil.
// ---------------------------------------------------------------------------

export interface Clock {
  /** ms epoch del inicio. */
  startedAt: number;
  /** Milisegundos acumulados en pausa (sin contar la pausa en curso). */
  pausedMs: number;
  /** ms epoch en que se pausó, o null si corre. */
  pausedAt: number | null;
}

export const startClock = (now: number): Clock => ({ startedAt: now, pausedMs: 0, pausedAt: null });
export const pauseClock = (c: Clock, now: number): Clock => (c.pausedAt === null ? { ...c, pausedAt: now } : c);
export const resumeClock = (c: Clock, now: number): Clock => (c.pausedAt === null ? c : { ...c, pausedMs: c.pausedMs + (now - c.pausedAt), pausedAt: null });
export function elapsedMs(c: Clock, now: number): number {
  const end = c.pausedAt ?? now;
  return Math.max(0, end - c.startedAt - c.pausedMs);
}

export interface Position {
  index: number;
  phase: Phase;
  next: Phase | null;
  /** Segundos que faltan de la fase actual (redondeado hacia arriba). */
  left: number;
  /** Segundos que faltan de toda la sesión. */
  totalLeft: number;
  /** Número de intervalo «fuerte/máximo» o «trotar» en curso y cuántos hay (para «3 de 8»). */
  repeat: { n: number; of: number } | null;
  done: boolean;
}

export function positionAt(p: Protocol, ms: number): Position {
  const total = totalSeconds(p) * 1000;
  const key = (x: Phase) => (x.kind === 'fuerte' ? 'fuerte' : x.kind === 'maximo' ? 'maximo' : x.kind === 'trotar' ? 'trotar' : null);
  let acc = 0;
  for (let i = 0; i < p.phases.length; i++) {
    const ph = p.phases[i];
    const end = acc + ph.seconds * 1000;
    if (ms < end) {
      const k = key(ph);
      let rep: Position['repeat'] = null;
      if (k) {
        const same = p.phases.map((x, j) => ({ x, j })).filter(({ x }) => key(x) === k);
        rep = { n: same.findIndex(({ j }) => j === i) + 1, of: same.length };
      }
      return { index: i, phase: ph, next: p.phases[i + 1] ?? null, left: Math.ceil((end - ms) / 1000), totalLeft: Math.ceil((total - ms) / 1000), repeat: rep, done: false };
    }
    acc = end;
  }
  const last = p.phases[p.phases.length - 1];
  return { index: p.phases.length - 1, phase: last, next: null, left: 0, totalLeft: 0, repeat: null, done: true };
}

// ---------------------------------------------------------------------------
// Nivel de carrera sugerido (`10` §5 y §6). Es una SUGERENCIA: la aprueba él.
// ---------------------------------------------------------------------------

export interface RunEntry {
  local_date: string;
  data: Record<string, unknown>;
}

export interface LevelSuggestion {
  level: number;
  reason: string;
  /** Hay que parar y consultar (molestia roja). */
  red: boolean;
}

const dayMs = 86_400_000;
const days = (a: string, b: string) => Math.round((Date.parse(`${b}T12:00:00Z`) - Date.parse(`${a}T12:00:00Z`)) / dayMs);
const n = (v: unknown): number | null => (typeof v === 'number' && Number.isFinite(v) ? v : null);

export function suggestLevel(entries: RunEntry[], today: string): LevelSuggestion {
  const done = entries
    .filter((e) => e.data.estado === 'hecha' && n(e.data.nivel) !== null)
    .sort((a, b) => (a.local_date < b.local_date ? 1 : -1));
  if (!done.length) return { level: 1, reason: 'Primera salida: nivel 1 (sin base de corredor).', red: false };

  const last = done[0];
  const lv = Math.min(9, Math.max(1, n(last.data.nivel)!));
  const gap = days(last.local_date, today);
  const effort = n(last.data.esfuerzo);
  const pain = n(last.data.molestia) ?? 0;

  if (pain >= 5) return { level: lv, reason: `Última salida con molestia ${pain}/10 (rojo): no corras; parar 1-2 semanas y fisio. Al volver, repite el nivel ${lv}.`, red: true };
  if (gap >= 21) return { level: Math.max(1, lv - 2), reason: `Llevas ${Math.floor(gap / 7)} semanas sin correr: bajas 2 niveles (del ${lv} al ${Math.max(1, lv - 2)}).`, red: false };
  if (gap >= 14) return { level: lv, reason: `Llevas ${Math.floor(gap / 7)} semanas sin correr: repites el nivel ${lv}.`, red: false };
  if (pain >= 3) return { level: lv, reason: `Última salida con molestia ${pain}/10 (ámbar): repites el nivel ${lv} y me lo dices.`, red: false };
  if (effort !== null && effort > 4) return { level: lv, reason: `Esfuerzo ${effort}/10 (objetivo ≤4): repites el nivel ${lv}.`, red: false };
  if (lv >= 9) return { level: 9, reason: 'Nivel 9 (meta): consolidar 3-4 salidas de 30 min antes de cambiar nada.', red: false };
  return {
    level: lv + 1,
    reason: `Última salida: nivel ${lv}, esfuerzo ${effort ?? '—'}/10 y sin dolor. Sube al ${lv + 1} solo si además llevas 2 días sin molestia nueva y la pierna del martes está igual o mejor; si no, repite el ${lv}.`,
    red: false,
  };
}
