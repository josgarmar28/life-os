// Avisos sonoros del temporizador de cardio como UNA pista de audio (WAV) hecha a medida del protocolo.
// Por qué: los pitidos que genera la página (Web Audio) se cortan cuando el iPhone se bloquea o la web pasa a
// segundo plano; un <audio> que reproduce una pista sí sigue sonando con la pantalla apagada (comprobación
// pendiente en el iPhone de martagon). La pista dura lo que el protocolo y va a 8 kHz y 8 bits (≈0,5 MB/min).
// Pitidos: cuenta atrás corta + aviso largo distinto para tramo duro o suave, para saber qué toca sin mirar el móvil.
// Lógica pura, sin DOM: la prueba vive en apps/dashboard/tests/cues.test.ts.
import { totalSeconds, type Phase, type Protocol } from './cardio.ts';

export const CUE_SAMPLE_RATE = 8000;
/** Silencio después del aviso final, para que el audio no se corte en seco. */
export const CUE_TAIL_S = 4;
const BEEP_S = 0.18;
const BEEP_GAP_S = 0.28;
const PIP_S = 0.08;
const AMPLITUDE = 0.8;
/** Segundos antes de cada cambio en que suena un pitido corto de cuenta atrás (3, 2, 1). */
export const WARN_SECONDS = [3, 2, 1];
/** Las fases más cortas que esto no llevan cuenta atrás (no cabría). */
const MIN_WARN_PHASE_S = 8;

const HARD: ReadonlySet<Phase['kind']> = new Set(['fuerte', 'maximo', 'trotar']);

export interface Cue { at: number; beeps: number; freq: number; /** pitido corto de cuenta atrás */ pip?: boolean }

/** Aviso al empezar una fase: 3 pitidos agudos si es un tramo duro o de trote, 2 graves si es suave o de andar. */
export const changeCue = (kind: Phase['kind']): { beeps: number; freq: number } => (HARD.has(kind) ? { beeps: 3, freq: 988 } : { beeps: 2, freq: 660 });
/** Aviso final: 4 pitidos graves. */
export const END_CUE = { beeps: 4, freq: 660 };

/**
 * Avisos del protocolo: 2 pitidos al empezar; cuenta atrás de 3 pitidos cortos antes de cada cambio (y antes del final);
 * y en cada cambio, 3 agudos si empieza un tramo duro o 2 graves si es suave; 4 graves al terminar.
 */
export function cuesFor(p: Protocol): Cue[] {
  const out: Cue[] = [{ at: 0.05, beeps: 2, freq: 880 }];
  let acc = 0;
  p.phases.forEach((ph, i) => {
    if (i > 0) out.push({ at: acc, ...changeCue(ph.kind) });
    const end = acc + ph.seconds;
    if (ph.seconds >= MIN_WARN_PHASE_S) for (const w of WARN_SECONDS) out.push({ at: end - w, beeps: 1, freq: 1200, pip: true });
    acc = end;
  });
  out.push({ at: acc, ...END_CUE });
  return out.sort((x, y) => x.at - y.at);
}

/** WAV mono, 8 bits sin signo, con los pitidos en su segundo exacto. */
export function buildCueWav(p: Protocol, sampleRate = CUE_SAMPLE_RATE): Uint8Array {
  const seconds = totalSeconds(p) + CUE_TAIL_S;
  const n = Math.ceil(seconds * sampleRate);
  const data = new Uint8Array(n).fill(128);
  for (const cue of cuesFor(p)) {
    for (let b = 0; b < cue.beeps; b++) {
      const start = Math.round((cue.at + b * BEEP_GAP_S) * sampleRate);
      const dur = cue.pip ? PIP_S : BEEP_S;
      const len = Math.round(dur * sampleRate);
      for (let i = 0; i < len && start + i < n; i++) {
        const t = i / sampleRate;
        // Subida y bajada suaves (sin chasquidos).
        const env = Math.min(1, t / 0.01, (dur - t) / 0.025);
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
