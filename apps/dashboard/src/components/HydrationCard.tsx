// Agua y sal del día: un toque = un registro del cuestionario nutricion/hidratacion.
// Los totales son la suma de los registros vigentes de hoy; deshacer anula el último; sin cobertura,
// el toque se guarda en el móvil (cola local) y se envía solo al volver la red.
import { useEffect, useState } from 'react';
import { localDate } from '@shared/stats.ts';
import { explainError, rpc } from '../supabase';
import { loadEntries, useAsync, useStructure } from '../data';
import { readOutbox, sendFull } from '../outbox';
import { showToast } from '../toast';
import { Icon } from './Icon';
import {
  dayTotals, formatGrams, formatLiters, HYDRATION_AREA, HYDRATION_FORM, parseAmount, SALT_STEPS_G, sinceLabel, WATER_STEPS_ML,
} from '../hydration';

type Key = 'agua_ml' | 'sal_g';

/** La ficha del cuestionario activo de agua y sal, o null si no existe (o está archivado). */
export function useHydrationForm() {
  const s = useStructure();
  const area = s.areas.find((a) => a.slug === HYDRATION_AREA && a.status === 'active');
  const form = s.forms.find((f) => f.area_id === area?.id && f.slug === HYDRATION_FORM && f.status === 'active') ?? null;
  return { s, form };
}

