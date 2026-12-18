// La maleta de un viaje a España: qué necesitas, qué ya tienes allí y qué llevar desde casa.
// Cálculo en @shared/trip-pack.ts (sin IA); aquí se elige y se mueve la ropa entre armarios.
import { useEffect, useMemo, useState } from 'react';
import { planFor, type TrainingPlan } from '@shared/plans.ts';
import { planOfRow, type TripRow } from '@shared/trip.ts';
import {
  PACK_DEFAULTS, awayCloset, homeCloset, packNeeds, packProposal, returnPlan, seasonOf, usable, type PackOptions,
} from '@shared/trip-pack.ts';
import { categoryLabel } from '@shared/wardrobe.ts';
import { Link } from '../router';
import { Icon } from '../components/Icon';
import { explainError, rpc } from '../supabase';
import { usePlans } from '../plans';
import { showToast } from '../toast';
import { reloadWardrobe, useSignedUrls, useWardrobe } from '../wardrobe/store';
import { Thumb, uuid } from '../wardrobe/ui';

const KEY = 'lifeos.trip.pack';
const readPrefs = (): PackOptions => {
  try {
    const v = JSON.parse(localStorage.getItem(KEY) ?? 'null') as Partial<PackOptions> | null;
    if (v && typeof v.washer === 'boolean' && Number.isInteger(v.cap)) return { washer: v.washer, cap: Math.min(40, Math.max(4, v.cap as number)) };
  } catch { /* sin almacenamiento */ }
  return PACK_DEFAULTS;
};

