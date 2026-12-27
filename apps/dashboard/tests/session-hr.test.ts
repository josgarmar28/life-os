// Análisis del pulso por sesión con series sintéticas (aún no hay datos reales: el puente guarda desde el 28-dic-2026).
import { describe, expect, it } from 'vitest';
import { PROTOCOLS } from '@shared/cardio.ts';
import { analyzeSession, type Point } from '@shared/session-hr.ts';

const START = '2027-01-06T05:00:00Z';
const t0 = Date.parse(START) / 1000;

/** Serie de un punto cada 5 s con el pulso que dé `f(segundo)`. */
function series(seconds: number, f: (s: number) => number): Point[] {
  const out: Point[] = [];
  for (let s = 0; s < seconds; s += 5) out.push([t0 + s, f(s)]);
  return out;
}
const iso = (sec: number) => new Date((t0 + sec) * 1000).toISOString();
const phasesOf = (id: string) => PROTOCOLS[id]!.phases.map((p) => ({ kind: p.kind, label: p.label, seconds: p.seconds }));

describe('analyzeSession', () => {
  it('intervalos del airbike A: pico, final y recuperación de cada tramo duro', () => {
    const phases = phasesOf('airbike-a');
    const total = phases.reduce((a, p) => a + p.seconds, 0);
    // Pulso de ejemplo: sube en cada tramo duro y baja en el suave.
    let acc = 0;
    const bounds = phases.map((p) => { const s = acc; acc += p.seconds; return { s, e: acc, kind: p.kind }; });
    const f = (s: number) => {
      const b = bounds.find((x) => s >= x.s && s < x.e)!;
      return b.kind === 'maximo' ? 170 : b.kind === 'fuerte' ? 150 : b.kind === 'suave' ? 125 : 110;
    };
    const a = analyzeSession({ started_at: START, ended_at: iso(total), paused_sec: 0, phases, series: series(total, f) });
    expect(a.aligned).toBe(true);
    expect(a.overall.n).toBe(total / 5);
    expect(a.hard.count).toBe(12); // 8 fuertes + 4 máximos
    expect(a.hard.firstPeak).toBe(150);
    expect(a.hard.lastPeak).toBe(170);
    const firstHard = a.phases.find((p) => p.bout?.n === 1)!;
    expect(firstHard.bout).toEqual({ n: 1, of: 12 });
    expect(firstHard.avg).toBe(150);
    // Tras el fuerte (40 s) solo caben 20 s de suave: 150 → 125.
    expect(firstHard.recovery).toEqual({ drop: 25, window: 20 });
    // Tras el máximo (30 s) hay 90 s de suave: ventana de 60 s, 170 → 125.
    const firstMax = a.phases.find((p) => p.kind === 'maximo')!;
    expect(firstMax.recovery).toEqual({ drop: 45, window: 60 });
    expect(a.drift).toBeNull();
  });

  it('continuo suave del airbike B: la deriva sale de la 2.ª mitad frente a la 1.ª', () => {
    const phases = phasesOf('airbike-b');
    const total = phases.reduce((a, p) => a + p.seconds, 0);
    // Calentamiento 5 min; continuo 20 min con subida lenta de 120 a 135 lpm.
    const f = (s: number) => (s < 300 ? 100 : s < 1500 ? 120 + ((s - 300) / 1200) * 15 : 105);
    const a = analyzeSession({ started_at: START, ended_at: iso(total), paused_sec: 0, phases, series: series(total, f) });
    expect(a.drift?.label).toBe('Continuo suave');
    expect(a.drift!.delta).toBeGreaterThan(5);
    expect(a.drift!.delta).toBeLessThan(10);
    expect(a.hard.count).toBe(0);
  });

  it('con pausas no se alinean las fases y solo hay cifras globales', () => {
    const phases = phasesOf('carrera-1');
    const a = analyzeSession({ started_at: START, ended_at: iso(1800), paused_sec: 60, phases, series: series(1800, () => 140) });
    expect(a.aligned).toBe(false);
    expect(a.note).toMatch(/pausas/);
    expect(a.phases).toEqual([]);
    expect(a.overall.avg).toBe(140);
  });

  it('sin fases guardadas, solo cifras globales; sin lecturas, todo nulo', () => {
    expect(analyzeSession({ started_at: START, ended_at: iso(600), paused_sec: 0, phases: [], series: series(600, () => 120) }).note).toMatch(/fases/);
    const none = analyzeSession({ started_at: START, ended_at: iso(1800), paused_sec: 0, phases: phasesOf('carrera-1'), series: [] });
    expect(none.overall.avg).toBeNull();
    expect(none.phases.every((p) => p.avg === null && p.recovery === null)).toBe(true);
  });

  it('una sesión terminada antes: las fases sin lecturas quedan vacías', () => {
    const phases = phasesOf('carrera-1');
    const a = analyzeSession({ started_at: START, ended_at: iso(600), paused_sec: 0, phases, series: series(600, () => 130) });
    expect(a.phases[0]!.avg).toBe(130);
    expect(a.phases[a.phases.length - 1]!.avg).toBeNull();
  });
});
