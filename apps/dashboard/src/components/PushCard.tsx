// Avisos en el iPhone: activar en este dispositivo, probar y elegir horas.
import { useEffect, useState } from 'react';
import { fromB64url } from '@shared/webpush.ts';
import { explainError, rpc, supabase } from '../supabase';
import { useAsync } from '../data';
import { shortDate } from '../plans';
import { Icon } from './Icon';

interface Reminder {
  key: 'dia' | 'semana' | 'agua';
  enabled: boolean;
  /** Hora del aviso; en el de agua, el inicio de la franja. */
  at: string;
  /** Solo el de agua: fin de la franja y minutos sin registrar agua antes de avisar. */
  until?: string;
  every_min?: number;
  days: number[];
}
interface Settings {
  public_key: string | null;
  /** Sin avisos programados antes de este día (YYYY-MM-DD); ese día se reanudan solos. */
  paused_until: string | null;
  subscriptions: { id: string; endpoint: string; label: string; created_at: string; last_ok_at: string | null }[];
  reminders: Reminder[];
}

const REMINDER_TEXT: Record<Reminder['key'], [string, string]> = {
  dia: ['Empezar el día', 'Si a esa hora falta el peso o el registro de mañana.'],
  semana: ['Revisión semanal', 'Para revisar la semana y preparar la siguiente.'],
  agua: ['Beber agua', 'Si llevas tiempo sin registrar agua, dentro de esta franja y hasta llegar al objetivo del día.'],
};
const EVERY_OPTIONS: [number, string][] = [[60, '1 h'], [90, '1 h 30'], [120, '2 h'], [180, '3 h'], [240, '4 h']];
const DAYS = ['L', 'M', 'X', 'J', 'V', 'S', 'D'];

const supported = () => typeof window !== 'undefined' && 'serviceWorker' in navigator && 'PushManager' in window && 'Notification' in window;
const standalone = () => window.matchMedia?.('(display-mode: standalone)').matches || (navigator as Navigator & { standalone?: boolean }).standalone === true;
const isIos = () => /iPhone|iPad|iPod/.test(navigator.userAgent);
function deviceLabel(): string {
  const ua = navigator.userAgent;
  if (/iPhone/.test(ua)) return 'iPhone';
  if (/iPad/.test(ua)) return 'iPad';
  if (/Android/.test(ua)) return 'Android';
  if (/Macintosh/.test(ua)) return 'Mac';
  return 'ordenador';
}

/** Llama a la función de avisos; si falla, el mensaje dice en qué paso y con qué código, para poder arreglarlo. */
async function callPush<T>(action: 'key' | 'test'): Promise<T> {
  const { data, error } = await supabase.functions.invoke('push', { body: { action } });
  if (!error) return data as T;
  const res = (error as { context?: unknown }).context;
  if (res instanceof Response) {
    const body = await res.clone().json().catch(() => null) as { step?: string; code?: string | null } | null;
    const detail = [`error ${res.status}`, body?.step, body?.code ? `código ${body.code}` : null].filter(Boolean).join(' · ');
    if (res.status === 401) throw new Error(`Tu sesión ha caducado: cierra sesión y vuelve a entrar (${detail}).`);
    if (res.status === 403) throw new Error(`El servicio de avisos no te reconoce como dueño (${detail}).`);
    throw new Error(`El servicio de avisos ha fallado (${detail}).`);
  }
  throw new Error('No se pudo contactar con el servicio de avisos: revisa la conexión.');
}

