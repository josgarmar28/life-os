// Avisos sonoros del temporizador de cardio como UNA pista de audio (WAV) hecha a medida del protocolo.
// Por qué: los pitidos que genera la página (Web Audio) se cortan cuando el iPhone se bloquea o la web pasa a
// segundo plano; un <audio> que reproduce una pista sí sigue sonando con la pantalla apagada (comprobación
// pendiente en el iPhone de martagon). La pista dura lo que el protocolo y va a 8 kHz y 8 bits (≈0,5 MB/min).
// Lógica pura, sin DOM: la prueba vive en apps/dashboard/tests/cues.test.ts.
import { totalSeconds, type Phase, type Protocol } from './cardio.ts';

export const CUE_SAMPLE_RATE = 8000;
/** Silencio después del aviso final, para que el audio no se corte en seco. */
export const CUE_TAIL_S = 4;
const BEEP_S = 0.18;
const BEEP_GAP_S = 0.28;
const AMPLITUDE = 0.8;

const HARD: ReadonlySet<Phase['kind']> = new Set(['fuerte', 'maximo', 'trotar']);

export interface Cue { at: number; beeps: number; freq: number }

/** Avisos del protocolo: 1 pitido al empezar; en cada cambio de fase, 2 si empieza un tramo duro y 1 si es suave; 3 graves al terminar. */
export function cuesFor(p: Protocol): Cue[] {
  const out: Cue[] = [{ at: 0.05, beeps: 1, freq: 880 }];
  let acc = 0;
  p.phases.forEach((ph, i) => {
    if (i > 0) out.push({ at: acc, beeps: HARD.has(ph.kind) ? 2 : 1, freq: 880 });
    acc += ph.seconds;
  });
  out.push({ at: acc, beeps: 3, freq: 660 });
  return out;
}

/** WAV mono, 8 bits sin signo, con los pitidos en su segundo exacto. */
export function buildCueWav(p: Protocol, sampleRate = CUE_SAMPLE_RATE): Uint8Array {
  const seconds = totalSeconds(p) + CUE_TAIL_S;
  const n = Math.ceil(seconds * sampleRate);
  const data = new Uint8Array(n).fill(128);
  for (const cue of cuesFor(p)) {
    for (let b = 0; b < cue.beeps; b++) {
      const start = Math.round((cue.at + b * BEEP_GAP_S) * sampleRate);
      const len = Math.round(BEEP_S * sampleRate);
      for (let i = 0; i < len && start + i < n; i++) {
        const t = i / sampleRate;
        // Subida y bajada suaves (sin chasquidos).
        const env = Math.min(1, t / 0.015, (BEEP_S - t) / 0.04);
        const v = Math.sin(2 * Math.PI * cue.freq * t) * AMPLITUDE * Math.max(0, env);
        data[start + i] = Math.max(0, Math.min(255, Math.round(128 + v * 127)));
      }
    }
  }
  const out = new Uint8Array(44 + n);
  const view = new DataView(out.buffer);
  const ascii = (off: number, s: string) => { for (let i = 0; i < s.length; i++) out[off + i] = s.charCodeAt(i); };
  ascii(0, 'RIFF'); view.setUint32(4, 36 + n, true); ascii(8, 'WAVE');
  ascii(12, 'fmt '); view.setUint32(16, 16, true); view.setUint16(20, 1, true); view.setUint16(22, 1, true);
  view.setUint32(24, sampleRate, true); view.setUint32(28, sampleRate, true); view.setUint16(32, 1, true); view.setUint16(34, 8, true);
  ascii(36, 'data'); view.setUint32(40, n, true);
  out.set(data, 44);
  return out;
}
