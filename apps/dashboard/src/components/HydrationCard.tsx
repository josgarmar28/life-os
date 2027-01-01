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
import { usePlansFor } from '../plans';
import { menuDay } from '../nutrition';
import {
  dayTotals, formatGrams, formatLiters, HYDRATION_AREA, HYDRATION_FORM, menuSalt, parseAmount, SALT_PER_DISH, SALT_STEPS_G, saltHighG, sinceLabel, WATER_STEPS_ML,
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
  const plans = usePlansFor(today);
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
  // Cantidad propia: qué se está escribiendo (agua o sal) y el texto; cerrado por defecto para ahorrar altura.
  const [custom, setCustom] = useState<Key | null>(null);
  const [customText, setCustomText] = useState('');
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
  const saltAdded = Math.round((totals.saltG + queuedSalt) * 10) / 10;
  const waterPct = Math.min(100, Math.round((water / s.waterGoalMl) * 100));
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

  // Sal total estimada = la de los platos de hoy (del menú) + la que él anota. Sin menú reconocido, solo la anotada.
  const menu = menuSalt(menuDay(plans.meals && !plans.meals.preview ? plans.meals.content : null, today)?.meals ?? []);
  const salt = Math.round((saltAdded + (menu.known ? menu.base : 0)) * 10) / 10;
  const saltPct = Math.min(100, Math.round((salt / s.saltRefG) * 100));
  const saltHigh = saltHighG(s.saltRefG);
  const saltOver = menu.known && salt > saltHigh;
  const customRow = (key: Key) => custom === key ? (
    <form className="row gap hydro-other" onSubmit={(e) => { e.preventDefault(); void addOther(key, customText, () => { setCustomText(''); setCustom(null); }); }}>
      <input autoFocus inputMode={key === 'agua_ml' ? 'numeric' : 'decimal'} aria-label={key === 'agua_ml' ? 'Otra cantidad de agua, en ml' : 'Otra cantidad de sal, en gramos'}
        placeholder={key === 'agua_ml' ? 'ml' : 'g'} value={customText} onChange={(e) => setCustomText(e.target.value)} />
      <button type="submit" className="btn small" disabled={busy || !customText.trim()}>Añadir</button>
    </form>
  ) : null;
  const toggleCustom = (key: Key) => { setCustom(custom === key ? null : key); setCustomText(''); };

  return (
    <section className="card hydro" aria-labelledby="hydro-h">
      <div className="hydro-top">
        <h2 id="hydro-h" className="h-icon"><Icon name="droplets" />Agua y sal</h2>
        <span className="hydro-figs" aria-label={`Agua de hoy: ${formatLiters(water)} de ${formatLiters(s.waterGoalMl)}`}>
          <strong>{formatLiters(water)}</strong> / {formatLiters(s.waterGoalMl)}
        </span>
      </div>
      <div className="hydro-bar" role="progressbar" aria-label="Agua de hoy" aria-valuemin={0} aria-valuemax={s.waterGoalMl} aria-valuenow={Math.min(water, s.waterGoalMl)}>
        <span style={{ width: `${waterPct}%` }} />
      </div>
      <p className="muted small hydro-last">
        {totals.lastWaterAt
          ? `Última bebida: ${sinceLabel(totals.lastWaterAt, now)} (${clock.format(new Date(totals.lastWaterAt))})`
          : 'Aún no has registrado agua hoy'}
        {queuedWater ? ` · +${formatLiters(queuedWater)} sin enviar` : ''}
      </p>
      <div className="hydro-btns">
        {WATER_STEPS_ML.map((ml) => (
          <button key={ml} type="button" className="btn primary small" disabled={busy} onClick={() => void add('agua_ml', ml)}>+{ml} ml</button>
        ))}
        <button type="button" className="btn small ghost" aria-expanded={custom === 'agua_ml'} onClick={() => toggleCustom('agua_ml')}>Otra…</button>
      </div>
      {customRow('agua_ml')}

      <div className="hydro-salt">
        <span className={saltOver ? 'hydro-salt-fig over' : 'hydro-salt-fig'}
          aria-label={menu.known ? `Sal de hoy: ${formatGrams(salt)} de ${formatGrams(s.saltRefG)}` : `Sal añadida hoy: ${formatGrams(saltAdded)}`}>
          {menu.known
            ? <>Sal ≈ <strong>{formatGrams(salt)}</strong> / {formatGrams(s.saltRefG)}{saltOver ? ` · por encima de ${formatGrams(saltHigh)}` : ''}</>
            : <>Sal añadida <strong>{formatGrams(saltAdded)}</strong></>}
          {queuedSalt ? ` · +${formatGrams(queuedSalt)} sin enviar` : ''}
        </span>
        <div className="hydro-btns mini">
          {SALT_STEPS_G.map((g) => (
            <button key={g} type="button" className="btn small" disabled={busy} onClick={() => void add('sal_g', g)}>+{String(g).replace('.', ',')}</button>
          ))}
          <button type="button" className="btn small ghost" aria-expanded={custom === 'sal_g'} onClick={() => toggleCustom('sal_g')}>Otra…</button>
        </div>
      </div>
      {menu.known ? (
        <>
          <div className={saltOver ? 'hydro-bar thin over' : 'hydro-bar thin'} role="progressbar" aria-label="Sal de hoy" aria-valuemin={0} aria-valuemax={s.saltRefG} aria-valuenow={Math.min(salt, s.saltRefG)}>
            <span style={{ width: `${saltPct}%` }} />
          </div>
          <p className="muted small hydro-last">
            Menú de hoy ≈ {formatGrams(menu.base)} + añadida {formatGrams(saltAdded)}.
            {menu.add > 0 ? <> Añade hoy: {menu.dishes.map((d) => `${d.name.split(/\s+/).slice(0, 2).join(' ')} ${formatGrams(d.add)}`).join(' · ')}.{' '}
              <button type="button" className="link" disabled={busy} onClick={() => void add('sal_g', menu.add)}>Anotar {formatGrams(menu.add)}</button></> : null}
          </p>
        </>
      ) : <p className="muted small hydro-last">Sin menú reconocido hoy: solo cuenta la sal que anotas.</p>}
      {customRow('sal_g')}

      {msg ? <p className="small" role="status">{msg}</p> : null}
      {entries.error ? <p className="error small">No se pudo cargar el agua de hoy: {entries.error}</p> : null}

      <details className="later hydro-goals">
        <summary className="muted small">Objetivos, cuánta sal añadir y cómo se cuenta</summary>
        <p className="muted small">La sal total es una estimación: lo que llevan los platos del menú de hoy (tabla de abajo, ±0,5 g) más la que anotas. Si comes fuera, anota lo que notes de más y descuenta el menú a ojo. Los objetivos son referencias para las barras y el aviso, no una restricción. El aviso para beber se ajusta en Más › Ajustes › Avisos.</p>
        <h3 className="hydro-h3">Sal que añadir por ración (menú de Suiza)</h3>
        <table className="hydro-table">
          <thead><tr><th scope="col">Plato</th><th scope="col">Añadir</th><th scope="col">Total</th></tr></thead>
          <tbody>{SALT_PER_DISH.map((d) => <tr key={d.dish}><th scope="row">{d.dish}</th><td>{d.add}</td><td>{d.total}</td></tr>)}</tbody>
        </table>
        <p className="muted small">Sal yodada (1 cucharadita rasa ≈ 6 g), al final de la cocción y multiplicando por las raciones del lote. Batido, merienda y Wild Train no llevan más. En España: ≈ 1,5 g por plato de arroz, pollo o patata. Objetivo ≈ 6 g los días de pesas y ≈ 5 g en cardio y domingo; un día alto (el sábado suele serlo) no se compensa.</p>
        <h3 className="hydro-h3">Agua</h3>
        <p className="muted small">Bebidas (agua, café, té): 2,0 L de base, 2,5-2,8 L los días de pesas y airbike, y 2,0-2,3 L en domingo. Día de pesas: 300-400 ml al despertar, 600-750 ml en el gimnasio, 500 ml de 8 a 12, 250-300 ml con la comida, 500 ml de 13 a 17 y 250-350 ml de 17 a 19:30; desde las 19:30, solo sorbos. Orina amarillo pálido = vas bien. Referencia de nutrición (v0.1), no un límite médico: si tienes tensión alta o problemas de riñón, manda tu médico.</p>
        <div className="row gap wrap">
          <label className="grow small">Agua al día (L)<input inputMode="decimal" value={goalWaterText} onChange={(e) => setGoalWater(e.target.value)} /></label>
          <label className="grow small">Sal de referencia (g)<input inputMode="decimal" value={goalSaltText} onChange={(e) => setGoalSalt(e.target.value)} /></label>
          <button type="button" className="btn small" disabled={busy} onClick={() => void saveGoals()}>Guardar</button>
        </div>
      </details>
    </section>
  );
}
