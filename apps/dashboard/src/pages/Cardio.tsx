// Modo cardio y carrera: temporizador guiado del airbike (A/B) y de la carrera suave (niveles 1-9), con
// aviso sonoro en cada cambio de fase, pausa y cierre en 30 s (esfuerzo, molestia, hecha o saltada).
// Funciona sin cobertura: el estado se guarda en el teléfono y el registro va a la cola si no hay red.
// Los protocolos y la regla de nivel son los aprobados en entrenamiento/10 §5, §6 y §18.
import { useEffect, useMemo, useRef, useState } from 'react';
import { beep, scheduleCues, unlockAudio, useFocusMode, useTick, useWakeLock } from '../workout';
import { addDays, localDate } from '@shared/stats.ts';
import { isoWeekday } from '@shared/plans.ts';
import {
  airbikeFor, elapsedMs, pauseClock, positionAt, PROTOCOLS, resumeClock, RUN_LEVELS, RUN_START, startClock, suggestLevel,
  totalSeconds, trotMinutes, type Clock, type Phase, type Protocol, type RunEntry,
} from '@shared/cardio.ts';
import { buildCueWav, changeCue, cuesFor, END_CUE } from '@shared/cues.ts';
import { loadEntries, useStructure } from '../data';
import { Link } from '../router';
import { Icon } from '../components/Icon';
import { explainError } from '../supabase';
import { send } from '../outbox';
import { shortDate } from '../plans';

type Mode = 'airbike' | 'carrera';
interface Saved {
  protocolId: string;
  stage: 'running' | 'closing';
  clock: Clock;
  /** Milisegundos recorridos al terminar (o al acabar antes de tiempo). */
  endedMs: number | null;
  skipped: boolean;
  requestId: string;
}