export function HydrationCard() {
  const { s, form } = useHydrationForm();
  const today = localDate(new Date(), s.timezone);
  const entries = useAsync(
    () => (form ? loadEntries({ formIds: [form.id], from: today, to: today }) : Promise.resolve([])),
    [form?.id, today],
    form ? `agua:${form.id}:${today}` : undefined,
  );
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<string | null>(null);
  // Toques guardados en el móvil que aún no han llegado: cuentan aparte hasta que se envían.
  const [waiting, setWaiting] = useState<{ key: Key; amount: number }[]>([]);
  const [now, setNow] = useState(() => new Date());
  const [otherWater, setOtherWater] = useState('');
  const [otherSalt, setOtherSalt] = useState('');
  // null = se enseña el objetivo vigente; al escribir, lo escrito.
  const [goalWater, setGoalWater] = useState<string | null>(null);
  const [goalSalt, setGoalSalt] = useState<string | null>(null);
  const goalWaterText = goalWater ?? String(s.waterGoalMl / 1000).replace('.', ',');
  const goalSaltText = goalSalt ?? String(s.saltRefG).replace('.', ',');

  useEffect(() => {
    const t = setInterval(() => setNow(new Date()), 60_000);
    return () => clearInterval(t);
  }, []);
  // Al vaciarse la cola (se envió lo pendiente), se recargan los totales.
  useEffect(() => {
    const on = () => {
      if (form && !readOutbox().some((p) => p.fn === 'add_entry' && p.args.p_form_id === form.id)) {
        setWaiting([]);
        void entries.reload();
      }
    };
    window.addEventListener('lifeos-outbox', on);
    return () => window.removeEventListener('lifeos-outbox', on);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [form?.id]);

  if (!form) return null;
  const totals = dayTotals(entries.data ?? [], today);
  const queuedWater = waiting.filter((w) => w.key === 'agua_ml').reduce((n, w) => n + w.amount, 0);
  const queuedSalt = waiting.filter((w) => w.key === 'sal_g').reduce((n, w) => n + w.amount, 0);
  const water = totals.waterMl + queuedWater;
  const salt = Math.round((totals.saltG + queuedSalt) * 10) / 10;
  const waterPct = Math.min(100, Math.round((water / s.waterGoalMl) * 100));
  const saltPct = Math.min(100, Math.round((salt / s.saltRefG) * 100));
  const clock = new Intl.DateTimeFormat('es-ES', { hour: '2-digit', minute: '2-digit', timeZone: s.timezone });

  async function add(key: Key, amount: number) {
    if (!form || busy) return;
    setMsg(null);
    setBusy(true);
    const label = key === 'agua_ml' ? `Agua ${amount} ml` : `Sal ${String(amount).replace('.', ',')} g`;
    try {
      const result = await sendFull<string>('add_entry', {
        p_form_id: form.id,
        p_values: { [key]: amount },
        p_request_id: crypto.randomUUID(),
        p_occurred_at: new Date().toISOString(),
        p_local_date: today,
        p_note: '',
        // El agua la da él; la sal siempre es una estimación.
        p_quality: key === 'sal_g' ? 'estimated' : 'manual',
        p_supersedes_id: null,
      }, label);
      if (result.status === 'queued') {
        setWaiting((w) => [...w, { key, amount }]);
        showToast({ text: `${label}: guardado en el móvil; se enviará solo al volver la cobertura.`, ms: 8000 });
      } else {
        await entries.reload();
        const id = result.data;
        showToast({
          text: `${label} ✓`,
          action: typeof id === 'string' ? {
            label: 'Deshacer',
            run: async () => {
              try {
                await rpc('void_entry', { p_entry_id: id, p_request_id: crypto.randomUUID(), p_note: 'Deshecho al guardar' });
                showToast({ text: `${label}: deshecho.` });
                window.dispatchEvent(new Event('lifeos-entries'));
              } catch (e) { showToast({ text: explainError(e) }); }
            },
          } : undefined,
        });
      }
    } catch (e) {
      setMsg(explainError(e));
    } finally {
      setBusy(false);
    }
  }

  async function addOther(key: Key, text: string, clear: () => void) {
    const n = parseAmount(text);
    const [lo, hi] = key === 'agua_ml' ? [1, 3000] : [0.1, 30];
    if (n === null || n < lo || n > hi) {
      setMsg(key === 'agua_ml' ? 'Escribe los ml de agua (entre 1 y 3000).' : 'Escribe los gramos de sal (entre 0,1 y 30).');
      return;
    }
    await add(key, key === 'agua_ml' ? Math.round(n) : Math.round(n * 10) / 10);
    clear();
  }

  async function saveGoals() {
    const w = parseAmount(goalWaterText);
    const g = parseAmount(goalSaltText);
    const ml = w === null ? null : Math.round(w * 1000);
    if (ml === null || ml < 500 || ml > 8000 || g === null || g < 1 || g > 30) {
      setMsg('Agua entre 0,5 y 8 L, y sal entre 1 y 30 g.');
      return;
    }
    setBusy(true);
    try {
      await rpc('save_hydration_goals', { p_water_ml: ml, p_salt_g: Math.round(g * 10) / 10 });
      await s.reload();
      setGoalWater(null);
      setGoalSalt(null);
      setMsg('Objetivos guardados.');
    } catch (e) {
      setMsg(explainError(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <section className="card hydro" aria-labelledby="hydro-h">
      <h2 id="hydro-h" className="h-icon"><Icon name="droplets" />Agua y sal</h2>

      <div className="hydro-head">
        <span className="tile-value" aria-label={`Agua de hoy: ${formatLiters(water)} de ${formatLiters(s.waterGoalMl)}`}>{formatLiters(water)}</span>
        <span className="muted small">de {formatLiters(s.waterGoalMl)}</span>
      </div>
      <div className="hydro-bar" role="progressbar" aria-label="Agua de hoy" aria-valuemin={0} aria-valuemax={s.waterGoalMl} aria-valuenow={Math.min(water, s.waterGoalMl)}>
        <span style={{ width: `${waterPct}%` }} />
      </div>
      <p className="muted small hydro-last">
        {totals.lastWaterAt
          ? `Última bebida registrada: ${sinceLabel(totals.lastWaterAt, now)} (${clock.format(new Date(totals.lastWaterAt))}).`
          : 'Aún no has registrado agua hoy.'}
        {queuedWater ? ` +${formatLiters(queuedWater)} pendientes de enviar.` : ''}
      </p>
      <div className="row gap wrap">
        {WATER_STEPS_ML.map((ml) => (
          <button key={ml} type="button" className="btn primary small" disabled={busy} onClick={() => void add('agua_ml', ml)}>+{ml} ml</button>
        ))}
        <form className="row gap hydro-other" onSubmit={(e) => { e.preventDefault(); void addOther('agua_ml', otherWater, () => setOtherWater('')); }}>
          <input inputMode="numeric" aria-label="Otra cantidad de agua, en ml" placeholder="Otra (ml)" value={otherWater} onChange={(e) => setOtherWater(e.target.value)} />
          <button type="submit" className="btn small" disabled={busy || !otherWater.trim()}>Añadir</button>
        </form>
      </div>

      <div className="hydro-head hydro-salt">
        <span className="tile-value" aria-label={`Sal de hoy: ${formatGrams(salt)}`}>{formatGrams(salt)}</span>
        <span className="muted small">de sal estimada · referencia {formatGrams(s.saltRefG)}</span>
      </div>
      <div className={salt > s.saltRefG ? 'hydro-bar over' : 'hydro-bar'} role="progressbar" aria-label="Sal de hoy" aria-valuemin={0} aria-valuemax={s.saltRefG} aria-valuenow={Math.min(salt, s.saltRefG)}>
        <span style={{ width: `${saltPct}%` }} />
      </div>
      <p className="muted small hydro-last">
        {salt > s.saltRefG ? 'Por encima de la referencia de hoy. ' : ''}
        Apunta la sal que añades o que notas de más al comer fuera; el menú de cada día no se cuenta solo.
        {queuedSalt ? ` +${formatGrams(queuedSalt)} pendientes de enviar.` : ''}
      </p>
      <div className="row gap wrap">
        {SALT_STEPS_G.map((g) => (
          <button key={g} type="button" className="btn small" disabled={busy} onClick={() => void add('sal_g', g)}>+{String(g).replace('.', ',')} g</button>
        ))}
        <form className="row gap hydro-other" onSubmit={(e) => { e.preventDefault(); void addOther('sal_g', otherSalt, () => setOtherSalt('')); }}>
          <input inputMode="decimal" aria-label="Otra cantidad de sal, en gramos" placeholder="Otra (g)" value={otherSalt} onChange={(e) => setOtherSalt(e.target.value)} />
          <button type="submit" className="btn small" disabled={busy || !otherSalt.trim()}>Añadir</button>
        </form>
      </div>

      {msg ? <p className="small" role="status">{msg}</p> : null}
      {entries.error ? <p className="error small">No se pudo cargar el agua de hoy: {entries.error}</p> : null}

      <details className="later hydro-goals">
        <summary className="muted small">Objetivos y aviso para beber</summary>
        <p className="muted small">Son referencias para las barras y el aviso, no una restricción. El aviso para beber se activa y se ajusta en Más › Ajustes › Avisos.</p>
        <div className="row gap wrap">
          <label className="grow small">Agua al día (L)<input inputMode="decimal" value={goalWaterText} onChange={(e) => setGoalWater(e.target.value)} /></label>
          <label className="grow small">Sal de referencia (g)<input inputMode="decimal" value={goalSaltText} onChange={(e) => setGoalSalt(e.target.value)} /></label>
          <button type="button" className="btn small" disabled={busy} onClick={() => void saveGoals()}>Guardar</button>
        </div>
      </details>
    </section>
  );
}
