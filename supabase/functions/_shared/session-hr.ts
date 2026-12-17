// Análisis del pulso de una sesión de cardio (airbike o carrera) contra las fases que seguía el temporizador.
// Métricas CALCULADAS al leer, nunca guardadas (instrucciones del proyecto, §7). Lógica pura: la prueba vive en
// apps/dashboard/tests/session-hr.test.ts.
//
// Límites que importan al leer los números:
//   * La serie guardada es la media de cada 5 s: los picos salen algo más suaves que el máximo instantáneo.
//   * Las fases cuadran con el reloj solo si no hubo pausas (`paused_sec` = 0): con pausas no se sabe dónde cayeron y
//     solo se dan las cifras de toda la sesión.
//   * Sin zonas de pulso por fórmula: no se juzga si un pulso es «alto» o «bajo». El criterio sigue siendo el esfuerzo
//     percibido (RPE ≤4 en carrera) y poder hablar; aquí solo se describe lo que hizo el pulso.
//   * La recuperación depende de la ventana: tras un intervalo de 40 s con 20 s de suave solo caben 20 s.

export type Point = [number, number]; // [segundos desde 1970, lpm]

export interface SessionPhase { kind: string; label: string; seconds: number }

export interface SessionInput {
  started_at: string;
  ended_at: string;
  paused_sec: number;
  phases: SessionPhase[];
  series: Point[];
}

export interface PhaseStat {
  index: number;
  kind: string;
  label: string;
  /** Segundo de inicio y duración dentro de la sesión. */
  start: number;
  seconds: number;
  /** n.º de intervalo duro (1…N) y cuántos hay, si es duro. */
  bout: { n: number; of: number } | null;
  n: number;
  avg: number | null;
  max: number | null;
  min: number | null;
  /** Pulso al final del tramo (media de los últimos 10 s). */
  end: number | null;
  /** Bajada de pulso tras un tramo duro: `end` menos el pulso al final de la ventana de recuperación. */
  recovery: { drop: number; window: number } | null;
}

export interface Analysis {
  /** Si las fases se pudieron situar en el reloj. */
  aligned: boolean;
  note: string | null;
  durationSec: number;
  overall: { n: number; avg: number | null; max: number | null; min: number | null };
  phases: PhaseStat[];
  hard: {
    count: number;
    firstPeak: number | null;
    lastPeak: number | null;
    avgRecovery: { drop: number; window: number } | null;
  };
  /** Subida del pulso en un tramo largo y estable (continuo suave o trote seguido): 2.ª mitad menos 1.ª, sin los 2 primeros min. */
  drift: { phaseIndex: number; label: string; delta: number } | null;
}

const HARD = new Set(['fuerte', 'maximo', 'trotar']);
const round1 = (x: number) => Math.round(x * 10) / 10;
const mean = (xs: number[]) => (xs.length ? xs.reduce((a, b) => a + b, 0) / xs.length : null);

function inRange(points: { t: number; bpm: number }[], from: number, to: number) {
  return points.filter((p) => p.t >= from && p.t < to).map((p) => p.bpm);
}

export function analyzeSession(input: SessionInput): Analysis {
  const t0 = Date.parse(input.started_at) / 1000;
  const durationSec = Math.max(0, Math.round(Date.parse(input.ended_at) / 1000 - t0));
  const points = input.series.map(([t, bpm]) => ({ t: t - t0, bpm })).filter((p) => Number.isFinite(p.t) && Number.isFinite(p.bpm)).sort((a, b) => a.t - b.t);
  const all = points.map((p) => p.bpm);
  const overall = {
    n: all.length,
    avg: all.length ? round1(mean(all)!) : null,
    max: all.length ? Math.max(...all) : null,
    min: all.length ? Math.min(...all) : null,
  };

  const empty = (note: string): Analysis => ({
    aligned: false, note, durationSec, overall, phases: [],
    hard: { count: 0, firstPeak: null, lastPeak: null, avgRecovery: null }, drift: null,
  });
  if (!input.phases.length) return empty('La sesión no guardó sus fases: solo hay cifras de toda la sesión.');
  if (input.paused_sec > 0) return empty('Hubo pausas durante la sesión: no se sabe dónde cayeron, así que solo hay cifras de toda la sesión.');

  const hardTotal = input.phases.filter((p) => HARD.has(p.kind)).length;
  let acc = 0;
  let boutN = 0;
  const phases: PhaseStat[] = input.phases.map((ph, index) => {
    const start = acc;
    acc += ph.seconds;
    const vals = inRange(points, start, start + ph.seconds);
    const isHard = HARD.has(ph.kind);
    if (isHard) boutN++;
    const lastTen = inRange(points, start + ph.seconds - 10, start + ph.seconds);
    // Recuperación: tras un tramo duro, ventana de hasta 60 s dentro de la fase siguiente (mínimo 20 s).
    let recovery: PhaseStat['recovery'] = null;
    const next = input.phases[index + 1];
    const end = lastTen.length ? mean(lastTen) : null;
    if (isHard && next && !HARD.has(next.kind) && end !== null) {
      const w = Math.min(60, next.seconds);
      if (w >= 20) {
        const after = mean(inRange(points, start + ph.seconds + w - 10, start + ph.seconds + w));
        if (after !== null) recovery = { drop: round1(end - after), window: w };
      }
    }
    return {
      index, kind: ph.kind, label: ph.label, start, seconds: ph.seconds,
      bout: isHard ? { n: boutN, of: hardTotal } : null,
      n: vals.length,
      avg: vals.length ? round1(mean(vals)!) : null,
      max: vals.length ? Math.max(...vals) : null,
      min: vals.length ? Math.min(...vals) : null,
      end: end === null ? null : round1(end),
      recovery,
    };
  });

  const bouts = phases.filter((p) => p.bout && p.max !== null);
  const recs = phases.map((p) => p.recovery).filter((r): r is NonNullable<PhaseStat['recovery']> => r !== null);
  const avgRecovery = recs.length
    ? { drop: round1(recs.reduce((a, r) => a + r.drop, 0) / recs.length), window: Math.round(recs.reduce((a, r) => a + r.window, 0) / recs.length) }
    : null;

  // Deriva: solo en tramos estables y largos (≥ 10 min de continuo suave o de trote seguido).
  let drift: Analysis['drift'] = null;
  for (const p of phases) {
    if (p.seconds < 600 || !(p.kind === 'suave' || p.kind === 'trotar')) continue;
    const from = p.start + 120;
    const mid = (from + p.start + p.seconds) / 2;
    const a = mean(inRange(points, from, mid));
    const b = mean(inRange(points, mid, p.start + p.seconds));
    if (a !== null && b !== null) { drift = { phaseIndex: p.index, label: p.label, delta: round1(b - a) }; break; }
  }

  return {
    aligned: true,
    note: null,
    durationSec,
    overall,
    phases,
    hard: { count: bouts.length, firstPeak: bouts[0]?.max ?? null, lastPeak: bouts.length ? bouts[bouts.length - 1].max : null, avgRecovery },
    drift,
  };
}
