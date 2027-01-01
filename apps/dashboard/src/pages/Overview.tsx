import { useEffect, useMemo } from 'react';
import { addDays, dueToday, formatDelta, formatStat, formatValue, localDate, summarizeForm, weekStart } from '@shared/stats.ts';
import { CADENCE_LABEL } from '@shared/model.ts';
import { loadEntries, useAsync, useStructure } from '../data';
import { Skeleton } from '../components/Skeleton';
import { Link } from '../router';
import { Sparkline } from '../components/Sparkline';
import { NowCard } from './Schedule';
import { shortDate } from '../plans';
import { TripBanner } from './Trip';
import { PlansCard } from './Calendar';
import { SyncCard } from '../components/SyncCard';
import { Ring } from '../components/Ring';
import { Glyph, Icon } from '../components/Icon';
import { HydrationCard } from '../components/HydrationCard';
import { SkinCard } from '../components/SkinCard';

/** Datos de los últimos 60 días de todas las áreas activas y su resumen por cuestionario. */
function useSummaries() {
  const s = useStructure();
  const today = localDate(new Date(), s.timezone);
  const areas = s.areas.filter((a) => a.status === 'active');
  const forms = s.forms.filter((f) => f.status === 'active' && areas.some((a) => a.id === f.area_id));
  const formIds = forms.map((f) => f.id).join(',');
  const entries = useAsync(() => loadEntries({ formIds: forms.map((f) => f.id), from: addDays(today, -59), to: today }), [formIds, today], `resumen:${today}`);
  const summaries = useMemo(
    () => new Map(forms.map((f) => [f.id, summarizeForm(f, s.fields, entries.data ?? [], today)])),
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [entries.data, s.fields, formIds, today],
  );
  return { s, today, areas, forms, entries, summaries };
}

/** Registros de la mañana, en orden: [área, cuestionario]. */
const MORNING: [string, string][] = [['cuerpo', 'peso'], ['sueno', 'manana']];