export function PackCard({ t }: { t: TripRow }) {
  const p = usePlans();
  const w = useWardrobe();
  const [opts, setOpts] = useState<PackOptions>(readPrefs);
  const [sel, setSel] = useState<string[]>([]);
  const [keep, setKeep] = useState<string[]>([]);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const home = homeCloset(w.closets);
  const away = awayCloset(w.closets);
  const season = seasonOf(t.date_from);
  const plan = useMemo(() => planOfRow(t), [t]);
  const sessionDays = useMemo(() => {
    const tr = t.gym ? planFor<TrainingPlan>(p.plans, 'training', t.date_from, t.gym)?.content : null;
    return tr ? tr.days.filter((d) => d.exercises.length > 0).map((d) => d.weekday) : undefined;
  }, [p.plans, t.gym, t.date_from]);
  const supply = useMemo(() => usable(w.garments, away?.id), [w.garments, away]);
  const needs = useMemo(() => packNeeds(plan, opts, supply, sessionDays), [plan, opts, supply, sessionDays]);
  const proposal = useMemo(() => packProposal(needs, usable(w.garments, home?.id), season, opts), [needs, w.garments, home, season, opts]);
  const byId = useMemo(() => new Map(w.garments.map((g) => [g.id, g])), [w.garments]);
  const proposalKey = proposal.picks.filter((x) => x.fits).map((x) => x.garment.id).join('|');
  useEffect(() => { setSel(proposalKey ? proposalKey.split('|') : []); }, [proposalKey]);

  const packed = t.packed ?? [];
  const shownIds = t.packed_at ? packed : proposal.picks.map((x) => x.garment.id);
  const urls = useSignedUrls(shownIds.map((id) => w.photosBy.get(id)?.main?.thumb_path).filter((x): x is string => Boolean(x)));
  const setPrefs = (next: PackOptions) => {
    setOpts(next);
    try { localStorage.setItem(KEY, JSON.stringify(next)); } catch { /* sin almacenamiento */ }
  };
  const toggle = (list: string[], set: (v: string[]) => void, id: string) => set(list.includes(id) ? list.filter((x) => x !== id) : [...list, id]);

  async function act(fn: () => Promise<unknown>, done: string) {
    setBusy(true);
    setError(null);
    try {
      await fn();
      await Promise.all([p.reload(), reloadWardrobe()]);
      showToast({ text: done });
    } catch (e) {
      setError(explainError(e));
    } finally {
      setBusy(false);
    }
  }

  const loaded = w.loaded;
  const empty = loaded && w.garments.filter((g) => g.status === 'active').length === 0;
  const stage = t.returned_at ? 'returned' : t.arrived_at ? 'arrived' : t.packed_at ? 'packed' : 'plan';

  const grid = (ids: string[], marks: string[], onToggle?: (id: string) => void, label?: (id: string) => string) => (
    <ul className="wgrid">
      {ids.map((id) => {
        const g = byId.get(id);
        if (!g) return null;
        const on = marks.includes(id);
        const inner = (
          <>
            <Thumb g={g} photo={w.photosBy.get(id)?.main} urls={urls} />
            {onToggle ? <span className={on ? 'pick-mark on' : 'pick-mark'} aria-hidden="true">{on ? <Icon name="check" size={14} strokeWidth={3} /> : null}</span> : null}
            <span className="wname">{g.name}</span>
            <span className="wmeta muted small">{categoryLabel(g.category)}{g.quantity > 1 ? ` · ${g.quantity} uds.` : ''}{label ? ` · ${label(id)}` : ''}</span>
          </>
        );
        return (
          <li key={id} className={on && onToggle ? 'wcard sel' : 'wcard'}>
            {onToggle
              ? <button type="button" className="wlink" aria-pressed={on} aria-label={`${on ? 'Quitar' : 'Elegir'} ${g.name}`} onClick={() => onToggle(id)}>{inner}</button>
              : <Link to={`/armario/p/${id}`} className="wlink">{inner}</Link>}
          </li>
        );
      })}
    </ul>
  );

  return (
    <section className="card" aria-label="Maleta">
      <h2>Maleta</h2>
      {stage === 'plan' ? (
        <>
          <div className="row gap wrap-row">
            <label className="check-line"><input type="checkbox" checked={opts.washer} onChange={(e) => setPrefs({ ...opts, washer: e.target.checked })} /> Hay lavadora allí</label>
            <label>Tope de prendas en la mochila<input type="number" inputMode="numeric" min={4} max={40} value={opts.cap}
              onChange={(e) => setPrefs({ ...opts, cap: Math.min(40, Math.max(4, Number(e.target.value) || PACK_DEFAULTS.cap)) })} /></label>
          </div>
          <table className="pack-table" aria-label="Qué necesitas">
            <thead><tr><th scope="col">Tipo</th><th scope="col">Necesitas</th><th scope="col">Ya allí</th><th scope="col">Falta</th></tr></thead>
            <tbody>
              {needs.filter((n) => n.need > 0).map((n) => (
                <tr key={n.key}><th scope="row">{n.label}<span className="muted small block">{n.why}</span></th><td>{n.need}</td><td>{n.have}</td><td>{n.gap}</td></tr>
              ))}
            </tbody>
          </table>
          {!loaded ? <p className="muted">Cargando tu armario…</p> : null}
          {empty ? (
            <p className="muted">Aún no has cargado tu ropa. Esta es la lista de lo que necesitas; cuando la cargues en <Link to="/armario">el armario</Link> te propongo qué llevar.</p>
          ) : null}
          {loaded && !empty && (!home || !away) ? <p className="banner">Faltan los armarios de Suiza y España (Armario → Gestionar armarios).</p> : null}
          {loaded && !empty && home && away ? (
            <>
              {proposal.picks.length ? <h3 className="cap">Llevar desde {home.name}</h3> : null}
              {grid(proposal.picks.map((x) => x.garment.id), sel, (id) => toggle(sel, setSel, id),
                (id) => { const k = proposal.picks.find((x) => x.garment.id === id); return k && !k.fits ? 'no cabe en el tope' : needs.find((n) => n.key === k?.key)?.label ?? ''; })}
              {proposal.over > 0 ? <p className="banner">Con lo necesario pasas {proposal.over} {proposal.over === 1 ? 'pieza' : 'piezas'} del tope de la mochila ({opts.cap}). Las últimas no están marcadas: súbelo o lava allí.</p> : null}
              {proposal.missing.length ? (
                <p className="banner">En {home.name} no hay prendas suficientes de: {proposal.missing.map((m) => `${m.label} (faltan ${m.count})`).join(', ')}.</p>
              ) : null}
              {error ? <p className="error">{error}</p> : null}
              <button className="btn primary" disabled={busy || !sel.length} onClick={() => void act(() => rpc('pack_trip', { p_id: t.id, p_ids: sel, p_request_id: uuid() }), 'Maleta hecha: las prendas están en tránsito.')}>
                Maleta hecha ({sel.length} {sel.length === 1 ? 'prenda' : 'prendas'})
              </button>
            </>
          ) : null}
        </>
      ) : null}

      {stage === 'packed' ? (
        <>
          <p className="muted small">En tránsito: {packed.length} {packed.length === 1 ? 'prenda' : 'prendas'}.</p>
          {grid(packed, [])}
          {!away ? <p className="banner">Falta el armario de España para registrar la llegada.</p> : null}
          {error ? <p className="error">{error}</p> : null}
          <div className="stack">
            <button className="btn primary" disabled={busy || !away} onClick={() => void act(() => rpc('arrive_trip', { p_id: t.id, p_closet: away!.id, p_request_id: uuid() }), `Guardadas en ${away!.name}.`)}>He llegado</button>
            <button className="btn ghost" disabled={busy || !home} onClick={() => void act(() => rpc('unpack_trip', { p_id: t.id, p_home: home!.id, p_request_id: uuid() }), 'Maleta deshecha: vuelven a casa.')}>Deshacer la maleta</button>
          </div>
        </>
      ) : null}

      {stage === 'arrived' ? (
        <>
          <p className="muted small">Marca lo que se queda en España; el resto vuelve a {home?.name ?? 'casa'}.</p>
          {grid(packed, keep, (id) => toggle(keep, setKeep, id), (id) => (keep.includes(id) ? 'se queda' : byId.get(id)?.worn ? 'usada: lávala antes' : 'vuelve'))}
          {packed.some((id) => byId.get(id)?.worn) ? <p className="muted small">Las usadas se marcan en <Link to="/armario/lavado">Lavado</Link>: con lavadora allí, déjalas listas antes de volver.</p> : null}
          {error ? <p className="error">{error}</p> : null}
          <button className="btn primary" disabled={busy || !home} onClick={() => void act(() => rpc('return_trip', { p_id: t.id, p_home: home!.id, p_keep: keep, p_request_id: uuid() }),
            `${returnPlan(packed, keep).back.length} ${returnPlan(packed, keep).back.length === 1 ? 'prenda vuelve' : 'prendas vuelven'} a ${home!.name}.`)}>He vuelto</button>
        </>
      ) : null}

      {stage === 'returned' ? <p className="muted">Maleta cerrada: {packed.length} {packed.length === 1 ? 'prenda viajó' : 'prendas viajaron'}.</p> : null}
    </section>
  );
}
