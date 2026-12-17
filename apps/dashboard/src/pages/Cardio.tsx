// Modo cardio y carrera: temporizador guiado del airbike (A/B) y de la carrera suave (niveles 1-9), con
// aviso sonoro en cada cambio de fase, pausa y cierre en 30 s (esfuerzo, molestia, hecha o saltada).
// Funciona sin cobertura: el estado se guarda en el teléfono y el registro va a la cola si no hay red.
// Los protocolos y la regla de nivel son los aprobados en entrenamiento/10 §5, §6 y §18.
import { useEffect, useMemo, useRef, useState } from 'react';
import { beep, unlockAudio, useFocusMode, useTick, useWakeLock } from '../workout';
import { addDays, localDate } from '@shared/stats.ts';
import { isoWeekday } from '@shared/plans.ts';
import {
  airbikeFor, elapsedMs, pauseClock, positionAt, PROTOCOLS, resumeClock, RUN_LEVELS, RUN_START, startClock, suggestLevel,
  totalSeconds, trotMinutes, type Clock, type Phase, type RunEntry,
} from '@shared/cardio.ts';
import { loadEntries, useStructure } from '../data';
import { Link } from '../router';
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
const mmss = (s: number) => `${Math.floor(s / 60)}:${String(Math.max(0, s % 60)).padStart(2, '0')}`;
const num = (s: string) => { const t = s.trim().replace(',', '.'); if (!t) return null; const n = Number(t); return Number.isFinite(n) ? n : NaN; };

