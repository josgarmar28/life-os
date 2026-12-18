// Compra: lo que falta para el próximo pedido, la despensa estimada (con recuento) y los pedidos.
// La despensa se calcula con el menú: último recuento + compras − lo que el menú gasta cada día.
import { useMemo, useState } from 'react';
import { addDays, localDate } from '@shared/stats.ts';
import { awayDates, isoWeekday, planFor, STORAGE_LABEL, weekSettings, type MealsPlan, type Product, type Storage } from '@shared/plans.ts';
import { boughtInStore, estimateStock, formatQty, menuAtFrom, shoppingList, storeList, type MenuAt, type NeedLine, type StockLine, type StockMove } from '@shared/shopping.ts';
import { weekStart } from '@shared/stats.ts';
import { useStructure } from '../data';
import { Link } from '../router';
import { Icon } from '../components/Icon';
import { Empty } from '../components/Empty';
import { explainError, rpc } from '../supabase';
import { fmtChf, fmtNum, shortDate, usePlans, usePlansFor, type OrderRow } from '../plans';
import { SectionNav } from '../components/SectionNav';

type Tab = 'lista' | 'despensa' | 'pedidos';
const STORAGES: Storage[] = ['nevera', 'congelador', 'despensa'];

export function Shopping({ tab }: { tab: Tab }) {
  const s = useStructure();
  const p = usePlans();
  const today = localDate(new Date(), s.timezone);
  const plans = usePlansFor(today);
  const meals = plans.meals?.content ?? null;
  const pending = p.orders.filter((o) => o.status === 'ordered');

  const nav = (
    <nav className="subtabs" aria-label="Compra">
      <Link to="/compra" className={tab === 'lista' ? 'on' : ''}>Lista</Link>
      <Link to="/compra/despensa" className={tab === 'despensa' ? 'on' : ''}>Despensa</Link>
      <Link to="/compra/pedidos" className={tab === 'pedidos' ? 'on' : ''}>Pedidos{pending.length ? <span className="badge">{pending.length}</span> : null}</Link>
    </nav>
  );

  if (!meals && !p.loading) {
    return <main><SectionNav section="plan" /><header className="page-head"><h1>Compra</h1></header><Empty icon="shopping-cart" title="Aún no hay menú."><p>Impórtalo en Ajustes › Planes o pídeselo a Claude.</p><Link to="/ajustes" className="btn">Ir a Ajustes</Link></Empty></main>;
  }
  return (
    <main>
      <SectionNav section="plan" />
      <header className="page-head">
        <h1>Compra</h1>
        {plans.meals?.preview ? <p className="banner">Vista previa: este menú empieza el {shortDate(plans.meals.row.valid_from, { day: 'numeric', month: 'long' })}. Hasta entonces la despensa no descuenta nada.</p> : null}
        {p.offline ? <p className="muted small">Sin conexión: datos guardados en el teléfono.</p> : null}
        {nav}
      </header>
      {meals ? (
        tab === 'lista' ? <ListTab meals={meals} today={today} preview={Boolean(plans.meals?.preview)} />
          : tab === 'despensa' ? <PantryTab meals={meals} today={today} />
            : <OrdersTab meals={meals} />
      ) : null}
    </main>
  );
}

/** Menú que rige cada día según las versiones activas (antes de la primera, no se gasta nada). */
function useMenuAt(): MenuAt {
  const p = usePlans();
  return useMemo(() => menuAtFrom(p.plans), [p.plans]);
}

/** Menú de un día concreto: el que rige ese día, o el próximo si aún no ha empezado ninguno. */
function useMealsOn(date: string, fallback: MealsPlan): { content: MealsPlan; name: string | null; from: string | null } {
  const p = usePlans();
  return useMemo(() => {
    const r = planFor<MealsPlan>(p.plans, 'meals', date);
    return r ? { content: r.content, name: r.row.name, from: r.row.valid_from } : { content: fallback, name: null, from: null };
  }, [p.plans, date, fallback]);
}

