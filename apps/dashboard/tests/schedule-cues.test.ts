// Los avisos de «mezcla» se programan con el reloj de audio: mismos instantes que la pista y se pueden cancelar.
import { describe, expect, it, vi } from 'vitest';
import { PROTOCOLS } from '@shared/cardio.ts';
import { cuesFor } from '@shared/cues.ts';

interface Osc { start: ReturnType<typeof vi.fn>; stop: ReturnType<typeof vi.fn>; frequency: { value: number }; type: string; connect: (n: unknown) => unknown }

function installFakeAudio() {
  const oscs: Osc[] = [];
  const node = () => ({ connect: (n: unknown) => n, disconnect: vi.fn(), gain: { value: 1, setValueAtTime: vi.fn(), exponentialRampToValueAtTime: vi.fn() } });
  class FakeCtx {
    state = 'running';
    currentTime = 100;
    destination = {};
    resume = vi.fn();
    createGain = node;
    createOscillator() {
      const o: Osc = { start: vi.fn(), stop: vi.fn(), frequency: { value: 0 }, type: '', connect: (n) => n };
      oscs.push(o);
      return o;
    }
  }
  (globalThis as unknown as { window: unknown }).window = { AudioContext: FakeCtx };
  return oscs;
}

describe('scheduleCues', () => {
  it('programa todos los pitidos de la sesión y los cancela', async () => {
    const oscs = installFakeAudio();
    vi.resetModules();
    const { scheduleCues, unlockAudio } = await import('../src/workout');
    unlockAudio();
    const cues = cuesFor(PROTOCOLS['airbike-b']!);
    const total = cues.reduce((a, c) => a + c.beeps, 0);
    const cancel = scheduleCues(cues, 0);
    expect(cancel).not.toBeNull();
    expect(oscs).toHaveLength(total);
    // El primer pitido (2 al empezar) arranca justo tras el instante actual.
    expect(oscs[0]!.start.mock.calls[0]![0]).toBeCloseTo(100.1, 1);
    cancel!();
    expect(oscs.every((o) => o.stop.mock.calls.length >= 2)).toBe(true);
  });

  it('al retomar a mitad solo programa lo que falta', async () => {
    const oscs = installFakeAudio();
    vi.resetModules();
    const { scheduleCues, unlockAudio } = await import('../src/workout');
    unlockAudio();
    const cues = cuesFor(PROTOCOLS['airbike-b']!);
    oscs.length = 0;
    scheduleCues(cues, 600);
    const left = cues.filter((c) => c.at + (c.beeps - 1) * 0.28 >= 600 - 0.05).reduce((a, c) => a + c.beeps, 0);
    expect(oscs.length).toBeGreaterThan(0);
    expect(oscs.length).toBeLessThan(left + 3);
  });
});
