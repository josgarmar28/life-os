// «Sincronizar con Salud»: desde Hoy se ve qué ha llegado ya del puente (noche, pulso en reposo, sesiones de cardio) y qué
// Atajo pulsar para lo que falta. Los Atajos se lanzan con el móvil desbloqueado (Salud solo se deja leer así) y la tarjeta
// se marca sola cuando llegan los datos. Sin automatización de iOS: la pulsación es del dueño.
import { useEffect, useState } from 'react';
import { Icon } from './Icon';
import { addDays, localDate } from '@shared/stats.ts';
import { INGEST_FROM } from '@shared/ingest-health.ts';
import { useAsync, useStructure } from '../data';
import { rpc } from '../supabase';

interface SyncStatus {
  sleep_last_end: string | null;
  resting_last: string | null;
  hrv_last: string | null;
  steps_last: { at: string; value: number } | null;
  last_used_at: string | null;
  pending_sessions: { id: string; kind: string; protocol: string; started_at: string }[];
}

const NAMES_KEY = 'lifeos.sync.names';
const DEFAULT_NAMES = { sueno: 'Life OS - Sueño', pasos: 'Life OS - Pasos', reposo: 'Life OS - Pulso', sesiones: 'Life OS - Pulso Sesiones' };
type Names = typeof DEFAULT_NAMES;

function readNames(): Names {
  try { return { ...DEFAULT_NAMES, ...(JSON.parse(localStorage.getItem(NAMES_KEY) ?? '{}') as Partial<Names>) }; } catch { return DEFAULT_NAMES; }
}

/** Enlace que abre Atajos y ejecuta el Atajo por su nombre. */
const shortcutUrl = (name: string) => `shortcuts://run-shortcut?name=${encodeURIComponent(name)}`;

/** «hoy», «ayer», «hace 3 días» o «nunca» (según el día local). */
function ago(iso: string | null, today: string, tz: string): string {
  if (!iso) return 'nunca';
  const d = localDate(new Date(iso), tz);
  if (d === today) return 'hoy';
  if (d === addDays(today, -1)) return 'ayer';
  const days = Math.round((Date.parse(`${today}T12:00:00Z`) - Date.parse(`${d}T12:00:00Z`)) / 86400000);
  return `hace ${days} días`;
}

export function SyncCard() {
  const s = useStructure();
  const today = localDate(new Date(), s.timezone);
  const status = useAsync(() => rpc<SyncStatus>('health_sync_status', { p_from: INGEST_FROM }), [today]);
  const [names, setNames] = useState<Names>(readNames);
  const [watchUntil, setWatchUntil] = useState(0);
  const reload = status.reload;

  // Tras pulsar un Atajo se vuelve a mirar cada pocos segundos (2 min) y al volver a la app.
  useEffect(() => {
    const back = () => { if (document.visibilityState === 'visible') void reload(); };
    document.addEventListener('visibilitychange', back);
    const t = setInterval(() => { if (Date.now() < watchUntil && document.visibilityState === 'visible') void reload(); }, 4000);
    return () => { document.removeEventListener('visibilitychange', back); clearInterval(t); };
  }, [reload, watchUntil]);

  const d = status.data;
  if (!d) return null; // sin datos (cargando o sin conexión): no estorba en Hoy
  const sleepOk = d.sleep_last_end !== null && localDate(new Date(d.sleep_last_end), s.timezone) === today;
  const stepsToday = d.steps_last !== null && localDate(new Date(d.steps_last.at), s.timezone) === today ? d.steps_last.value : null;
  const restOk = d.resting_last !== null && localDate(new Date(d.resting_last), s.timezone) >= addDays(today, -1);
  const pending = d.pending_sessions.length;
  const beforeStart = Date.now() < Date.parse(INGEST_FROM);
  const allOk = sleepOk && stepsToday !== null && restOk && pending === 0;

  const rows: { key: keyof Names; label: string; ok: boolean; text: string }[] = [
    { key: 'sueno', label: 'Sueño de anoche', ok: sleepOk, text: sleepOk ? 'recibido' : `última noche: ${ago(d.sleep_last_end, today, s.timezone)}` },
    { key: 'pasos', label: 'Pasos de hoy', ok: stepsToday !== null, text: stepsToday !== null ? `hoy: ${stepsToday.toLocaleString('es-ES')} pasos (pulsa de nuevo por la noche para la cifra final)` : `último día: ${d.steps_last ? ago(d.steps_last.at, today, s.timezone) : 'nunca'}` },
    { key: 'reposo', label: 'Pulso en reposo y HRV', ok: restOk, text: `pulso: ${ago(d.resting_last, today, s.timezone)} · HRV: ${ago(d.hrv_last, today, s.timezone)}` },
    { key: 'sesiones', label: 'Pulso de las sesiones', ok: pending === 0, text: pending === 0 ? 'al día' : `${pending} ${pending === 1 ? 'sesión sin pulso' : 'sesiones sin pulso'}` },
  ];
  const saveName = (k: keyof Names, v: string) => {
    const next = { ...names, [k]: v };
    setNames(next);
    try { localStorage.setItem(NAMES_KEY, JSON.stringify(next)); } catch { /* sin almacenamiento */ }
  };

  if (allOk && !beforeStart) return <section className="card"><p className="ok-line">Salud al día: todo lo de la pulsera ha llegado.</p></section>;
  const missing = rows.filter((r) => !r.ok).length;
  // Plegada por defecto: avisa de cuántas cosas faltan sin ocupar media pantalla; se abre con un toque.
  return (
    <details className="card sync-card" aria-labelledby="sync-h">
      <summary className="sync-sum">
        <span className="grow"><h2 id="sync-h">Sincronizar con Salud</h2></span>
        {beforeStart ? <span className="tag">desde el 1-ene</span> : missing ? <span className="tag new">{missing} {missing === 1 ? 'pendiente' : 'pendientes'}</span> : <span className="tag">al día</span>}
        <span className="chev"><Icon name="chevron-right" /></span>
      </summary>
      {beforeStart ? <p className="banner small">Hasta el 1 de enero el servidor descarta todo lo que llega: puedes probar los botones, pero no se guardará nada.</p> : null}
      <p className="muted small">Abre Zepp un momento para que sincronice con Salud y, con el móvil desbloqueado, pulsa lo que falte; se abre Atajos y, al volver aquí, se marca solo cuando llegan los datos.</p>
      <ul className="todo">
        {rows.map((r) => (
          <li key={r.key} className="todo-item">
            <span className="grow">
              <span className="block">{r.ok ? '✓ ' : ''}{r.label}</span>
              <span className="muted small">{r.text}</span>
            </span>
            <a className={r.ok ? 'btn small ghost' : 'btn small'} href={shortcutUrl(names[r.key])} onClick={() => setWatchUntil(Date.now() + 120000)}>{r.ok ? 'Repetir' : 'Enviar'}</a>
          </li>
        ))}
      </ul>
      <details>
        <summary className="muted small">Nombres de los Atajos</summary>
        <div className="stack">
          {rows.map((r) => (
            <label key={r.key} className="small">{r.label}
              <input value={names[r.key]} onChange={(e) => saveName(r.key, e.target.value)} autoCapitalize="none" autoCorrect="off" />
            </label>
          ))}
        </div>
        <p className="muted small">Tienen que llamarse exactamente como en la app Atajos.</p>
      </details>
    </details>
  );
}