const key = (date: string, mode: Mode) => `lifeos.cardio.${mode}.${date}`;
/** Marca que el airbike del día ya está registrado: el modo entreno no vuelve a pedir los minutos. */
export const cardioSavedKey = (date: string) => `lifeos.cardio.saved.${date}`;
const ZONES: [string, string][] = [['espinilla', 'Espinilla'], ['aquiles', 'Aquiles'], ['rodilla', 'Rodilla'], ['pie', 'Pie'], ['cadera', 'Cadera'], ['otra', 'Otra']];
/** Color de la pantalla según la fase: rojo = esfuerzo, verde = suave o andar, azul = calentar, enfriar o pausa. */
function phaseTone(kind: Protocol['phases'][number]['kind']): 'hard' | 'easy' | 'calm' {
  if (kind === 'fuerte' || kind === 'maximo' || kind === 'trotar') return 'hard';
  if (kind === 'suave' || kind === 'andar') return 'easy';
  return 'calm';
}
const PHASE_ICON = { calentar: 'flame', fuerte: 'zap', maximo: 'zap', suave: 'leaf', pausa: 'pause', enfriar: 'snowflake', andar: 'footprints', trotar: 'bike' } as const;
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.max(0, s % 60)).padStart(2, '0')}`;
const num = (s: string) => { const t = s.trim().replace(',', '.'); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? n : NaN; };

function readSaved(k: string): Saved | null {
  try { const raw = localStorage.getItem(k); return raw ? (JSON.parse(raw) as Saved) : null; } catch { return null; }
}
function writeSaved(k: string, v: Saved | null) {
  try { if (v) localStorage.setItem(k, JSON.stringify(v)); else localStorage.removeItem(k); } catch { /* sin almacenamiento */ }
}


/**
 * Con música puesta, un <audio> normal de iOS la corta (categoría «playback», exclusiva). Con «transient» el sistema
 * deja sonar los pitidos por encima de la música (la baja un momento) sin pararla. No todos los iOS lo admiten:
 * si no existe `navigator.audioSession`, no se hace nada. Devuelve el tipo que quedó (para la prueba de avisos).
 */
function mixWithMusic(type: 'transient' | 'ambient' | 'auto'): string {
  try {
    const as = (navigator as Navigator & { audioSession?: { type: string } }).audioSession;
    if (!as) return 'no disponible';
    as.type = type;
    return as.type;
  } catch { return 'error'; }
}

/**
 * Cómo suenan los avisos. «mezcla» = pitidos de Web Audio programados con el reloj de audio: se mezclan con la música sin
 * cortarla, pero solo suenan con la pantalla encendida y el iPhone sin silenciar. «transient» y «ambient» = pista de audio
 * con ese tipo de sesión (se prueban en la prueba de avisos; la pista corta la música si el sistema no la mezcla).
 */
type CueMode = 'mezcla' | 'transient' | 'ambient';
const CUE_MODE_KEY = 'lifeos.cardio.cuemode';
const CUE_MODES: { id: CueMode; label: string }[] = [
  { id: 'mezcla', label: 'Pitidos mezclados con la música' },
  { id: 'transient', label: 'Pista «transient»' },
  { id: 'ambient', label: 'Pista «ambient»' },
];
function readCueMode(): CueMode {
  try { const v = localStorage.getItem(CUE_MODE_KEY); return v === 'transient' || v === 'ambient' ? v : 'mezcla'; } catch { return 'mezcla'; }
}
function writeCueMode(m: CueMode) { try { localStorage.setItem(CUE_MODE_KEY, m); } catch { /* sin almacenamiento */ } }

/** Controles de la pantalla de bloqueo (pausa/seguir): son órdenes del usuario, a diferencia de una pausa del sistema. */
function setMediaHandlers(h: { pause: () => void; play: () => void } | null) {
  try {
    const ms = (navigator as Navigator & { mediaSession?: MediaSession }).mediaSession;
    if (!ms) return;
    ms.setActionHandler('pause', h ? h.pause : null);
    ms.setActionHandler('play', h ? h.play : null);
  } catch { /* acción no admitida */ }
}

/**
 * Avisos como pista de audio (un <audio> sigue sonando con el iPhone bloqueado; los pitidos de Web Audio no).
 * `ok` pasa a true cuando el navegador acepta reproducir; mientras no, se usan los pitidos de la página.
 * Hay que empezar dentro de un toque del usuario (Empezar / Seguir).
 */
function useCueTrack(onUserPause: () => void, onUserPlay: () => void, onSystemPause: () => void) {
  const track = useRef<{ audio: HTMLAudioElement; url: string; ok: boolean; own: number } | null>(null);
  const handlers = useRef({ onUserPause, onUserPlay, onSystemPause });
  handlers.current = { onUserPause, onUserPlay, onSystemPause };
  const lastResume = useRef(0);
  /** Cancelador de los pitidos programados (modo «mezcla»). */
  const web = useRef<(() => void) | null>(null);

  const stop = (delayMs = 0) => {
    const w = web.current;
    web.current = null;
    if (w) { if (delayMs > 0) setTimeout(w, delayMs); else w(); }
    const t = track.current;
    if (!t) return;
    track.current = null;
    setMediaHandlers(null);
    const end = () => { try { t.audio.pause(); t.audio.removeAttribute('src'); t.audio.load(); } catch { /* ya parado */ } URL.revokeObjectURL(t.url); };
    if (delayMs > 0) setTimeout(end, delayMs); else end();
  };
  useEffect(() => () => stop(), []); // eslint-disable-line react-hooks/exhaustive-deps

  /** Empieza (o retoma) en el segundo `atSec`. Devuelve true si el navegador acepta reproducir. */
  const play = (protocol: Protocol, atSec: number): Promise<boolean> => {
    try {
      if (readCueMode() === 'mezcla') {
        web.current?.();
        mixWithMusic('auto');
        web.current = scheduleCues(cuesFor(protocol), atSec);
        return Promise.resolve(web.current !== null);
      }
      let t = track.current;
      if (!t) {
        const url = URL.createObjectURL(new Blob([buildCueWav(protocol) as BlobPart], { type: 'audio/wav' }));
        mixWithMusic(readCueMode() === 'ambient' ? 'ambient' : 'transient');
        const audio = new Audio(url);
        audio.preload = 'auto';
        const mine = { audio, url, ok: false, own: 0 };
        // Pausa que no viene de la app ni de los controles de bloqueo: la hace el sistema (p. ej. iOS al bloquear la pantalla).
        // El reloj NO se toca (cuenta contra la hora de inicio); solo se intenta retomar el audio, como mucho una vez por segundo.
        audio.addEventListener('pause', () => {
          if (track.current !== mine || mine.own !== 0 || audio.ended) return;
          if (Date.now() - lastResume.current < 1000) return;
          lastResume.current = Date.now();
          handlers.current.onSystemPause();
        });
        setMediaHandlers({
          pause: () => { pause(); handlers.current.onUserPause(); },
          play: () => handlers.current.onUserPlay(),
        });
        try {
          const ms = (navigator as Navigator & { mediaSession?: MediaSession }).mediaSession;
          if (ms) ms.metadata = new MediaMetadata({ title: protocol.name, artist: 'LIFE OS' });
        } catch { /* sin pantalla de bloqueo */ }
        track.current = t = mine;
      }
      const cur = t;
      cur.own++;
      // Solo se salta de posición si la pista está parada o va desfasada (así no se corta al volver a la app).
      if (atSec > 0 && (cur.audio.paused || Math.abs(cur.audio.currentTime - atSec) > 2)) { try { cur.audio.currentTime = atSec; } catch { /* aún sin cargar */ } }
      return cur.audio.play().then(() => { cur.ok = true; cur.own--; return true; }, () => { cur.own--; cur.ok = false; return false; });
    } catch {
      return Promise.resolve(false);
    }
  };
  const pause = () => {
    if (web.current) { web.current(); web.current = null; }
    const t = track.current;
    if (!t) return;
    t.own++;
    t.audio.pause();
    // El evento «pause» llega de forma asíncrona: se baja la marca después.
    setTimeout(() => { t.own = Math.max(0, t.own - 1); }, 50);
  };
  /** Corrige la deriva entre la pista y el reloj (al volver de segundo plano, por ejemplo). */
  const sync = (atSec: number) => {
    const t = track.current;
    if (t?.ok && !t.audio.paused && Math.abs(t.audio.currentTime - atSec) > 2) { try { t.audio.currentTime = atSec; } catch { /* nada */ } }
  };
  return { play, pause, stop, sync, isOk: () => web.current !== null || Boolean(track.current?.ok) };
}

export function Cardio({ date, mode }: { date: string; mode: Mode }) {
  const s = useStructure();
  const today = localDate(new Date(), s.timezone);
  const weekday = isoWeekday(date);
  const area = s.areas.find((a) => a.slug === 'entreno');
  const form = s.forms.find((f) => f.area_id === area?.id && f.slug === (mode === 'airbike' ? 'cardio' : 'carrera') && f.status === 'active');

  // Nivel sugerido a partir de las salidas anteriores (solo carrera).
  const [runs, setRuns] = useState<RunEntry[] | null>(mode === 'carrera' ? null : []);
  useEffect(() => {
    if (mode !== 'carrera' || !form) return;
    void loadEntries({ formIds: [form.id], from: addDays(today, -120), to: today })
      .then((rows) => setRuns(rows.map((e) => ({ local_date: e.local_date, data: e.data }))))
      .catch(() => setRuns([]));
  }, [mode, form?.id, today]); // eslint-disable-line react-hooks/exhaustive-deps
  const suggestion = useMemo(() => (runs ? suggestLevel(runs, date) : null), [runs, date]);

  const [saved, setSavedState] = useState<Saved | null>(() => readSaved(key(date, mode)));
  const setSaved = (v: Saved | null) => { setSavedState(v); writeSaved(key(date, mode), v); };
  const [choice, setChoice] = useState<string | null>(null);
  const defaultId = mode === 'airbike' ? airbikeFor(weekday) : `carrera-${suggestion?.level ?? 1}`;
  const protocolId = saved?.protocolId ?? choice ?? defaultId;
  const protocol = PROTOCOLS[protocolId] ?? PROTOCOLS[defaultId];

  const running = saved?.stage === 'running';
  useWakeLock(Boolean(saved));
  useFocusMode(running);
  const now = useTick(running);
  const [result, setResult] = useState<{ queued: boolean; minutes: number | null; skipped: boolean } | null>(null);

  // Avisos: una pista de audio hecha a medida del protocolo (suena con el móvil bloqueado). Si el navegador no la
  // acepta, quedan los pitidos de la página, que solo suenan con la pantalla encendida (por eso se mantiene encendida).
  // Pausar o seguir desde la pantalla de bloqueo del iPhone también pausa o sigue el reloj.
  const cue = useCueTrack(
    () => { if (saved?.stage === 'running' && saved.clock.pausedAt === null) setSaved({ ...saved, clock: pauseClock(saved.clock, Date.now()) }); },
    () => {
      if (saved?.stage !== 'running' || saved.clock.pausedAt === null) return;
      const c = resumeClock(saved.clock, Date.now());
      setSaved({ ...saved, clock: c });
      void cue.play(protocol, elapsedMs(c, Date.now()) / 1000);
    },
    // Pausa del sistema (iOS al bloquear): el reloj sigue; se intenta retomar la pista en el segundo que toca.
    () => { if (saved?.stage === 'running' && saved.clock.pausedAt === null) void cue.play(protocol, elapsedMs(saved.clock, Date.now()) / 1000); },
  );
  // Al volver a la app, la pista se retoma en el segundo del reloj si el sistema la había parado.
  useEffect(() => {
    const back = () => {
      if (document.visibilityState !== 'visible' || saved?.stage !== 'running' || saved.clock.pausedAt !== null) return;
      void cue.play(protocol, elapsedMs(saved.clock, Date.now()) / 1000);
    };
    document.addEventListener('visibilitychange', back);
    return () => document.removeEventListener('visibilitychange', back);
  }); // eslint-disable-line react-hooks/exhaustive-deps
  const lastIndex = useRef<number>(-1);
  const clock = saved?.clock;
  const ms = clock ? elapsedMs(clock, now) : 0;
  const pos = running ? positionAt(protocol, ms) : null;
  useEffect(() => {
    if (!running || !pos) { lastIndex.current = -1; return; }
    if (pos.done) {
      if (!cue.isOk()) beep(END_CUE.beeps, END_CUE.freq);
      cue.stop(4500); // deja sonar los pitidos finales de la pista
      setSaved({ ...saved!, stage: 'closing', endedMs: totalSeconds(protocol) * 1000 });
      return;
    }
    if (saved!.clock.pausedAt === null) cue.sync(ms / 1000);
    if (lastIndex.current !== pos.index) {
      if (lastIndex.current !== -1 && !cue.isOk()) { const c = changeCue(pos.phase.kind); beep(c.beeps, c.freq); }
      lastIndex.current = pos.index;
    }
  }); // eslint-disable-line react-hooks/exhaustive-deps

  function begin(skip = false) {
    unlockAudio();
    const base = { protocolId: protocol.id, endedMs: null, skipped: skip, requestId: crypto.randomUUID() };
    if (skip) setSaved({ ...base, stage: 'closing', clock: startClock(Date.now()), endedMs: 0 });
    else {
      setSaved({ ...base, stage: 'running', clock: startClock(Date.now()) });
      // La pista trae su propio pitido de salida; si el navegador no la acepta, suena el de la página.
      void cue.play(protocol, 0).then((ok) => { if (!ok) beep(2); });
    }
  }
  const pause = () => { if (saved) { cue.pause(); setSaved({ ...saved, clock: pauseClock(saved.clock, Date.now()) }); } };
  const resume = () => {
    unlockAudio();
    if (!saved) return;
    const c = resumeClock(saved.clock, Date.now());
    setSaved({ ...saved, clock: c });
    void cue.play(protocol, elapsedMs(c, Date.now()) / 1000);
  };
  const stopEarly = () => {
    if (!saved || !window.confirm('¿Terminar ahora? Se guardará lo que llevas.')) return;
    cue.stop();
    setSaved({ ...saved, stage: 'closing', endedMs: elapsedMs(saved.clock, Date.now()) });
  };
  const discard = () => {
    if (!window.confirm('¿Descartar esta sesión sin guardar nada?')) return;
    cue.stop();
    setSaved(null);
  };

  if (!form) {
    return <main><header className="page-head"><h1>{mode === 'airbike' ? 'Airbike' : 'Carrera'}</h1></header>
      <p className="error">Falta el cuestionario Entrenamiento › {mode === 'airbike' ? 'Cardio, abdomen y movilidad' : 'Carrera'}.</p></main>;
  }

  if (result) {
    return (
      <main className="session-summary">
        <header className="page-head"><p className="muted">{result.skipped ? 'Salida saltada' : 'Sesión terminada'}</p><h1>{protocol.name}</h1></header>
        {result.queued ? <p className="banner">Sin conexión: la sesión está guardada en el móvil y se enviará sola al volver la cobertura.</p> : null}
        {result.minutes !== null ? (
          <div className="tiles summary-tiles"><div className="tile"><span className="muted small">Duración</span><span className="tile-value">{result.minutes} min</span></div></div>
        ) : null}
        {mode === 'airbike' ? <p className="muted small">Registrado. En el modo entreno ya no hace falta repetir los minutos del airbike.</p> : null}
        {!result.skipped ? (
          <section className="card">
            <h2>Pulso de la sesión</h2>
            <p className="small">1. Para la actividad en Zepp. 2. Abre Zepp un momento para que sincronice la pulsera con Salud. 3. En Hoy, pulsa «Enviar» en «Pulso de las sesiones» (tarjeta «Sincronizar con Salud»).</p>
          </section>
        ) : null}
        <div className="stack">
          <Link to="/" className="btn primary wide">Volver a Hoy</Link>
          <Link to="/a/entreno" className="btn ghost wide">Ver el historial</Link>
        </div>
      </main>
    );
  }

  // ---------------------------------------------------------------- Antes de empezar
  if (!saved) {
    const locked = mode === 'carrera' && date < RUN_START;
    return (
      <main>
        <header className="page-head">
          <h1>{mode === 'airbike' ? 'Airbike' : 'Carrera'}</h1>
          <p className="muted cap">{shortDate(date, { weekday: 'long', day: 'numeric', month: 'long' })}</p>
        </header>
        {locked ? <p className="banner">La carrera empieza el domingo {shortDate(RUN_START, { day: 'numeric', month: 'long' })}; antes no se ofrece. Puedes ver cómo es el nivel 1.</p> : null}
        {mode === 'airbike' ? (
          <section className="card">
            <h2>Protocolo</h2>
            <div className="chips" role="radiogroup" aria-label="Protocolo de airbike">
              {(['airbike-a', 'airbike-b'] as const).map((id) => (
                <button key={id} type="button" role="radio" aria-checked={id === protocol.id} className={id === protocol.id ? 'chip on' : 'chip'}
                  onClick={() => setChoice(id)}>{id === 'airbike-a' ? 'A · intervalos' : 'B · suave'}</button>
              ))}
            </div>
            <p className="muted small">Miércoles A, sábado B; B también si la pierna del viernes o el domingo de carrera lo piden. Esfuerzo por RPE: sin zonas de pulso.</p>
          </section>
        ) : (
          <section className="card">
            <h2>Nivel</h2>
            {suggestion ? <p className={suggestion.red ? 'banner error' : 'small'}>{suggestion.reason}</p> : <p className="muted small">Calculando el nivel…</p>}
            <div className="chips" role="radiogroup" aria-label="Nivel de carrera">
              {RUN_LEVELS.map((l) => (
                <button key={l} type="button" role="radio" aria-checked={`carrera-${l}` === protocol.id}
                  className={`carrera-${l}` === protocol.id ? 'chip on' : 'chip'} onClick={() => setChoice(`carrera-${l}`)}>{l}</button>
              ))}
              <button type="button" role="radio" aria-checked={protocol.id === 'carrera-alt-a'} className={protocol.id === 'carrera-alt-a' ? 'chip on' : 'chip'}
                onClick={() => setChoice('carrera-alt-a')}>Alt. A</button>
              <button type="button" role="radio" aria-checked={protocol.id === 'carrera-alt-b'} className={protocol.id === 'carrera-alt-b' ? 'chip on' : 'chip'}
                onClick={() => setChoice('carrera-alt-b')}>Alt. B</button>
            </div>
            <p className="muted small">Las alternativas A y B se insertan solo si un salto no pasa con esfuerzo ≤4 y sin dolor. El nivel lo decides tú.</p>
          </section>
        )}
        <section className="card">
          <div className="proto-head">
            <h2 className="grow">{protocol.name}</h2>
            <span className="proto-time"><Icon name="timer" size={14} />{Math.round(totalSeconds(protocol) / 60)} min en total</span>
          </div>
          {mode === 'carrera' ? <p className="muted small">{trotMinutes(protocol)} min de trote. Ritmo conversacional (si no puedes hablar, más lento o andar), esfuerzo ≤4.</p> : null}
          <ol className="plan-list numbered">
            {summarize(protocol.phases).map((x, i) => <li key={i}><span className="grow">{x.text}</span><span className="muted small">{x.rpe ? `RPE ${x.rpe}` : ''}</span></li>)}
          </ol>
          <p className="banner small"><strong>Antes de empezar, inicia la actividad en Zepp</strong> ({mode === 'airbike' ? 'ciclismo en sala' : 'carrera'}) y luego pulsa Empezar.</p>
          <div className="stack sticky-cta">
            <button className="btn primary wide big" onClick={() => begin()}>Empezar</button>
            {mode === 'carrera' ? <button className="btn ghost wide" onClick={() => begin(true)}>Hoy no la hago</button> : null}
          </div>
          <details className="more">
            <summary>Cómo funcionan la pantalla y los avisos</summary>
            <p className="muted small">Sin la actividad en Zepp, la pulsera mide el pulso 1 vez por minuto; con ella, casi 1 por segundo. La hora de la sesión la toma esta app.</p>
            <p className="muted small">Durante la sesión la pantalla se queda encendida y cambia de color según la fase (rojo esfuerzo, verde suave, azul calentar o enfriar). Los avisos son pitidos mezclados con tu música: cuenta atrás de 3 pitidos cortos antes de cada cambio; luego 3 agudos si toca un tramo duro o trote, 2 graves si toca suave o andar, y 4 graves al terminar. Con el iPhone en silencio no suenan (sube el interruptor lateral) y con el móvil bloqueado tampoco; el reloj sigue. Abajo puedes probar otros modos de sonido.</p>
          </details>
        </section>
        <AudioTest />
      </main>
    );
  }

  // ---------------------------------------------------------------- En marcha
  if (running && pos) {
    const paused = saved.clock.pausedAt !== null;
    const tone = paused ? 'paused' : phaseTone(pos.phase.kind);
    const total = totalSeconds(protocol);
    const phasePct = Math.min(100, Math.max(0, (1 - pos.left / pos.phase.seconds) * 100));
    const totalPct = Math.min(100, Math.max(0, (1 - pos.totalLeft / total) * 100));
    const soon = !paused && pos.left <= 3 && pos.phase.seconds >= 8;
    return (
      <main className={`cardio-run tone-${tone}`} aria-live="off">
        <p className="cardio-name">{protocol.name}</p>
        <section className="cardio-stage" aria-label="Fase actual">
          <span className="cardio-ico" aria-hidden="true"><Icon name={paused ? 'pause' : PHASE_ICON[pos.phase.kind]} size={30} strokeWidth={2} /></span>
          <p className="cardio-kind">{paused ? 'En pausa' : pos.phase.label}</p>
          {pos.repeat && !paused ? <p className="cardio-rep">{pos.repeat.n} de {pos.repeat.of}</p> : null}
          <p className={`cardio-clock${soon ? ' soon' : ''}`} role="timer" aria-label={`Quedan ${mmss(pos.left)} de esta fase`}>{mmss(pos.left)}</p>
          <div className="cardio-bar" aria-hidden="true"><span style={{ width: `${phasePct}%` }} /></div>
          {pos.phase.rpe && !paused ? <p className="cardio-rpe"><span>Esfuerzo {pos.phase.rpe}</span></p> : null}
        </section>
        <section className="cardio-next" aria-label="Siguiente fase">
          {pos.next
            ? <p className="cardio-next-line"><span className={`dot tone-${phaseTone(pos.next.kind)}`} aria-hidden="true" />Siguiente: <strong>{pos.next.label}</strong> <span className="nowrap">{mmss(pos.next.seconds)}{pos.next.rpe ? ` · esfuerzo ${pos.next.rpe}` : ''}</span></p>
            : <p><strong>Última fase</strong></p>}
          <div className="cardio-bar thin" aria-hidden="true"><span style={{ width: `${totalPct}%` }} /></div>
          <p className="cardio-total">Quedan {mmss(pos.totalLeft)} de {mmss(total)}</p>
        </section>
        <div className="cardio-actions">
          {paused ? <button className="btn primary wide big" onClick={resume}>Seguir</button> : <button className="btn wide big" onClick={pause}>Pausa</button>}
          <div className="cardio-minor">
            <button className="btn ghost" onClick={stopEarly}>Terminar ya</button>
            <button className="link danger" onClick={discard}>Descartar</button>
          </div>
          <p className="cardio-sound">{cue.isOk() ? 'Avisos activos (deja la pantalla encendida)' : 'Sin sonido: avisos solo en pantalla'}</p>
        </div>
      </main>
    );
  }

  // ---------------------------------------------------------------- Cierre
  return (
    <Closing key={saved.requestId} mode={mode} date={date} saved={saved} protocolId={protocol.id}
      formId={form.id} activeKeys={new Set(s.fields.filter((f) => f.form_id === form.id && f.status === 'active').map((f) => f.key))}
      today={today}
      onDone={(r) => { setSaved(null); if (mode === 'airbike' && !r.skipped) { try { localStorage.setItem(cardioSavedKey(date), '1'); } catch { /* nada */ } } setResult(r); }}
      onDiscard={discard} />
  );
}

/** Prueba de 1 minuto de los avisos de audio: no guarda nada. Sirve para ver qué hace el iPhone al bloquear la pantalla. */
const TEST_PROTOCOL: Protocol = {
  id: 'prueba', name: 'Prueba de avisos', modality: 'airbike', level: null,
  phases: [
    { kind: 'trotar', label: 'Duro', seconds: 20 },
    { kind: 'andar', label: 'Suave', seconds: 20 },
    { kind: 'trotar', label: 'Duro', seconds: 20 },
  ],
};

function AudioTest() {
  const run = useRef<{ audio: HTMLAudioElement | null; cancel: (() => void) | null; url: string; t0: number; off: () => void } | null>(null);
  const [log, setLog] = useState<string[]>([]);
  const [, setTick] = useState(0);
  const [started, setStarted] = useState(false);
  const [mode, setMode] = useState<CueMode>(readCueMode);
  const wall = () => (run.current ? (Date.now() - run.current.t0) / 1000 : 0);
  const add = (m: string) => setLog((l) => [...l.slice(-29), `${wall().toFixed(1)} s · ${m}`]);

  const stop = () => {
    const r = run.current;
    if (!r) return;
    run.current = null;
    r.off();
    r.cancel?.();
    if (r.audio) { try { r.audio.pause(); r.audio.removeAttribute('src'); r.audio.load(); } catch { /* ya parado */ } }
    if (r.url) URL.revokeObjectURL(r.url);
  };
  useEffect(() => () => stop(), []); // eslint-disable-line react-hooks/exhaustive-deps

  function choose(m: CueMode) { setMode(m); writeCueMode(m); if (run.current) { stop(); setStarted(false); } }

  function start() {
    stop();
    unlockAudio();
    const timer = setInterval(() => setTick((n) => n + 1), 1000);
    const onVis = () => { add(document.visibilityState === 'hidden' ? 'pantalla oculta o bloqueada' : 'pantalla visible otra vez'); setTick((n) => n + 1); };
    document.addEventListener('visibilitychange', onVis);
    if (mode === 'mezcla') {
      const session = mixWithMusic('auto');
      const cancel = scheduleCues(cuesFor(TEST_PROTOCOL), 0);
      run.current = { audio: null, cancel, url: '', t0: Date.now(), off: () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVis); } };
      setLog([`sesión de audio: ${session} · pitidos de Web Audio ${cancel ? 'programados' : 'NO disponibles'}`]);
      setStarted(true);
      return;
    }
    const url = URL.createObjectURL(new Blob([buildCueWav(TEST_PROTOCOL) as BlobPart], { type: 'audio/wav' }));
    const session = mixWithMusic(mode);
    const audio = new Audio(url);
    audio.preload = 'auto';
    const evs = ['play', 'pause', 'ended', 'error', 'stalled', 'waiting'] as const;
    const handlers = evs.map((e) => [e, () => add(`audio: ${e}`)] as const);
    handlers.forEach(([e, h]) => audio.addEventListener(e, h));
    run.current = {
      audio, cancel: null, url, t0: Date.now(),
      off: () => { clearInterval(timer); document.removeEventListener('visibilitychange', onVis); handlers.forEach(([e, h]) => audio.removeEventListener(e, h)); },
    };
    setLog([`sesión de audio: ${session}`]);
    setStarted(true);
    audio.play().then(() => add('el navegador aceptó reproducir'), (e) => add(`el navegador RECHAZÓ reproducir: ${String(e).slice(0, 60)}`));
  }

  const r = run.current;
  const w = wall();
  const a = r?.audio?.currentTime ?? 0;
  let verdict = '';
  if (r?.audio && w > 12) {
    if (r.audio.ended) verdict = Math.abs(w - a) < 3 || a > 60 ? 'La pista terminó: el audio siguió corriendo todo el minuto.' : 'La pista terminó antes de tiempo.';
    else if (r.audio.paused) verdict = `El audio está en pausa en el segundo ${a.toFixed(0)} de ${w.toFixed(0)}: iOS lo pausó (probablemente al bloquear).`;
    else if (Math.abs(w - a) < 3) verdict = 'El audio sigue corriendo al ritmo del reloj: si no lo oíste, mira el volumen y el interruptor de silencio.';
    else verdict = `El audio va atrasado: ${a.toFixed(0)} s de ${w.toFixed(0)} s reales (se detuvo un rato).`;
  } else if (r && !r.audio && w > 12) {
    verdict = 'Pitidos programados con el reloj de audio. Si no los oíste: sube el volumen y el interruptor lateral de silencio (con el iPhone en silencio, Web Audio no suena).';
  }
  return (
    <details className="card audio-test">
      <summary>Prueba de avisos (1 min)</summary>
      <p className="muted small">No guarda nada. Pon tu música, elige el modo y pulsa; la pantalla debe quedarse encendida. Suenan 2 pitidos al empezar, cuenta atrás y cambios cada 20 s. El modo elegido es el que usará el temporizador.</p>
      <div className="chips" role="radiogroup" aria-label="Modo de avisos">
        {CUE_MODES.map((m) => (
          <button key={m.id} type="button" role="radio" aria-checked={m.id === mode} className={m.id === mode ? 'chip on' : 'chip'} onClick={() => choose(m.id)}>{m.label}</button>
        ))}
      </div>
      <button className="btn wide" onClick={start}>{started ? 'Repetir la prueba' : 'Probar los avisos'}</button>
      {started ? (
        <>
          {r?.audio ? <p className="small" role="status">Pista: {a.toFixed(1)} s · reloj real: {w.toFixed(1)} s · {r.audio.paused ? 'en pausa' : 'sonando'}</p> : <p className="small" role="status">Reloj real: {w.toFixed(1)} s</p>}
          {verdict ? <p className="banner">{verdict}</p> : null}
          <ul className="muted small">{log.map((l, i) => <li key={i}>{l}</li>)}</ul>
          <button className="link" onClick={() => { stop(); setStarted(false); }}>Parar la prueba</button>
        </>
      ) : null}
    </details>
  );
}

/** Resume el protocolo en líneas legibles («8 × 40 s fuerte + 20 s suave»). */
/** Atajo de toque para una escala numérica: pone el valor en el campo de arriba (que se sigue pudiendo escribir). */
function Scale({ from, to, value, onPick, warnFrom }: { from: number; to: number; value: string; onPick: (v: string) => void; warnFrom?: number }) {
  const cur = value.trim() === '' ? null : Number(value.replace(',', '.'));
  return (
    <div className="scale" role="group" aria-label="Elegir con un toque">
      {Array.from({ length: to - from + 1 }, (_, i) => from + i).map((n) => (
        <button key={n} type="button" aria-pressed={cur === n}
          className={`scale-btn${cur === n ? ' on' : ''}${warnFrom !== undefined && n >= warnFrom ? ' warn' : ''}`}
          onClick={() => onPick(cur === n ? '' : String(n))}>{n}</button>
      ))}
    </div>
  );
}

function summarize(phases: Phase[]) {
  const out: { text: string; rpe?: string }[] = [];
  const t = (sec: number) => (sec % 60 === 0 ? `${sec / 60} min` : `${sec} s`);
  for (let i = 0; i < phases.length; i++) {
    const a = phases[i];
    const b = phases[i + 1];
    // Pares repetidos (fuerte+suave, trotar+andar).
    if (b && (a.kind === 'fuerte' || a.kind === 'maximo' || a.kind === 'trotar') && (b.kind === 'suave' || b.kind === 'andar')) {
      let n = 1;
      while (phases[i + 2 * n] && phases[i + 2 * n].kind === a.kind && phases[i + 2 * n].seconds === a.seconds && phases[i + 2 * n + 1]?.kind === b.kind && phases[i + 2 * n + 1].seconds === b.seconds) n++;
      if (n >= 2) {
        out.push({ text: `${n} × ${t(a.seconds)} ${a.label.toLowerCase()} + ${t(b.seconds)} ${b.label.toLowerCase()}`, rpe: a.rpe });
        i += 2 * n - 1;
        continue;
      }
    }
    out.push({ text: `${t(a.seconds)} ${a.label.toLowerCase()}`, rpe: a.rpe });
  }
  return out;
}

function Closing({ mode, date, saved, protocolId, formId, activeKeys, today, onDone, onDiscard }: {
  mode: Mode; date: string; saved: Saved; protocolId: string; formId: string; activeKeys: Set<string>; today: string;
  onDone: (r: { queued: boolean; minutes: number | null; skipped: boolean }) => void; onDiscard: () => void;
}) {
  const protocol = PROTOCOLS[protocolId];
  const minutes = saved.endedMs ? Math.max(1, Math.round(saved.endedMs / 60_000)) : 0;
  const complete = saved.endedMs !== null && saved.endedMs >= totalSeconds(protocol) * 1000;
  const [skipped, setSkipped] = useState(saved.skipped);
  const [mins, setMins] = useState(String(minutes));
  const [rpe, setRpe] = useState('');
  const [pain, setPain] = useState('0');
  const [zones, setZones] = useState<string[]>([]);
  const [hr, setHr] = useState('');
  const [km, setKm] = useState('');
  const [notes, setNotes] = useState('');
  const [errors, setErrors] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);

  async function save() {
    const errs: string[] = [];
    const [r, p, h, d, m] = [num(rpe), num(pain), num(hr), num(km), num(mins)];
    if (!skipped && r === null) errs.push('Pon el esfuerzo (RPE).');
    if ([r, p, h, d, m].some((x) => Number.isNaN(x))) errs.push('Algún número no es válido.');
    if (mode === 'airbike' && !skipped && (m === null || m <= 0)) errs.push('Pon los minutos.');
    if (mode === 'carrera' && !skipped && p !== null && p >= 3 && !zones.length) errs.push('Con molestia de 3 o más, marca dónde.');
    if (errs.length) { setErrors(errs); return; }
    setBusy(true);
    const values: Record<string, unknown> = mode === 'airbike'
      ? { tipo: 'airbike', duracion: m, esfuerzo: r, notas: [protocol.id === 'airbike-a' ? 'Protocolo A' : 'Protocolo B', complete ? null : 'terminada antes', h ? `FC media ${h}` : null, notes.trim() || null].filter(Boolean).join(' · ') }
      : {
        estado: skipped ? 'saltada' : 'hecha', nivel: protocol.level ?? undefined, trote_min: skipped ? undefined : complete ? trotMinutes(protocol) : undefined,
        esfuerzo: skipped ? undefined : r, molestia: skipped ? undefined : p, molestia_zona: !skipped && zones.length ? zones : undefined,
        distancia: skipped ? undefined : d, fc_media: skipped ? undefined : h,
        notas: [protocol.level === null ? (protocol.id === 'carrera-alt-a' ? 'Alternativa A' : 'Alternativa B') : null, !skipped && !complete ? 'terminada antes' : null, notes.trim() || null].filter(Boolean).join(' · ') || undefined,
      };
    const picked = Object.fromEntries(Object.entries(values).filter(([k, v]) => activeKeys.has(k) && v !== null && v !== undefined && v !== '' && !(Array.isArray(v) && !v.length)));
    // Una carrera saltada o a medias sin nivel conocido no inventa datos: solo lo que hay.
    try {
      const occurredAt = date === today ? new Date().toISOString() : new Date(`${date}T08:00:00`).toISOString();
      const res = await send('add_entry', {
        p_form_id: formId, p_values: picked, p_request_id: saved.requestId, p_occurred_at: occurredAt, p_local_date: date,
        p_note: protocol.name, p_quality: 'manual', p_supersedes_id: null,
      }, `${mode === 'airbike' ? '🚴' : '🏃'} ${protocol.name} ${date}`);
      // Hora real de la sesión, para traer después su pulso de Salud. Un fallo aquí nunca impide el registro.
      if (!skipped && saved.endedMs && saved.endedMs >= 60_000) {
        const startedAt = saved.clock.startedAt;
        const pausedMs = saved.clock.pausedMs;
        try {
          await send('session_window_save', {
            p_request_id: saved.requestId, p_kind: mode, p_protocol: protocol.id,
            p_started_at: new Date(startedAt).toISOString(), p_ended_at: new Date(startedAt + saved.endedMs + pausedMs).toISOString(),
            p_paused_sec: Math.round(pausedMs / 1000),
            p_phases: protocol.phases.map((x) => ({ kind: x.kind, label: x.label, seconds: x.seconds })),
          }, `⏱ ${protocol.name} ${date}`);
        } catch { /* la sesión ya está registrada; el pulso de Salud no se podrá unir a ella */ }
      }
      onDone({ queued: res === 'queued', minutes: skipped ? null : (m ?? minutes), skipped });
    } catch (e) {
      setErrors([explainError(e)]);
    } finally {
      setBusy(false);
    }
  }

  return (
    <main>
      <header className="page-head"><h1>{skipped ? 'Hoy no la hago' : complete ? '¡Terminado!' : 'Terminado antes'}</h1><p className="muted">{protocol.name}{!skipped ? ` · ${minutes} min` : ''}</p></header>
      <section className="card closing-form">
        {mode === 'carrera' && !saved.skipped ? (
          <label className="check toggle-row"><input type="checkbox" checked={skipped} onChange={(e) => setSkipped(e.target.checked)} /> <span>No la hice (saltada)</span></label>
        ) : null}
        {!skipped ? (
          <>
            {mode === 'airbike' ? <label className="field-line">Minutos<input inputMode="decimal" value={mins} onChange={(e) => setMins(e.target.value)} /></label> : null}
            <div className="field-line">
              <label>{mode === 'carrera' ? 'Esfuerzo (0-10; objetivo ≤4)' : 'Esfuerzo medio (RPE 1-10)'}<input inputMode="decimal" value={rpe} onChange={(e) => setRpe(e.target.value)} /></label>
              <Scale from={mode === 'carrera' ? 0 : 1} to={10} value={rpe} onPick={setRpe} />
            </div>
            {mode === 'carrera' ? (
              <>
                <div className="field-line">
                  <label>Molestia (0 = ninguna; 3-4 ámbar; 5 o más rojo)<input inputMode="numeric" value={pain} onChange={(e) => setPain(e.target.value)} /></label>
                  <Scale from={0} to={10} value={pain} onPick={setPain} warnFrom={3} />
                </div>
                {num(pain) ? (
                  <div className="chips" role="group" aria-label="Zona de la molestia">
                    {ZONES.map(([k, label]) => (
                      <button key={k} type="button" aria-pressed={zones.includes(k)} className={zones.includes(k) ? 'chip on' : 'chip'}
                        onClick={() => setZones(zones.includes(k) ? zones.filter((z) => z !== k) : [...zones, k])}>{label}</button>
                    ))}
                  </div>
                ) : null}
                <label className="field-line">Distancia (km, si el reloj la da)<input inputMode="decimal" value={km} onChange={(e) => setKm(e.target.value)} /></label>
              </>
            ) : null}
            <label className="field-line">FC media (lpm, de Zepp; opcional)<input inputMode="numeric" value={hr} onChange={(e) => setHr(e.target.value)} /></label>
          </>
        ) : null}
        <label className="field-line">{skipped ? 'Por qué la saltaste (opcional)' : 'Notas'}<textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
      </section>
      {errors.length ? <ul className="error">{errors.map((e) => <li key={e}>{e}</li>)}</ul> : null}
      <div className="stack">
        <button className="btn primary wide" disabled={busy} onClick={() => void save()}>Guardar</button>
        <button className="link danger" onClick={onDiscard}>Descartar sin guardar</button>
      </div>
    </main>
  );
}
