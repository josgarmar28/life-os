// Cuerpo: el «qué está pasando» de todas las áreas en una pantalla, en fichas (bento) con tendencia.
// Solo muestra los campos marcados «en la vista general»; lo demás sigue en cada área.
import { useState } from 'react';
import { addDays, formatDelta, formatStat, formatValue, localDate, summarizeField, weekStart, type FieldSummary } from '@shared/stats.ts';
import type { Area, Form } from '@shared/model.ts';
import { loadEntries, useAsync, useStructure } from '../data';
import { Skeleton } from '../components/Skeleton';
import { SectionNav } from '../components/SectionNav';
import { AreaChart, MiniBars } from '../components/BentoCharts';
import { Glyph, Icon } from '../components/Icon';
import { Link } from '../router';

const RANGES: [number, string][] = [[7, '7 días'], [30, '30 días'], [90, '90 días']];
const MAX_DAYS = 90;

interface Metric { form: Form; sum: FieldSummary }

function MetricTile({ m, today, days, wide }: { m: Metric; today: string; days: number; wide: boolean }) {
  const { field, last, avg7, n7, delta7, series } = m.sum;
  const from = addDays(today, -(days - 1));
  const moved = delta7 !== null && (field.type === 'duration' ? Math.abs(delta7) >= 1 : Math.abs(delta7) >= 0.05);
  const bars = field.type === 'duration' && wide;
  return (
    <li className={wide ? 'metric-tile wide' : 'metric-tile'}>
      <span className="muted small metric-label">{field.label}</span>
      <span className="metric-big">{last ? formatValue(field, last.value) : '—'}</span>
      <span className="muted small">
        {avg7 !== null ? `media 7 d: ${formatStat(field, avg7)}${n7 < 4 ? ` (${n7} d)` : ''}` : 'sin datos esta semana'}
      </span>
      {moved ? <span className={delta7! > 0 ? 'delta up' : 'delta down'}><Icon name={delta7! > 0 ? 'arrow-up-right' : 'arrow-down-right'} size={14} strokeWidth={2.4} /> {formatDelta(field, delta7!)} vs. semana anterior</span> : null}
      <div className="metric-chart">
        {bars ? <MiniBars series={series} label={field.label} format={(v) => formatStat(field, v)} />
          : <AreaChart series={series} from={from} to={today} label={field.label} height={wide ? 72 : 52} />}
      </div>
    </li>
  );
}