function readSaved(k: string): Saved | null {
  try { const raw = localStorage.getItem(k); return raw ? (JSON.parse(raw) as Saved) : null; } catch { return null; }
}
function writeSaved(k: string, v: Saved | null) {
  try { if (v) localStorage.setItem(k, JSON.stringify(v)); else localStorage.removeItem(k); } catch { /* sin almacenamiento */ }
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

  // Aviso en cada cambio de fase y al terminar. Con la pantalla bloqueada no suena: por eso se mantiene encendida.
  const lastIndex = useRef<number>(-1);
  const clock = saved?.clock;
  const ms = clock ? elapsedMs(clock, now) : 0;
  const pos = running ? positionAt(protocol, ms) : null;
  useEffect(() => {
    if (!running || !pos) { lastIndex.current = -1; return; }
    if (pos.done) {
      beep(3, 660);
      setSaved({ ...saved!, stage: 'closing', endedMs: totalSeconds(protocol) * 1000 });
      return;
    }
    if (lastIndex.current !== pos.index) {
      if (lastIndex.current !== -1) beep(pos.phase.kind === 'fuerte' || pos.phase.kind === 'maximo' || pos.phase.kind === 'trotar' ? 2 : 1);
      lastIndex.current = pos.index;
    }
  }); // eslint-disable-line react-hooks/exhaustive-deps

  function begin(skip = false) {
    unlockAudio();
    const base = { protocolId: protocol.id, endedMs: null, skipped: skip, requestId: crypto.randomUUID() };
    if (skip) setSaved({ ...base, stage: 'closing', clock: startClock(Date.now()), endedMs: 0 });
    else { beep(1); setSaved({ ...base, stage: 'running', clock: startClock(Date.now()) }); }
  }
  const pause = () => saved && setSaved({ ...saved, clock: pauseClock(saved.clock, Date.now()) });
  const resume = () => { unlockAudio(); if (saved) setSaved({ ...saved, clock: resumeClock(saved.clock, Date.now()) }); };
  const stopEarly = () => {
    if (!saved || !window.confirm('¿Terminar ahora? Se guardará lo que llevas.')) return;
    setSaved({ ...saved, stage: 'closing', endedMs: elapsedMs(saved.clock, Date.now()) });
  };
  const discard = () => {
    if (!window.confirm('¿Descartar esta sesión sin guardar nada?')) return;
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
          <h2>{protocol.name}</h2>
          <p className="muted small">{Math.round(totalSeconds(protocol) / 60)} min en total{mode === 'carrera' ? ` · ${trotMinutes(protocol)} min de trote. Ritmo conversacional: si no puedes hablar, más lento o andar. Esfuerzo ≤4.` : ''}</p>
          <ol className="plan-list">
            {summarize(protocol.phases).map((x, i) => <li key={i}><span className="grow">{x.text}</span><span className="muted small">{x.rpe ? `RPE ${x.rpe}` : ''}</span></li>)}
          </ol>
          <button className="btn primary wide" onClick={() => begin()}>Empezar</button>
          {mode === 'carrera' ? <button className="btn ghost wide" onClick={() => begin(true)}>Hoy no la hago</button> : null}
          <p className="muted small">Con auriculares oirás los avisos. En el iPhone no puede vibrar y con el móvil en silencio no suena: la pantalla se queda encendida y muestra la fase.</p>
        </section>
      </main>
    );
  }

  // ---------------------------------------------------------------- En marcha
  if (running && pos) {
    const paused = saved.clock.pausedAt !== null;
    const hard = pos.phase.kind === 'fuerte' || pos.phase.kind === 'maximo' || pos.phase.kind === 'trotar';
    return (
      <main className="cardio-run" aria-live="off">
        <header className="page-head"><p className="muted">{protocol.name}</p></header>
        <section className={`card cardio-phase${hard ? ' hard' : ''}`}>
          <p className="cardio-kind">{paused ? 'En pausa' : pos.phase.label}{pos.repeat ? ` ${pos.repeat.n}/${pos.repeat.of}` : ''}</p>
          <p className="cardio-clock" role="timer">{mmss(pos.left)}</p>
          <p className="muted">{pos.phase.rpe ? `Esfuerzo ${pos.phase.rpe}` : ' '}{pos.next ? ` · Siguiente: ${pos.next.label}${pos.next.rpe ? ` (${pos.next.rpe})` : ''} ${mmss(pos.next.seconds)}` : ' · Última fase'}</p>
        </section>
        <p className="muted small center">Quedan {mmss(pos.totalLeft)} de {mmss(totalSeconds(protocol))}</p>
        <div className="stack">
          {paused ? <button className="btn primary wide" onClick={resume}>Seguir</button> : <button className="btn wide" onClick={pause}>Pausa</button>}
          <button className="btn ghost wide" onClick={stopEarly}>Terminar ya</button>
          <button className="link danger" onClick={discard}>Descartar sin guardar</button>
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

/** Resume el protocolo en líneas legibles («8 × 40 s fuerte + 20 s suave»). */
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
      <section className="card">
        {mode === 'carrera' && !saved.skipped ? (
          <label className="check"><input type="checkbox" checked={skipped} onChange={(e) => setSkipped(e.target.checked)} /> No la hice (saltada)</label>
        ) : null}
        {!skipped ? (
          <>
            {mode === 'airbike' ? <label>Minutos<input inputMode="decimal" value={mins} onChange={(e) => setMins(e.target.value)} /></label> : null}
            <label>{mode === 'carrera' ? 'Esfuerzo (0-10; objetivo ≤4)' : 'Esfuerzo medio (RPE 1-10)'}<input inputMode="decimal" value={rpe} onChange={(e) => setRpe(e.target.value)} /></label>
            {mode === 'carrera' ? (
              <>
                <label>Molestia (0 = ninguna; 3-4 ámbar; 5 o más rojo)<input inputMode="numeric" value={pain} onChange={(e) => setPain(e.target.value)} /></label>
                {num(pain) ? (
                  <div className="chips" role="group" aria-label="Zona de la molestia">
                    {ZONES.map(([k, label]) => (
                      <button key={k} type="button" aria-pressed={zones.includes(k)} className={zones.includes(k) ? 'chip on' : 'chip'}
                        onClick={() => setZones(zones.includes(k) ? zones.filter((z) => z !== k) : [...zones, k])}>{label}</button>
                    ))}
                  </div>
                ) : null}
                <label>Distancia (km, si el reloj la da)<input inputMode="decimal" value={km} onChange={(e) => setKm(e.target.value)} /></label>
              </>
            ) : null}
            <label>FC media (lpm, de Zepp; opcional)<input inputMode="numeric" value={hr} onChange={(e) => setHr(e.target.value)} /></label>
          </>
        ) : null}
        <label>{skipped ? 'Por qué la saltaste (opcional)' : 'Notas'}<textarea rows={2} value={notes} onChange={(e) => setNotes(e.target.value)} /></label>
      </section>
      {errors.length ? <ul className="error">{errors.map((e) => <li key={e}>{e}</li>)}</ul> : null}
      <div className="stack">
        <button className="btn primary wide" disabled={busy} onClick={() => void save()}>Guardar</button>
        <button className="link danger" onClick={onDiscard}>Descartar sin guardar</button>
      </div>
    </main>
  );
}
