// Puente con Apple Health: crear el token que usa el Atajo del iPhone y ver si llegan datos.
import { useState } from 'react';
import { explainError, ingestUrl, rpc } from '../supabase';
import { useAsync } from '../data';
import { Icon } from './Icon';

interface Status {
  has_token: boolean;
  created_at: string | null;
  last_used_at: string | null;
  last_ok_at: string | null;
  last_counts: { new: number; unchanged: number; corrected: number; rejected: number } | null;
  totals: { observations: number; sleep: number; workouts: number };
}

const when = (iso: string | null) => (iso ? new Date(iso).toLocaleString('es-ES', { dateStyle: 'medium', timeStyle: 'short' }) : 'nunca');

export function BridgeCard() {
  const status = useAsync(() => rpc<Status>('ingest_status', {}), []);
  const [token, setToken] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  const s = status.data;

  async function create() {
    if (s?.has_token && !window.confirm('Ya hay un token. Crear otro anula el anterior y tendrás que ponerlo de nuevo en el Atajo. ¿Seguir?')) return;
    setBusy(true);
    setMsg(null);
    try {
      setToken(await rpc<string>('ingest_token_rotate', {}));
      await status.reload();
    } catch (e) {
      setMsg(explainError(e));
    } finally {
      setBusy(false);
    }
  }

  async function revoke() {
    if (!window.confirm('Revocar el token: el Atajo dejará de poder enviar datos hasta que crees otro. ¿Seguir?')) return;
    setBusy(true);
    setMsg(null);
    try {
      await rpc('ingest_token_revoke', {});
      setToken(null);
      await status.reload();
      setMsg('Token revocado.');
    } catch (e) {
      setMsg(explainError(e));
    } finally {
      setBusy(false);
    }
  }

  async function copy(text: string) {
    try { await navigator.clipboard.writeText(text); setMsg('Copiado.'); } catch { setMsg('No se pudo copiar: selecciónalo y cópialo a mano.'); }
  }

  return (
    <section className="card" aria-labelledby="bridge-h">
      <h2 id="bridge-h" className="h-icon"><Icon name="watch" />Puente con Salud (pulsera)</h2>
      <p className="small">Un Atajo del iPhone envía a tu Supabase lo que Zepp guarda en Apple Health (sueño, pulso en reposo, HRV y entrenos). Sin terceros y sin coste. El token solo permite enviar datos: no puede leer nada.</p>
      {s ? (
        <p className="small" role="status">
          {s.has_token ? `Token creado el ${when(s.created_at)}.` : 'Aún no hay token.'}{' '}
          Último envío: {when(s.last_used_at)}
          {s.last_counts ? ` (${s.last_counts.new} nuevos, ${s.last_counts.corrected} corregidos, ${s.last_counts.rejected} rechazados)` : ''}.{' '}
          Guardado hasta ahora: {s.totals.observations} lecturas, {s.totals.sleep} noches, {s.totals.workouts} entrenos.
        </p>
      ) : status.error ? <p className="error small">{status.error}</p> : null}
      <label className="small">Dirección a la que envía el Atajo<code className="copy">{ingestUrl || 'Sin configurar'}</code></label>
      {token ? (
        <div className="banner">
          <p className="small"><strong>Copia el token ahora</strong>: no se vuelve a mostrar. Pégalo en el Atajo como cabecera <code>Authorization</code> con el valor <code>Bearer</code> y el token.</p>
          <code className="copy">{token}</code>
          <button type="button" className="btn small" onClick={() => void copy(token)}>Copiar token</button>
        </div>
      ) : null}
      <div className="row gap wrap">
        <button type="button" className="btn small" disabled={busy || !s} onClick={() => void create()}>{s?.has_token ? 'Crear otro token' : 'Crear token'}</button>
        {s?.has_token ? <button type="button" className="btn small ghost" disabled={busy} onClick={() => void revoke()}>Revocar</button> : null}
      </div>
      {msg ? <p className="small" role="status">{msg}</p> : null}
    </section>
  );
}