export function Body() {
  const s = useStructure();
  const today = localDate(new Date(), s.timezone);
  const [days, setDays] = useState(30);
  const areas = s.areas.filter((a) => a.status === 'active');
  const forms = s.forms.filter((f) => f.status === 'active' && areas.some((a) => a.id === f.area_id));
  const formIds = forms.map((f) => f.id).join(',');
  const entries = useAsync(
    () => loadEntries({ formIds: forms.map((f) => f.id), from: addDays(today, -(MAX_DAYS - 1)), to: today }),
    [formIds, today],
    `cuerpo:${today}`,
  );
  const data = entries.data ?? [];

  const groups = areas.map((a: Area) => {
    const own = forms.filter((f) => f.area_id === a.id).sort((x, y) => x.sort_order - y.sort_order);
    const metrics: Metric[] = own.flatMap((f) => {
      const mine = data.filter((e) => e.form_id === f.id);
      return s.fields.filter((x) => x.form_id === f.id && x.on_overview && x.status === 'active')
        .sort((x, y) => x.sort_order - y.sort_order)
        .map((x) => ({ form: f, sum: summarizeField(x, mine, today, days) }));
    });
    return { area: a, forms: own, metrics };
  });

  // Series de pesas de esta semana (como en Hoy).
  const sesion = forms.find((f) => f.slug === 'sesion' && areas.find((a) => a.id === f.area_id)?.slug === 'entreno');
  const ws = weekStart(today);
  const weekSets = sesion ? data.filter((e) => e.form_id === sesion.id && e.local_date >= ws)
    .reduce((n, e) => n + (Array.isArray(e.data.series) ? e.data.series.length : 0), 0) : null;
  const weekSessions = sesion ? new Set(data.filter((e) => e.form_id === sesion.id && e.local_date >= ws).map((e) => e.local_date)).size : null;

  // Lo que más se mueve esta semana (cambio relativo de la media de 7 días).
  const moved = groups.flatMap((g) => g.metrics).filter((m) => m.sum.delta7 !== null && m.sum.avg7 !== null
    && (m.sum.field.type === 'duration' ? Math.abs(m.sum.delta7) >= 1 : Math.abs(m.sum.delta7) >= 0.05))
    .sort((a, b) => Math.abs(b.sum.delta7!) / Math.max(Math.abs(b.sum.avg7!), 1e-9) - Math.abs(a.sum.delta7!) / Math.max(Math.abs(a.sum.avg7!), 1e-9));
  const hasData = groups.some((g) => g.metrics.some((m) => m.sum.last));
  const headline = !hasData ? 'Registra unos días y aquí aparecen las tendencias.'
    : moved.length ? `${moved[0].sum.field.label}: ${formatDelta(moved[0].sum.field, moved[0].sum.delta7!)} esta semana.` : 'Sin cambios claros esta semana.';

  // Cobertura: días con registro de cada cuestionario diario en el periodo.
  const from = addDays(today, -(days - 1));
  const coverage = forms.filter((f) => f.cadence === 'daily').map((f) => ({
    form: f,
    area: areas.find((a) => a.id === f.area_id)!,
    n: new Set(data.filter((e) => e.form_id === f.id && e.local_date >= from).map((e) => e.local_date)).size,
  }));

  return (
    <main>
      <SectionNav section="cuerpo" />
      <header className="page-head">
        <span className="eyebrow">Últimos {days} días</span>
        <h1>Cuerpo</h1>
        <p className="muted">{headline}</p>
        {moved.length ? (
          <ul className="facts" aria-label="Cambios de la semana">
            {moved.slice(0, 4).map((m) => (
              <li key={m.sum.field.id} className="fact"><span className="fact-dot" aria-hidden="true" />{m.sum.field.label} <strong>{formatDelta(m.sum.field, m.sum.delta7!)}</strong></li>
            ))}
          </ul>
        ) : null}
      </header>

      <div className="subtabs" role="radiogroup" aria-label="Periodo">
        {RANGES.map(([d, label]) => (
          <button key={d} type="button" role="radio" aria-checked={days === d} className={days === d ? 'on' : ''} onClick={() => setDays(d)}>{label}</button>
        ))}
      </div>

      {entries.error ? <p className="error">No se pudieron cargar los datos: {entries.error}</p> : null}
      {!entries.data && entries.loading ? <><Skeleton rows={0} tiles={4} /><Skeleton rows={0} tiles={4} /></> : null}

      {entries.data ? groups.filter((g) => g.metrics.some((m) => m.sum.last) || (g.area.slug === 'entreno' && weekSets !== null)).map((g) => {
        const shown = g.metrics.filter((m) => m.sum.last);
        const idle = g.metrics.filter((m) => !m.sum.last);
        return (
          <section key={g.area.id} className="bento-group" aria-labelledby={`bg-${g.area.slug}`}>
            <div className="bento-head">
              <h2 id={`bg-${g.area.slug}`}><span className="icon"><Glyph value={g.area.icon} slug={g.area.slug} /></span>{g.area.name}</h2>
              <Link to={`/a/${g.area.slug}`} className="small more-link">Historial<Icon name="chevron-right" size={14} /></Link>
            </div>
            <ul className="bento">
              {shown.map((m, i) => <MetricTile key={m.sum.field.id} m={m} today={today} days={days} wide={i === 0} />)}
              {g.area.slug === 'entreno' && weekSets !== null ? (
                <li className="metric-tile">
                  <span className="muted small metric-label">Series de pesas</span>
                  <span className="metric-big">{weekSets}</span>
                  <span className="muted small">esta semana · {weekSessions} {weekSessions === 1 ? 'sesión' : 'sesiones'}</span>
                </li>
              ) : null}
            </ul>
            {idle.length ? <p className="muted small idle-line">Sin datos aún: {idle.map((m) => m.sum.field.label).join(', ')}.</p> : null}
          </section>
        );
      }) : null}

      {entries.data && groups.some((g) => !g.metrics.some((m) => m.sum.last) && !(g.area.slug === 'entreno' && weekSets !== null)) ? (
        <section className="card" aria-labelledby="idle-h">
          <h2 id="idle-h">Áreas sin datos todavía</h2>
          <div className="chips">
            {groups.filter((g) => !g.metrics.some((m) => m.sum.last) && !(g.area.slug === 'entreno' && weekSets !== null)).map((g) => (
              <Link key={g.area.id} to={`/a/${g.area.slug}`} className="chip chip-icon"><Glyph value={g.area.icon} slug={g.area.slug} />{g.area.name}</Link>
            ))}
          </div>
        </section>
      ) : null}

      {entries.data && coverage.length ? (
        <section className="card" aria-labelledby="cov-h">
          <h2 id="cov-h">Cobertura de registros</h2>
          <p className="muted small">Días con registro en los últimos {days}: lo que no se anota no se puede analizar.</p>
          <ul className="coverage">
            {coverage.map((c) => (
              <li key={c.form.id}>
                <Link to={`/a/${c.area.slug}`} className="cov-row">
                  <span className="cov-name"><Glyph value={c.area.icon} slug={c.area.slug} />{c.form.name}</span>
                  <span className="cov-bar" role="img" aria-label={`${c.n} de ${days} días`}><span style={{ width: `${Math.min(100, (100 * c.n) / days)}%` }} /></span>
                  <span className="muted small cov-n">{c.n}/{days}</span>
                </Link>
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      {!areas.length && !s.loading ? <p className="muted">No hay áreas activas. <Link to="/gestion">Crea la primera</Link>.</p> : null}
    </main>
  );
}