/** Stock estimado hoy de los productos de `meals`; el consumo sigue el menú que rigió cada día. */
function useStock(meals: MealsPlan, today: string, extra: StockMove[] = []): StockLine[] {
  const p = usePlans();
  const menu = useMenuAt();
  return useMemo(() => {
    const away = awayDates(p.weeks, addDays(today, -400), addDays(today, 60));
    return estimateStock(meals, [...p.moves, ...extra], today, away, menu);
  }, [meals, today, p.moves, p.weeks, extra, menu]);
}

function previewStart(plans: { kind: string; valid_from: string; status: string }[], preview: boolean): string | null {
  if (!preview) return null;
  const f = plans.filter((x) => x.kind === 'meals' && x.status === 'active').map((x) => x.valid_from).sort();
  return f[0] ?? null;
}

/** Próximo día de entrega por defecto: el primer jueves o viernes de teletrabajo a partir de pasado mañana. */
function defaultDelivery(today: string, weeks: ReturnType<typeof usePlans>['weeks'], schedule: Parameters<typeof weekSettings>[1]): string {
  for (let i = 2; i < 16; i++) {
    const d = addDays(today, i);
    const wd = isoWeekday(d);
    if (wd !== 4 && wd !== 5) continue;
    if (weekSettings(weeks, schedule, weekStart(d)).telework.includes(wd)) return d;
  }
  return addDays(today, 3);
}

