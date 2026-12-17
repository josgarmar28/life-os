import { describe, expect, it } from 'vitest';
import { PROTOCOLS, totalSeconds } from '@shared/cardio.ts';
import { buildCueWav, CUE_SAMPLE_RATE, CUE_TAIL_S, cuesFor } from '@shared/cues.ts';

const SR = CUE_SAMPLE_RATE;
const sample = (wav: Uint8Array, sec: number) => wav[44 + Math.round(sec * SR)];
/** ¿Hay sonido (algo que no sea el silencio 128) entre dos instantes? */
const loud = (wav: Uint8Array, from: number, to: number) => {
  for (let i = Math.round(from * SR); i < Math.round(to * SR); i++) if (Math.abs(wav[44 + i] - 128) > 20) return true;
  return false;
};

describe('avisos sonoros como pista de audio', () => {
  it('airbike A: 2 pitidos al empezar, cuenta atrás 3-2-1 antes de cada cambio, 3 agudos al duro, 2 graves al suave y 4 graves al terminar', () => {
    const p = PROTOCOLS['airbike-a'];
    const cues = cuesFor(p);
    expect(cues[0]).toMatchObject({ beeps: 2, freq: 880 });
    // 5' calentar → primer fuerte a los 300 s; luego suave a los 340 s
    expect(cues.filter((c) => c.pip && c.at >= 297 && c.at < 300).map((c) => c.at)).toEqual([297, 298, 299]);
    expect(cues.find((c) => c.at === 300)).toEqual({ at: 300, beeps: 3, freq: 988 });
    expect(cues.find((c) => c.at === 340)).toEqual({ at: 340, beeps: 2, freq: 660 });
    expect(cues.at(-1)).toEqual({ at: totalSeconds(p), beeps: 4, freq: 660 });
    // 3 pitidos de cuenta atrás por cada fase (también antes del final)
    expect(cues.filter((c) => c.pip)).toHaveLength(p.phases.length * 3);
  });

  it('la carrera marca trotar con 3 agudos y andar con 2 graves', () => {
    const p = PROTOCOLS['carrera-1'];
    const cues = cuesFor(p);
    let acc = 0;
    p.phases.forEach((ph, i) => {
      if (i > 0) expect(cues.find((c) => c.at === acc && !c.pip)).toMatchObject(ph.kind === 'trotar' ? { beeps: 3, freq: 988 } : { beeps: 2, freq: 660 });
      acc += ph.seconds;
    });
  });

  it('los avisos no se pisan: entre un aviso y el siguiente cabe el primero entero', () => {
    for (const p of Object.values(PROTOCOLS)) {
      const cues = cuesFor(p);
      cues.slice(0, -1).forEach((c, i) => {
        const dur = c.pip ? 0.08 : (c.beeps - 1) * 0.28 + 0.18;
        expect(cues[i + 1].at - c.at, `${p.id} @${c.at}`).toBeGreaterThanOrEqual(dur - 1e-9);
      });
    }
  });

  it('el WAV es válido, dura el protocolo más la cola y tiene silencio entre los avisos', () => {
    const p = PROTOCOLS['airbike-b'];
    const wav = buildCueWav(p);
    const dv = new DataView(wav.buffer);
    const txt = (o: number, n: number) => String.fromCharCode(...wav.slice(o, o + n));
    expect([txt(0, 4), txt(8, 4), txt(12, 4), txt(36, 4)]).toEqual(['RIFF', 'WAVE', 'fmt ', 'data']);
    expect(dv.getUint16(20, true)).toBe(1); // PCM
    expect(dv.getUint32(24, true)).toBe(SR);
    expect(dv.getUint16(34, true)).toBe(8);
    const n = dv.getUint32(40, true);
    expect(n).toBe(Math.ceil((totalSeconds(p) + CUE_TAIL_S) * SR));
    expect(wav.length).toBe(44 + n);
    expect(dv.getUint32(4, true)).toBe(36 + n);
    // Suena al empezar, en la cuenta atrás y a los 5 min (cambio de fase) y al terminar; en medio, silencio.
    expect(loud(wav, 0, 0.3)).toBe(true);
    expect(loud(wav, 300, 300.3)).toBe(true);
    expect(loud(wav, totalSeconds(p), totalSeconds(p) + 1)).toBe(true);
    expect(loud(wav, 10, 290)).toBe(false);
    expect(loud(wav, 296.5, 296.99)).toBe(false);
    expect(loud(wav, 297, 297.08)).toBe(true); // primer pitido de la cuenta atrás
    expect(loud(wav, 303, 1190)).toBe(false);
    expect(sample(wav, 100)).toBe(128);
  });

  it('el tamaño de la pista más larga cabe de sobra (≈0,5 MB por minuto)', () => {
    const longest = Math.max(...Object.values(PROTOCOLS).map((p) => totalSeconds(p)));
    expect(buildCueWav(PROTOCOLS['carrera-9']).length).toBeLessThan(25 * 1024 * 1024);
    expect(longest).toBeLessThanOrEqual(50 * 60);
  });
});