export function Overview() {
  const { s, today, areas, forms, entries, summaries } = useSummaries();
  const pending = forms.filter((f) => summaries.get(f.id)?.status.done === false);
  // Antes de que empiece el registro (ajuste tracking_from) no falta nada: se puede registrar, pero nada sale como pendiente.
  const beforeStart = s.trackingFrom !== null && today < s.trackingFrom;
  const startLabel = s.trackingFrom ? shortDate(s.trackingFrom, { weekday: 'long', day: 'numeric', month: 'long' }) : '';
  const dueNow = beforeStart ? [] : pending.filter((f) => dueToday(f.cadence, summaries.get(f.id)!.status, today));
  const later = pending.filter((f) => !dueNow.includes(f));
  const dateLabel = new Intl.DateTimeFormat('es-ES', { weekday: 'long', day: 'numeric', month: 'long', timeZone: s.timezone }).format(new Date());
  const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: s.timezone }).format(new Date()));
  const greeting = hour < 6 ? 'Buenas noches' : hour < 13 ? 'Buenos días' : hour < 21 ? 'Buenas tardes' : 'Buenas noches';
  // Anillo: registros diarios ya hechos hoy.
  const daily = forms.filter((f) => f.cadence === 'daily');
  const dailyDone = daily.filter((f) => summaries.get(f.id)?.status.done === true).length;

  // Cifras clave: la primera métrica con datos de cada cuestionario diario (peso, sueño…), hasta 3,
  // y las series de pesas de esta semana.
  const tiles = forms.filter((f) => f.cadence === 'daily').flatMap((f) => {
    const m = summaries.get(f.id)?.fields.find((x) => x.last && x.series.length);
    const a = areas.find((x) => x.id === f.area_id)!;
    return m ? [{ key: f.id, area: a, label: m.field.label, sum: m }] : [];
  }).slice(0, 3);
  const sesion = forms.find((f) => f.slug === 'sesion' && areas.find((a) => a.id === f.area_id)?.slug === 'entreno');
  const ws = weekStart(today);
  const weekSets = sesion ? (entries.data ?? []).filter((e) => e.form_id === sesion.id && e.local_date >= ws)
    .reduce((n, e) => n + (Array.isArray(e.data.series) ? e.data.series.length : 0), 0) : null;

  // "Empezar el día": los registros de la mañana seguidos (primero el peso, en ayunas; luego el sueño) y vuelta a Hoy.
  const morning = MORNING.flatMap(([area, slug]) => {
    const a = areas.find((x) => x.slug === area);
    const f = dueNow.find((x) => x.area_id === a?.id && x.slug === slug);
    return f ? [{ id: f.id, path: `/a/${area}/${slug}/nuevo`, name: f.name }] : [];
  });
  // Número en el icono de la app (iPhone con la app en la pantalla de inicio): lo que queda por registrar hoy.
  const badge = entries.data ? dueNow.length : null;
  useEffect(() => {
    if (badge === null) return;
    const nav = navigator as Navigator & { setAppBadge?: (n?: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    void (badge ? nav.setAppBadge?.(badge) : nav.clearAppBadge?.())?.catch(() => {});
  }, [badge]);
  const morningPath = morning.reduceRight((next, step) => `${step.path}?siguiente=${encodeURIComponent(next)}`, '/');

  const item = (f: (typeof forms)[number]) => {
    const a = areas.find((x) => x.id === f.area_id)!;
    return (
      <li key={f.id}>
        <Link to={`/a/${a.slug}/${f.slug}/nuevo`} className="todo-item">
          <span className="todo-icon"><Glyph value={a.icon} slug={a.slug} /></span>
          <span className="grow">{f.name}</span>
          <span className="muted small">{summaries.get(f.id)?.status.label}</span>
          <span className="chev"><Icon name="chevron-right" /></span>
        </Link>
      </li>
    );
  };

  const headline = !entries.data ? dateLabel
    : beforeStart ? `El registro empieza el ${startLabel}: hasta entonces no te falta nada.`
    : dueNow.length ? `${dueNow.length === 1 ? 'Te falta 1 registro' : `Te faltan ${dueNow.length} registros`} para cerrar el día.`
      : 'Todo registrado. Buen día.';

  return (
    <main>
      <header className="page-head">
        <span className="eyebrow">{greeting} · {dateLabel}</span>
        <h1>Hoy</h1>
        <p className="muted">{headline}</p>
      </header>

      <NowCard />
      <PlansCard />
      <TripBanner />

      {s.pendingProposals ? (
        <Link to="/propuestas" className="banner">Claude tiene {s.pendingProposals} {s.pendingProposals === 1 ? 'propuesta' : 'propuestas'} para que decidas.</Link>
      ) : null}

      {!entries.data && entries.loading ? (
        <><Skeleton rows={4} /><Skeleton rows={0} tiles={4} /></>
      ) : dueNow.length ? (
        <section className="card">
          <h2>Por registrar</h2>
          {daily.length ? (
            <div className="ring-wrap">
              <Ring done={dailyDone} total={daily.length} label={`${dailyDone} de ${daily.length} registros diarios hechos`} />
              <p className="ring-copy muted small">Registros diarios<span className="serif block">{dailyDone === daily.length ? 'Día completo' : `Te faltan ${daily.length - dailyDone}`}</span></p>
            </div>
          ) : null}
          {morning.length ? (
            <Link to={morningPath} className="btn primary wide start-day">
              Empezar el día<span className="block small">{morning.map((m) => m.name).join(' y ')}</span>
            </Link>
          ) : null}
          {/* Lo de la mañana ya va en el botón: aquí no se repite. */}
          <ul className="todo">{dueNow.filter((f) => !morning.some((m) => m.id === f.id)).map(item)}</ul>
          {later.length ? (
            <details className="later">
              <summary className="muted small">Más adelante esta semana o este mes ({later.length})</summary>
              <ul className="todo">{later.map(item)}</ul>
            </details>
          ) : null}
        </section>
      ) : entries.data ? (
        <section className="card">
          <p className="ok-line">{beforeStart ? `Nada pendiente hasta el ${startLabel}.` : 'Todo lo previsto está registrado.'}</p>
          {later.length ? (
            <details className="later">
              <summary className="muted small">{beforeStart ? `Registrar algo ya, si quieres (${later.length})` : `Más adelante esta semana o este mes (${later.length})`}</summary>
              <ul className="todo">{later.map(item)}</ul>
            </details>
          ) : null}
        </section>
      ) : null}

      {entries.error ? <p className="error">No se pudieron cargar los datos: {entries.error}</p> : null}

      <HydrationCard />
      <SkinCard />

      {entries.data && (tiles.length || weekSets !== null) ? (
        <section className="card" aria-label="Resumen">
          <h2>Resumen</h2>
          <div className="tiles">
            {tiles.map((t) => (
              <Link key={t.key} to={`/a/${t.area.slug}`} className="tile">
                <span className="tile-label"><Glyph value={t.area.icon} slug={t.area.slug} />{t.label}</span>
                <span className="tile-value">{formatValue(t.sum.field, t.sum.last!.value)}</span>
                <span className="muted small">{t.sum.avg7 !== null ? `media 7 d: ${formatStat(t.sum.field, t.sum.avg7)}` : 'sin media aún'}{t.sum.delta7 !== null && Math.abs(t.sum.delta7) >= 0.05 ? ` (${formatDelta(t.sum.field, t.sum.delta7)})` : ''}</span>
                <Sparkline series={t.sum.series} today={today} height={28} />
              </Link>
            ))}
            {weekSets !== null ? (
              <Link to="/a/entreno" className="tile">
                <span className="tile-label"><Icon name="dumbbell" />Series de pesas</span>
                <span className="tile-value">{weekSets}</span>
                <span className="muted small">esta semana</span>
              </Link>
            ) : null}
          </div>
        </section>
      ) : null}

      <SyncCard />

      <div className="shortcuts">
        <Link to="/cuerpo" className="shortcut"><Icon name="activity" /><span>Cuerpo y tendencias</span><Icon name="chevron-right" className="shortcut-go" /></Link>
        <Link to="/viaje" className="shortcut"><Icon name="plane" /><span>Me voy a España</span><Icon name="chevron-right" className="shortcut-go" /></Link>
      </div>
      {!areas.length && !s.loading ? (
        <p className="muted">No hay áreas activas. <Link to="/gestion">Crea la primera</Link>.</p>
      ) : null}
    </main>
  );
}

/** Tarjetas de todas las áreas con sus métricas y tendencias (página Áreas). */
export function AreaCards() {
  const { today, areas, forms, entries, summaries } = useSummaries();
  return (
    <>
      {entries.error ? <p className="error">No se pudieron cargar los datos: {entries.error}</p> : null}
      <div className="grid">
        {areas.map((a) => {
          const own = forms.filter((f) => f.area_id === a.id);
          return (
            <section className="card" key={a.id}>
              <div className="card-head">
                <h2 className="area-h"><Link to={`/a/${a.slug}`} className="area-title"><span className="icon"><Glyph value={a.icon} slug={a.slug} /></span>{a.name}</Link></h2>
              </div>
              {own.map((f) => {
                const sum = summaries.get(f.id);
                const done = sum?.status.done;
                return (
                  <div key={f.id} className="form-line">
                    <div className="form-line-head">
                      <span className={done === true ? 'dot ok' : done === false ? 'dot todo' : 'dot'} aria-hidden="true" />
                      <span className="grow">{f.name}</span>
                      <span className="muted small">{sum?.status.last ? `último ${sum.status.last.slice(5).split('-').reverse().join('/')}` : CADENCE_LABEL[f.cadence]}</span>
                      <Link to={`/a/${a.slug}/${f.slug}/nuevo`} className="btn small">Registrar</Link>
                    </div>
                    <div className="metrics">
                      {sum?.fields.map((x) => (
                        <div key={x.field.id} className="mtile">
                          <span className="muted small">{x.field.label}</span>
                          <span className="metric-value">{x.last ? formatValue(x.field, x.last.value) : '—'}</span>
                          <span className="muted small">
                            {x.avg7 !== null ? `media 7 d: ${formatStat(x.field, x.avg7)}${x.n7 < 4 ? ` (${x.n7} d)` : ''}` : 'sin datos esta semana'}
                            {x.delta7 !== null && Math.abs(x.delta7) >= 0.05 ? ` · ${formatDelta(x.field, x.delta7)}` : ''}
                          </span>
                          <Sparkline series={x.series} today={today} />
                        </div>
                      ))}
                    </div>
                  </div>
                );
              })}
              {!own.length ? <p className="muted small">Sin formularios. <Link to={`/gestion/${a.slug}`}>Añadir uno</Link></p> : null}
            </section>
          );
        })}
      </div>
    </>
  );
}
