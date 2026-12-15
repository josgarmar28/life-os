import { describe, expect, it } from 'vitest';
import {
  airbikeFor, elapsedMs, pauseClock, positionAt, PROTOCOLS, resumeClock, startClock, suggestLevel, totalSeconds, trotMinutes, type RunEntry,
} from '@shared/cardio.ts';

describe('protocolos de cardio y carrera', () => {
  it('airbike A dura 28 min y B 30 min (10 §18.1)', () => {
    expect(totalSeconds(PROTOCOLS['airbike-a']) / 60).toBe(28);
    expect(totalSeconds(PROTOCOLS['airbike-b']) / 60).toBe(30);
    const a = PROTOCOLS['airbike-a'].phases;
    expect(a.filter((p) => p.kind === 'fuerte')).toHaveLength(8);
    expect(a.filter((p) => p.kind === 'maximo')).toHaveLength(4);
    expect(a.filter((p) => p.kind === 'maximo').every((p) => p.rpe === '9')).toBe(true);
  });

  it('miércoles A, sábado B', () => {
    expect(airbikeFor(3)).toBe('airbike-a');
    expect(airbikeFor(6)).toBe('airbike-b');
  });

  it('niveles de carrera: 5 min andar, bloque, 5 min andar; minutos de trote de la tabla §5', () => {
    const trote = [8, 12, 15, 20, 17, 15, 20, 25, 30];
    trote.forEach((t, i) => {
      const p = PROTOCOLS[`carrera-${i + 1}`];
      expect(trotMinutes(p)).toBe(t);
      expect(p.phases[0]).toMatchObject({ kind: 'calentar', seconds: 300 });
      expect(p.phases.at(-1)).toMatchObject({ kind: 'enfriar', seconds: 300 });
    });
    expect(trotMinutes(PROTOCOLS['carrera-alt-a'])).toBe(24);
    expect(trotMinutes(PROTOCOLS['carrera-alt-b'])).toBe(27);
    expect(totalSeconds(PROTOCOLS['carrera-1']) / 60).toBe(34);
  });

  it('el reloj cuenta contra la hora y sobrevive a las pausas', () => {
    let c = startClock(1_000);
    expect(elapsedMs(c, 11_000)).toBe(10_000);
    c = pauseClock(c, 11_000);
    expect(elapsedMs(c, 500_000)).toBe(10_000);
    c = resumeClock(c, 61_000);
    expect(elapsedMs(c, 71_000)).toBe(20_000);
    expect(pauseClock(pauseClock(c, 80_000), 90_000).pausedAt).toBe(80_000);
  });

  it('posición: fase, siguiente, repetición y fin', () => {
    const p = PROTOCOLS['airbike-a'];
    expect(positionAt(p, 0)).toMatchObject({ index: 0, left: 300, done: false });
    const first = positionAt(p, 300_000);
    expect(first.phase.kind).toBe('fuerte');
    expect(first.repeat).toEqual({ n: 1, of: 8 });
    expect(first.next?.kind).toBe('suave');
    expect(first.left).toBe(40);
    // Último «máximo»: 5 min + 8 min + 2 min + 3 × 2 min = 21 min.
    const lastMax = positionAt(p, (21 * 60 + 5) * 1000);
    expect(lastMax.phase.kind).toBe('maximo');
    expect(lastMax.repeat).toEqual({ n: 4, of: 4 });
    expect(positionAt(p, 28 * 60_000).done).toBe(true);
    expect(positionAt(p, 28 * 60_000).totalLeft).toBe(0);
  });
});

const run = (local_date: string, data: Record<string, unknown>): RunEntry => ({ local_date, data: { estado: 'hecha', ...data } });

describe('nivel de carrera sugerido', () => {
  it('sin salidas: nivel 1', () => {
    expect(suggestLevel([], '2027-01-24').level).toBe(1);
    expect(suggestLevel([run('2027-01-24', { estado: 'saltada', nivel: 1 })], '2027-01-31').level).toBe(1);
  });

  it('sube con esfuerzo ≤4 y sin dolor, y avisa de lo que no puede comprobar', () => {
    const s = suggestLevel([run('2027-01-24', { nivel: 1, esfuerzo: 3, molestia: 0 })], '2027-01-31');
    expect(s.level).toBe(2);
    expect(s.reason).toMatch(/pierna del martes/);
  });

  it('repite con esfuerzo >4 o molestia ámbar', () => {
    expect(suggestLevel([run('2027-01-24', { nivel: 2, esfuerzo: 6, molestia: 0 })], '2027-01-31').level).toBe(2);
    const amber = suggestLevel([run('2027-01-24', { nivel: 2, esfuerzo: 3, molestia: 3 })], '2027-01-31');
    expect(amber.level).toBe(2);
    expect(amber.red).toBe(false);
  });

  it('molestia roja: repite y avisa de parar', () => {
    const s = suggestLevel([run('2027-01-24', { nivel: 3, esfuerzo: 3, molestia: 5 })], '2027-01-31');
    expect(s).toMatchObject({ level: 3, red: true });
  });

  it('pausas: 2 semanas repite, 3 o más baja 2', () => {
    const e = [run('2027-02-07', { nivel: 4, esfuerzo: 3, molestia: 0 })];
    expect(suggestLevel(e, '2027-02-14').level).toBe(5);
    expect(suggestLevel(e, '2027-02-21').level).toBe(4);
    expect(suggestLevel(e, '2027-02-28').level).toBe(2);
    expect(suggestLevel([run('2027-02-07', { nivel: 2 })], '2027-03-07').level).toBe(1);
  });

  it('usa la última salida hecha y no pasa del 9', () => {
    const s = suggestLevel([run('2027-03-07', { nivel: 8, esfuerzo: 3 }), run('2027-03-14', { nivel: 9, esfuerzo: 4, molestia: 1 })], '2027-03-21');
    expect(s.level).toBe(9);
  });
});