function ListTab({ meals: todayMeals, today, preview }: { meals: MealsPlan; today: string; preview: boolean }) {
  const p = usePlans();
  const menu = useMenuAt();
  const plans = usePlansFor(today);
  const startOfMenu = previewStart(p.plans, preview);
  const [delivery, setDelivery] = useState(() => {
    const d = defaultDelivery(today, p.weeks, plans.schedule?.content ?? null);
    return startOfMenu && d < startOfMenu ? startOfMenu : d;
  });
  // Lo ya pedido y no recibido cuenta como si llegara el día de su entrega.
  const incoming = useMemo<StockMove[]>(() => p.orders.filter((o) => o.status === 'ordered' && o.delivery_date <= delivery)
    .flatMap((o) => o.items.map((i) => ({ product: i.product, kind: 'purchase' as const, qty: i.amount, occurred_at: `${o.delivery_date}T09:00:00Z`, local_date: o.delivery_date }))), [p.orders, delivery]);
  // La lista sale del menú que rige el día de la entrega (puede ser una versión que aún no ha empezado).
  const orderMenu = useMealsOn(delivery, todayMeals);
  const meals = orderMenu.content;
  const stock = useStock(meals, today, incoming);
  const away = useMemo(() => awayDates(p.weeks, today, addDays(delivery, 40)), [p.weeks, today, delivery]);
  const list = useMemo(() => shoppingList(meals, stock, today, delivery <= today ? addDays(today, 1) : delivery, { away, menu }), [meals, stock, today, delivery, away, menu]);
  const [edits, setEdits] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [reqId] = useState(() => crypto.randomUUID());
  // "Ya en el carrito de Migros": se tacha con un toque mientras pasas la lista a la app de la tienda.
  const cartKey = `lifeos.cart.${delivery}`;
  const [inCart, setInCart] = useState<string[]>(() => { try { return JSON.parse(localStorage.getItem(cartKey) ?? '[]') as string[]; } catch { return []; } });
  const toggleCart = (k: string) => {
    const next = inCart.includes(k) ? inCart.filter((x) => x !== k) : [...inCart, k];
    setInCart(next);
    try { localStorage.setItem(cartKey, JSON.stringify(next)); } catch { /* sin almacenamiento */ }
  };

  const packs = (l: NeedLine) => edits[l.product.key] ?? l.packages;
  // Los frescos de tienda no entran solos, pero se pueden añadir a mano (p. ej. si el día de la entrega no llegas a la tienda).
  const fresh = useMemo<NeedLine[]>(() => meals.products.filter(boughtInStore)
    .map((product) => ({ product, need: 0, atDelivery: 0, missing: 0, packages: 0, cost: 0, unknown: false })), [meals]);
  const pool = [...list.lines, ...fresh];
  const chosen = pool.filter((l) => packs(l) > 0);
  const total = Math.round(chosen.reduce((a, l) => a + packs(l) * (l.product.price ?? 0), 0) * 100) / 100;
  const unknown = list.lines.filter((l) => l.unknown).length;
  const byName = (a: NeedLine, b: NeedLine) => Number(packs(b) > 0) - Number(packs(a) > 0) || a.product.name.localeCompare(b.product.name, 'es');
  const shown = [...list.lines, ...fresh.filter((l) => packs(l) > 0)].sort(byName);
  const groups = STORAGES.map((st) => ({ st, lines: shown.filter((l) => l.product.storage === st && packs(l) > 0) })).filter((g) => g.lines.length);
  const notNeeded = shown.filter((l) => packs(l) <= 0);
  const freshOff = fresh.filter((l) => packs(l) <= 0).sort(byName);
  const pendingOrders = p.orders.filter((o) => o.status === 'ordered' && o.delivery_date <= delivery);
  const hasStore = meals.products.some(boughtInStore);

  const row = (l: NeedLine) => {
    const done = inCart.includes(l.product.key);
    return (
      <li key={l.product.key} className={packs(l) > 0 ? (done ? 'in-cart' : '') : 'dim'}>
        <button type="button" className="cart-check" role="checkbox" aria-checked={done} aria-label={`${l.product.name} en el carrito`} onClick={() => toggleCart(l.product.key)}>
          <span aria-hidden="true">{done ? <Icon name="check" size={14} strokeWidth={3} /> : null}</span>
        </button>
        <span className="shop-name">{l.product.name}</span>
        <span className="shop-sub muted small">{boughtInStore(l.product) ? 'fresco: normalmente en tienda' : `${l.unknown ? 'sin contar · ' : ''}faltan ${formatQty(l.product, l.need)}`}</span>
        <span className="stepper" role="group" aria-label={l.product.name}>
          <button className="btn small ghost" aria-label={`Menos ${l.product.name}`} disabled={packs(l) <= 0} onClick={() => setEdits({ ...edits, [l.product.key]: Math.max(0, packs(l) - 1) })}>−</button>
          <span className="qty">{packs(l)}</span>
          <button className="btn small ghost" aria-label={`Más ${l.product.name}`} onClick={() => setEdits({ ...edits, [l.product.key]: packs(l) + 1 })}>+</button>
        </span>
        <span className="price small">{l.product.price !== undefined ? fmtChf(packs(l) * l.product.price) : ''}</span>
      </li>
    );
  };

  async function order() {
    setBusy(true);
    setMsg(null);
    try {
      const items = chosen.map((l) => ({ product: l.product.key, packages: packs(l), amount: packs(l) * l.product.package, ...(l.product.price !== undefined ? { price: l.product.price } : {}) }));
      await rpc('save_order', { p_delivery_date: delivery, p_items: items, p_request_id: reqId, p_total: total, p_note: '' });
      await p.reload();
      setEdits({});
      setMsg({ ok: true, text: `Pedido guardado para el ${shortDate(delivery, { weekday: 'long', day: 'numeric' })}. Al recibirlo, márcalo en Pedidos y la despensa se actualiza.` });
    } catch (e) {
      setMsg({ ok: false, text: explainError(e) });
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    const text = [...chosen, ...list.other.filter((l) => l.packages > 0)]
      .map((l) => `${packs(l)} × ${l.product.store_name ?? l.product.name}${l.product.shop && l.product.shop !== meals.shop ? ` (${l.product.shop})` : ''}`).join('\n');
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* sin portapapeles */ }
  }

  return (
    <>
      <section className="card">
        <label>Entrega del pedido<input type="date" value={delivery} min={addDays(today, 1)} onChange={(e) => { if (e.target.value) setDelivery(e.target.value); }} /></label>
        <p className="muted small">Cubre del {shortDate(list.delivery, { day: 'numeric', month: 'short' })} al {shortDate(list.until, { day: 'numeric', month: 'short' })} ({meals.cover_days ?? 14} días + {meals.buffer_days ?? 2} de margen){away.size ? ', sin contar los días fuera de casa' : ''}.</p>
        {orderMenu.name && orderMenu.content !== todayMeals ? <p className="muted small">Con el menú que rige ese día: {orderMenu.name}.</p> : null}
        {pendingOrders.length ? <p className="muted small">Ya cuenta con {pendingOrders.length === 1 ? 'el pedido pendiente' : `${pendingOrders.length} pedidos pendientes`} del {pendingOrders.map((o) => shortDate(o.delivery_date, { day: 'numeric', month: 'short' })).join(', ')}.</p> : null}
        {unknown ? <p className="banner">{unknown} {unknown === 1 ? 'producto no se ha contado nunca' : 'productos no se han contado nunca'}: se supone que no hay nada. <Link to="/compra/despensa">Contar la despensa</Link></p> : null}
      </section>

      <section className="card">
        <div className="card-head"><h2>{hasStore ? `Pedido ${meals.shop ?? 'online'}` : 'Falta'}</h2><span className="muted small">{chosen.length} de {list.lines.length}</span></div>
        {hasStore ? <p className="muted small">Solo lo que aguanta. Los frescos van aparte, en la compra semanal en tienda.</p> : null}
        {groups.map((g) => (
          <div key={g.st} className="shop-group">
            <h3>{STORAGE_LABEL[g.st]} <span className="muted small">({g.lines.length})</span></h3>
            <ul className="list shop-list">{g.lines.map(row)}</ul>
          </div>
        ))}
        {notNeeded.length ? (
          <details className="later">
            <summary className="muted small">No hace falta esta vez ({notNeeded.length})</summary>
            <ul className="list shop-list">{notNeeded.map(row)}</ul>
          </details>
        ) : null}
        {freshOff.length ? (
          <details className="later">
            <summary className="muted small">Añadir frescos al pedido ({freshOff.length})</summary>
            <p className="muted small">Por si el día de la entrega aún no puedes ir a la tienda.</p>
            <ul className="list shop-list">{freshOff.map(row)}</ul>
          </details>
        ) : null}
        <p className="total"><span className="grow">Total estimado</span><strong>{fmtChf(total)}</strong></p>
        {meals.min_order && total < meals.min_order ? <p className="banner">Por debajo del mínimo de {fmtChf(meals.min_order)} de la tienda: faltan {fmtChf(meals.min_order - total)}. Puedes adelantar básicos de despensa.</p> : null}
        <div className="row gap">
          <button className="btn primary grow" disabled={busy || !chosen.length} onClick={() => void order()}>He hecho el pedido</button>
          <button className="btn ghost" onClick={() => void copy()}>{copied ? 'Copiada' : 'Copiar lista'}</button>
        </div>
        {msg ? <p className={msg.ok ? 'ok-line small' : 'error'}>{msg.text}</p> : null}
      </section>

      {list.other.length ? (
        <section className="card">
          <h2>Otras tiendas (pedido aparte)</h2>
          <ul className="list">
            {list.other.map((l) => (
              <li key={l.product.key}>
                <span className="grow">{l.product.name}<span className="muted small block">{l.product.shop} · {l.unknown ? 'sin contar' : `quedarán ${formatQty(l.product, l.atDelivery)}`}</span></span>
                <strong>{l.packages}</strong>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {hasStore ? <StoreCard todayMeals={todayMeals} today={today} startOfMenu={startOfMenu} /> : null}
    </>
  );
}

/** Compra semanal en tienda de los frescos (buy "tienda"): lo que hace falta hasta la siguiente. */
function StoreCard({ todayMeals, today, startOfMenu }: { todayMeals: MealsPlan; today: string; startOfMenu: string | null }) {
  const p = usePlans();
  const menu = useMenuAt();
  const [day, setDay] = useState(() => (startOfMenu && startOfMenu > today ? startOfMenu : today));
  const meals = useMealsOn(day, todayMeals).content;
  const stock = useStock(meals, today);
  const every = meals.store_every_days ?? 7;
  const away = useMemo(() => awayDates(p.weeks, today, addDays(day, every + 7)), [p.weeks, today, day, every]);
  const list = useMemo(() => storeList(meals, stock, today, day < today ? today : day, { away, menu }), [meals, stock, today, day, away, menu]);
  const [edits, setEdits] = useState<Record<string, number>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [copied, setCopied] = useState(false);
  const [reqId, setReqId] = useState(() => crypto.randomUUID());

  const packs = (l: NeedLine) => edits[l.product.key] ?? l.packages;
  const chosen = list.lines.filter((l) => packs(l) > 0);
  const total = Math.round(chosen.reduce((a, l) => a + packs(l) * (l.product.price ?? 0), 0) * 100) / 100;
  const shown = [...list.lines].sort((a, b) => Number(packs(b) > 0) - Number(packs(a) > 0) || a.product.name.localeCompare(b.product.name, 'es'));
  const isToday = day === today;

  async function bought() {
    setBusy(true);
    setMsg(null);
    try {
      const moves = chosen.map((l) => ({ product: l.product.key, kind: 'purchase' as const, qty: packs(l) * l.product.package, note: 'tienda' }));
      await rpc('record_stock', { p_moves: moves, p_request_id: reqId });
      await p.reload();
      setEdits({});
      setReqId(crypto.randomUUID());
      setMsg({ ok: true, text: `Compra guardada en la despensa (${moves.length} ${moves.length === 1 ? 'producto' : 'productos'}).` });
    } catch (e) {
      setMsg({ ok: false, text: explainError(e) });
    } finally {
      setBusy(false);
    }
  }

  async function copy() {
    const text = chosen.map((l) => `${packs(l)} × ${l.product.store_name ?? l.product.name}`).join('\n');
    try { await navigator.clipboard.writeText(text); setCopied(true); setTimeout(() => setCopied(false), 2000); } catch { /* sin portapapeles */ }
  }

  return (
    <section className="card">
      <div className="card-head"><h2>Frescos en tienda</h2><span className="muted small">cada {every} días</span></div>
      <label>Día de la compra<input type="date" value={day} min={today} onChange={(e) => { if (e.target.value) { setDay(e.target.value); setEdits({}); } }} /></label>
      <p className="muted small">Para comer del {shortDate(list.day, { day: 'numeric', month: 'short' })} al {shortDate(list.until, { day: 'numeric', month: 'short' })}{away.size ? ', sin contar los días fuera de casa' : ''}.</p>
      {shown.length ? (
        <ul className="list shop-list">
          {shown.map((l) => (
            <li key={l.product.key} className={packs(l) > 0 ? '' : 'dim'}>
              <span className="shop-name">{l.product.name}</span>
              <span className="shop-sub muted small">{l.unknown ? 'sin contar · ' : ''}{packs(l) > 0 ? `faltan ${formatQty(l.product, l.missing)}` : 'hay suficiente'}</span>
              <span className="stepper" role="group" aria-label={l.product.name}>
                <button className="btn small ghost" aria-label={`Menos ${l.product.name}`} disabled={packs(l) <= 0} onClick={() => setEdits({ ...edits, [l.product.key]: Math.max(0, packs(l) - 1) })}>−</button>
                <span className="qty">{packs(l)}</span>
                <button className="btn small ghost" aria-label={`Más ${l.product.name}`} onClick={() => setEdits({ ...edits, [l.product.key]: packs(l) + 1 })}>+</button>
              </span>
              <span className="price small">{l.product.price !== undefined ? fmtChf(packs(l) * l.product.price) : ''}</span>
            </li>
          ))}
        </ul>
      ) : <p className="muted small">El menú no usa frescos esos días.</p>}
      <p className="total"><span className="grow">Total estimado</span><strong>{fmtChf(total)}</strong></p>
      <div className="row gap">
        <button className="btn primary grow" disabled={busy || !chosen.length || !isToday} onClick={() => void bought()}>Lo he comprado</button>
        <button className="btn ghost" disabled={!chosen.length} onClick={() => void copy()}>{copied ? 'Copiada' : 'Copiar lista'}</button>
      </div>
      {!isToday && chosen.length ? <p className="muted small">«Lo he comprado» se activa ese día y suma lo comprado a la despensa.</p> : null}
      {msg ? <p className={msg.ok ? 'ok-line small' : 'error'}>{msg.text}</p> : null}
    </section>
  );
}

function PantryTab({ meals, today }: { meals: MealsPlan; today: string }) {
  const p = usePlans();
  const stock = useStock(meals, today);
  const [counting, setCounting] = useState(false);
  const [vals, setVals] = useState<Record<string, string>>({});
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);
  const [reqId, setReqId] = useState(() => crypto.randomUUID());

  const inPacks = (pr: Product) => !(pr.unit === 'ud' && pr.package === 1);
  async function save() {
    const moves: { product: string; kind: 'count'; qty: number }[] = [];
    for (const [k, v] of Object.entries(vals)) {
      const t = v.trim().replace(',', '.');
      if (!t) continue;
      const n = Number(t);
      const pr = meals.products.find((x) => x.key === k)!;
      if (!Number.isFinite(n) || n < 0) return setMsg({ ok: false, text: `${pr.name}: número no válido` });
      moves.push({ product: k, kind: 'count', qty: Math.round(n * pr.package * 1000) / 1000 });
    }
    if (!moves.length) return setMsg({ ok: false, text: 'No has contado nada.' });
    setBusy(true);
    setMsg(null);
    try {
      await rpc('record_stock', { p_moves: moves, p_request_id: reqId });
      await p.reload();
      setVals({});
      setCounting(false);
      setReqId(crypto.randomUUID());
      setMsg({ ok: true, text: `Recuento guardado (${moves.length} ${moves.length === 1 ? 'producto' : 'productos'}).` });
    } catch (e) {
      setMsg({ ok: false, text: explainError(e) });
    } finally {
      setBusy(false);
    }
  }

  return (
    <>
      <p className="muted small">Estimación con el menú: lo que contaste, más lo que llegó, menos lo que el menú gasta cada día. Cuenta de vez en cuando (por ejemplo, antes de cada pedido) para corregirla.</p>
      {msg ? <p className={msg.ok ? 'ok-line small' : 'error'}>{msg.text}</p> : null}
      {STORAGES.map((st) => {
        const rows = stock.filter((l) => l.product.storage === st);
        if (!rows.length) return null;
        return (
          <section key={st} className="card">
            <h2>{STORAGE_LABEL[st]}</h2>
            <ul className="list pantry">
              {rows.map((l) => (
                <li key={l.product.key}>
                  <span className="grow">{l.product.name}
                    <span className="muted small block">
                      {l.counted ? `contado el ${shortDate(l.counted, { day: 'numeric', month: 'short' })}` : 'sin contar'}
                      {l.daysLeft !== null && l.qty !== null ? ` · da para ${fmtNum(l.daysLeft, 0)} ${Math.round(l.daysLeft) === 1 ? 'día' : 'días'}` : ''}
                    </span>
                  </span>
                  {counting ? (
                    <label className="count-input">
                      <input inputMode="decimal" aria-label={`${l.product.name} (${inPacks(l.product) ? l.product.package_label ?? 'envases' : 'ud'})`}
                        placeholder={l.qty !== null ? fmtNum(Math.max(0, l.qty) / l.product.package) : '—'} value={vals[l.product.key] ?? ''}
                        onChange={(e) => setVals({ ...vals, [l.product.key]: e.target.value })} />
                      <span className="muted small">{inPacks(l.product) ? `${l.product.package_label ?? 'env.'} de ${l.product.package} ${l.product.unit}` : 'ud'}</span>
                    </label>
                  ) : (
                    <span className={l.qty !== null && l.daysLeft !== null && l.daysLeft < 3 ? 'stock low' : 'stock'}>
                      {l.qty === null ? '—' : formatQty(l.product, Math.max(0, l.qty))}
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </section>
        );
      })}
      <div className="sticky-actions row gap">
        {counting ? (
          <>
            <button className="btn primary grow" disabled={busy} onClick={() => void save()}>Guardar recuento</button>
            <button className="btn ghost" onClick={() => { setCounting(false); setVals({}); }}>Cancelar</button>
          </>
        ) : <button className="btn primary grow" onClick={() => setCounting(true)}>Contar la despensa</button>}
      </div>
      {counting ? <p className="muted small">Solo cuenta lo que quieras: lo que dejes vacío sigue con la estimación.</p> : null}
    </>
  );
}

function OrdersTab({ meals }: { meals: MealsPlan }) {
  const p = usePlans();
  const open = p.orders.filter((o) => o.status === 'ordered');
  const done = p.orders.filter((o) => o.status !== 'ordered').slice(0, 10);
  return (
    <>
      {!open.length ? <Empty icon="package" title="No hay pedidos en camino."><p>Cuando hagas uno, márcalo en la Lista con «He hecho el pedido».</p></Empty> : null}
      {open.map((o) => <OpenOrder key={o.id} o={o} meals={meals} />)}
      {done.length ? (
        <section className="card">
          <h2>Anteriores</h2>
          <ul className="list">
            {done.map((o) => (
              <li key={o.id}>
                <span className="grow">{shortDate(o.delivery_date)} · {o.items.length} productos</span>
                <span className="muted small">{o.status === 'received' ? 'Recibido' : 'Cancelado'}{o.total !== null ? ` · ${fmtChf(Number(o.total))}` : ''}</span>
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </>
  );
}

function OpenOrder({ o, meals }: { o: OrderRow; meals: MealsPlan }) {
  const p = usePlans();
  const [got, setGot] = useState<Record<string, boolean>>(() => Object.fromEntries(o.items.map((i) => [i.product, true])));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [reqId] = useState(() => crypto.randomUUID());
  const name = (k: string) => meals.products.find((x) => x.key === k)?.name ?? k;

  async function act(kind: 'receive' | 'cancel') {
    if (kind === 'cancel' && !confirm('¿Cancelar este pedido? No se sumará a la despensa.')) return;
    setBusy(true);
    setError(null);
    try {
      if (kind === 'receive') await rpc('receive_order', { p_id: o.id, p_items: o.items.filter((i) => got[i.product]), p_request_id: reqId });
      else await rpc('cancel_order', { p_id: o.id });
      await p.reload();
    } catch (e) {
      setError(explainError(e));
      setBusy(false);
    }
  }

  return (
    <section className="card">
      <div className="card-head"><h2>Entrega del {shortDate(o.delivery_date, { weekday: 'long', day: 'numeric', month: 'short' })}</h2>
        {o.total !== null ? <span className="muted small">{fmtChf(Number(o.total))}</span> : null}</div>
      <p className="muted small">Desmarca lo que no haya llegado; lo marcado se suma a la despensa.</p>
      <ul className="list">
        {o.items.map((i) => (
          <li key={i.product}>
            <label className="check grow"><input type="checkbox" checked={got[i.product] ?? false} onChange={(e) => setGot({ ...got, [i.product]: e.target.checked })} /> {name(i.product)}</label>
            <span className="muted">{i.packages}</span>
          </li>
        ))}
      </ul>
      {error ? <p className="error">{error}</p> : null}
      <div className="row gap">
        <button className="btn primary grow" disabled={busy} onClick={() => void act('receive')}>Recibido</button>
        <button className="btn ghost" disabled={busy} onClick={() => void act('cancel')}>Cancelar pedido</button>
      </div>
    </section>
  );
}