export function PushCard() {
  const settings = useAsync(() => rpc<Settings>('push_settings', {}), []);
  const [publicKey, setPublicKey] = useState<string | null>(null);
  const [keyError, setKeyError] = useState<string | null>(null);
  const [endpoint, setEndpoint] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const can = supported();

  // La clave se pide antes de tocar el botón: en el iPhone, suscribirse tiene que ir directo del toque.
  useEffect(() => {
    if (!can) return;
    void navigator.serviceWorker.ready.then((r) => r.pushManager.getSubscription()).then((s) => setEndpoint(s?.endpoint ?? null)).catch(() => {});
    void callPush<{ public_key: string }>('key').then((r) => setPublicKey(r.public_key)).catch((e: unknown) => setKeyError(explainError(e)));
  }, [can]);

  const s = settings.data;
  const here = Boolean(endpoint && s?.subscriptions.some((x) => x.endpoint === endpoint));
  const others = (s?.subscriptions ?? []).filter((x) => x.endpoint !== endpoint);

  async function enable() {
    setMsg(null);
    setBusy(true);
    try {
      // Si la clave no llegó al abrir la pantalla, se pide ahora. En el iPhone puede hacer falta un segundo toque.
      let key = publicKey;
      if (!key) {
        key = (await callPush<{ public_key: string }>('key')).public_key;
        setPublicKey(key);
        setKeyError(null);
      }
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: fromB64url(key) as BufferSource })
        .catch((e: unknown) => {
          if (publicKey) throw e;
          throw new Error('Listo para activar: toca otra vez «Activar avisos».');
        });
      const j = sub.toJSON() as { endpoint: string; keys: { p256dh: string; auth: string } };
      await rpc('save_push_subscription', { p_endpoint: j.endpoint, p_p256dh: j.keys.p256dh, p_auth: j.keys.auth, p_label: deviceLabel() });
      setEndpoint(j.endpoint);
      await settings.reload();
      await callPush('test');
      setMsg('Activados. Te ha llegado un aviso de prueba.');
    } catch (e) {
      setMsg(Notification.permission === 'denied'
        ? 'Los avisos están bloqueados para esta app. Actívalos en Ajustes del iPhone › Notificaciones › LIFE OS.'
        : explainError(e));
    } finally {
      setBusy(false);
    }
  }

  async function disable() {
    setBusy(true);
    try {
      const reg = await navigator.serviceWorker.ready;
      const sub = await reg.pushManager.getSubscription();
      if (sub) {
        await rpc('delete_push_subscription', { p_endpoint: sub.endpoint });
        await sub.unsubscribe();
      }
      setEndpoint(null);
      await settings.reload();
      setMsg('Desactivados en este dispositivo.');
    } catch (e) {
      setMsg(explainError(e));
    } finally {
      setBusy(false);
    }
  }

  async function test() {
    setBusy(true);
    try { await callPush('test'); setMsg('Aviso de prueba enviado.'); } catch (e) { setMsg(explainError(e)); } finally { setBusy(false); }
  }

  // Se ve el cambio al momento; si la base de datos lo rechaza, vuelve a lo guardado.
  const [pending, setPending] = useState<Reminder[] | null>(null);
  const reminders = pending ?? s?.reminders ?? [];
  async function save(r: Reminder, patch: Partial<Reminder>) {
    const next = { ...r, ...patch };
    if (!next.days.length) return;
    setPending(reminders.map((x) => (x.key === r.key ? next : x)));
    try {
      await rpc('save_push_reminder', {
        p_key: next.key, p_enabled: next.enabled, p_at: next.at, p_days: next.days,
        ...(next.key === 'agua' ? { p_until: next.until, p_every_min: next.every_min } : {}),
      });
      await settings.reload();
    } catch (e) {
      setMsg(explainError(e));
    } finally {
      setPending(null);
    }
  }

  // Pausa: hasta el día elegido no sale ningún aviso programado; ese día vuelven solos.
  const today = new Date().toISOString().slice(0, 10);
  const pausedUntil = s?.paused_until && s.paused_until > today ? s.paused_until : null;
  const [pauseDate, setPauseDate] = useState('');
  async function pause(until: string | null) {
    setBusy(true);
    try {
      await rpc('save_push_pause', { p_until: until });
      await settings.reload();
      setPauseDate('');
    } catch (e) {
      setMsg(explainError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card push-card" aria-labelledby="push-h">
      <h2 id="push-h" className="h-icon"><Icon name="bell" />Avisos</h2>
      {!can ? (
        <p className="small">{isIos() && !standalone()
          ? 'En el iPhone, los avisos funcionan con la app en la pantalla de inicio (Safari › Compartir › «Añadir a pantalla de inicio»). Ábrela desde allí y vuelve aquí.'
          : 'Este navegador no admite avisos.'}</p>
      ) : here ? (
        <div className="row gap wrap">
          <p className="ok-line grow">Activados en este {deviceLabel()}.</p>
          <button type="button" className="btn small" disabled={busy} onClick={() => void test()}>Probar</button>
          <button type="button" className="btn small ghost" disabled={busy} onClick={() => void disable()}>Desactivar</button>
        </div>
      ) : (
        <>
          <p className="small">Un aviso a la hora que elijas, solo si hace falta. Sin coste: lo envía tu propio Supabase.</p>
          <button type="button" className="btn primary wide" disabled={busy} onClick={() => void enable()}>Activar avisos en este {deviceLabel()}</button>
        </>
      )}
      {others.length ? <p className="muted small">También activados en: {others.map((x) => x.label || 'otro dispositivo').join(', ')}.</p> : null}
      {msg ? <p className="small" role="status">{msg}</p> : keyError && !here && can ? <p className="small muted" role="status">{keyError}</p> : null}

      {s ? (pausedUntil ? (
        <div className="row gap wrap push-pause">
          <p className="banner grow">En pausa hasta el {shortDate(pausedUntil, { weekday: 'long', day: 'numeric', month: 'long' })}: ese día vuelven solos.</p>
          <button type="button" className="btn small ghost" disabled={busy} onClick={() => void pause(null)}>Quitar la pausa</button>
        </div>
      ) : (
        <div className="row gap wrap push-pause">
          <label className="grow small">Pausar hasta<input type="date" value={pauseDate} min={today} onChange={(e) => setPauseDate(e.target.value)} /></label>
          <button type="button" className="btn small" disabled={busy || !pauseDate || pauseDate <= today} onClick={() => void pause(pauseDate)}>Pausar</button>
        </div>
      )) : null}
      {s ? (
        <ul className="reminders">
          {reminders.map((r) => {
            const [title, help] = REMINDER_TEXT[r.key];
            return (
              <li key={r.key}>
                <label className="row gap reminder-head">
                  <input type="checkbox" checked={r.enabled} onChange={(e) => void save(r, { enabled: e.target.checked })} />
                  <span className="grow"><strong>{title}</strong><span className="block muted small">{help}</span></span>
                  <input type="time" aria-label={r.key === 'agua' ? 'Inicio de la franja de Beber agua' : `Hora de ${title}`} value={r.at} disabled={!r.enabled}
                    onChange={(e) => { if (e.target.value) void save(r, { at: e.target.value }); }} />
                </label>
                {r.key === 'agua' ? (
                  <div className="row gap wrap water-window">
                    <label className="small">Hasta
                      <input type="time" value={r.until ?? '19:00'} disabled={!r.enabled} min={r.at}
                        onChange={(e) => { if (e.target.value && e.target.value > r.at) void save(r, { until: e.target.value }); }} />
                    </label>
                    <label className="small">Avisar si llevas sin registrar
                      <select value={r.every_min ?? 120} disabled={!r.enabled} onChange={(e) => void save(r, { every_min: Number(e.target.value) })}>
                        {EVERY_OPTIONS.map(([m, label]) => <option key={m} value={m}>{label}</option>)}
                      </select>
                    </label>
                  </div>
                ) : null}
                <div className="day-chips" role="group" aria-label={`Días de ${title}`}>
                  {DAYS.map((d, i) => {
                    const on = r.days.includes(i + 1);
                    return (
                      <button key={d} type="button" className={on ? 'chip on' : 'chip'} aria-pressed={on} disabled={!r.enabled}
                        onClick={() => void save(r, { days: on ? r.days.filter((x) => x !== i + 1) : [...r.days, i + 1] })}>{d}</button>
                    );
                  })}
                </div>
              </li>
            );
          })}
        </ul>
      ) : settings.error ? <p className="error small">{settings.error}</p> : null}
    </section>
  );
}
