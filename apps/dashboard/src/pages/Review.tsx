// Revisión semanal en una pantalla: lo que pasó esta semana en todas las áreas, sin comparar los días de
// viaje, y lo que choca en la semana que viene. Se abre cuando él quiere; no manda avisos.
import { addDays, formatDuration, formatNumber, localDate } from '@shared/stats.ts';
import { buildReview, reviewRange, type ReviewMetric } from '@shared/review.ts';
import { loadEntries, useAsync, useStructure } from '../data';
import { usePlans, usePlansFor } from '../plans';
import { Skeleton } from '../components/Skeleton';
import { Link } from '../router';
import { Glyph, Icon } from '../components/Icon';
import { SectionNav } from '../components/SectionNav';

const longDate = (d: string, opts: Intl.DateTimeFormatOptions) => new Date(`${d}T12:00:00Z`).toLocaleDateString('es-ES', { ...opts, timeZone: 'UTC' });

function show(m: ReviewMetric, v: number): string {
  return m.type === 'duration' ? formatDuration(v) : `${formatNumber(v, 1)}${m.unit ? ` ${m.unit}` : ''}`;
}

function change(m: ReviewMetric) {
  if (m.delta === null) return <span className="muted small">sin semana anterior para comparar</span>;
  if (Math.abs(m.delta) < 1e-9) return <span className="muted small">= semana anterior</span>;
  const abs = Math.abs(m.delta);
  const txt = m.type === 'duration' ? `${Math.round(abs)} min` : `${formatNumber(abs, 1)}${m.unit ? ` ${m.unit}` : ''}`;
  return <span className="muted small">{m.delta > 0 ? <Icon name="arrow-up-right" size={13} strokeWidth={2.4} /> : <Icon name="arrow-down-right" size={13} strokeWidth={2.4} />} {txt} vs. anterior</span>;
}

export function Review({ date }: { date?: string }) {
  const s = useStructure();
  const p = usePlans();
  const today = localDate(new Date(), s.timezone);
  // Lunes y martes, la semana que importa es la que acaba de cerrar.
  const dow = (new Date(`${today}T12:00:00Z`).getUTCDay() + 6) % 7;
  const { start, end, fetchFrom } = reviewRange(date ?? (dow < 2 ? addDays(today, -7) : today));
  const isCurrent = start === reviewRange(today).start;
  const active = s.forms.filter((f) => f.status === 'active');
  const entries = useAsync(() => loadEntries({ formIds: active.map((f) => f.id), from: fetchFrom, to: end }), [start, active.length], `revision:${start}:${today}`);
  const plans = usePlansFor(start);
  const review = entries.data ? buildReview({
    areas: s.areas, forms: s.forms, fields: s.fields, entries: entries.data, date: start, today,
    trips: p.trips, weeks: p.weeks, orders: p.orders, schedule: plans.schedule?.content ?? null, training: plans.training?.content ?? null,
  }) : null;

  return (
    <main>
      <SectionNav section="cuerpo" />
      <header className="page-head">
        <h1>Revisión semanal</h1>
        <div className="row gap week-nav">
          <Link to={`/revision/${addDays(start, -7)}`} className="btn small ghost" aria-label="Semana anterior"><Icon name="chevron-left" size={18} /></Link>
          <span className="grow center">{longDate(start, { day: 'numeric', month: 'short' })} – {longDate(end, { day: 'numeric', month: 'short', year: 'numeric' })}</span>
          {!isCurrent ? <Link to={`/revision/${addDays(start, 7)}`} className="btn small ghost" aria-label="Semana siguiente"><Icon name="chevron-right" size={18} /></Link> : <span className="btn small ghost disabled" aria-hidden="true"><Icon name="chevron-right" size={18} /></span>}
        </div>
      </header>
      {entries.error ? <p className="error">{entries.error}</p> : null}
      {!review ? (entries.loading ? <><Skeleton rows={5} /><Skeleton rows={3} /></> : null) : (
        <>
          {!review.has_data ? (
            <section className="card"><p>Todavía no hay registros en estas dos semanas. Los números aparecerán cuando empieces a registrar en el dashboard (desde el 4 de enero).</p></section>
          ) : null}

          {review.atypical.length ? (
            <section className="card" aria-label="Días atípicos">
              <h2>Días que no se comparan</h2>
              <p className="muted small">Quedan fuera de las medias de abajo para no mezclar semanas distintas.</p>
              <ul className="list">
                {review.atypical.map((a) => <li key={a.date}><span className="grow">{longDate(a.date, { weekday: 'short', day: 'numeric', month: 'short' })}</span><span className="muted small">{a.label}</span></li>)}
              </ul>
            </section>
          ) : null}

          {review.kcal_filter && review.has_data ? (
            <section className="card" aria-label="Ajuste de kcal">
              <h2 className="h-icon"><Icon name="target" />¿Cuenta para ajustar las kcal?</h2>
              {review.kcal_filter.lines.map((l, k) => k === 0 ? <p key={l}><strong>{l}</strong></p> : <p key={l} className="small">{l}</p>)}
              <p className="muted small">Filtro de nutrición (§3c): limpia con 12 de 14 comidas según el plan; las semanas atípicas no cuentan.</p>
            </section>
          ) : null}

          {review.sections.map((sec) => (sec.metrics.some((m) => m.avg !== null) || sec.lines.length) ? (
            <section className="card" key={sec.key} aria-label={sec.title}>
              <h2 className="h-icon"><Glyph value={sec.icon} slug={sec.key} />{sec.title}</h2>
              <ul className="list">
                {sec.metrics.filter((m) => m.avg !== null).map((m) => (
                  <li key={m.label}>
                    <span className="grow">{m.label}</span>
                    <strong>{show(m, m.avg!)}</strong>
                    {change(m)}
                  </li>
                ))}
              </ul>
              {sec.lines.map((l) => <p key={l} className="small">{l}</p>)}
            </section>
          ) : null)}

          {review.crosses.length ? (
            <section className="card" aria-label="Cruces">
              <h2 className="h-icon"><Icon name="link" />Cómo se cruzan</h2>
              {review.crosses.map((c) => <p key={c} className="small">{c}</p>)}
            </section>
          ) : null}

          <section className="card" aria-label="Semana que viene">
            <h2 className="h-icon"><Icon name="calendar-days" />Semana que viene</h2>
            {review.clashes.length ? (
              <ul className="list">
                {review.clashes.map((c) => <li key={c.text}><span className="grow">{c.text}</span>{c.kind === 'viaje' ? <Link to="/viaje" className="btn small">Viaje</Link> : c.kind === 'pedido' || c.kind === 'entrega' ? <Link to="/compra/pedidos" className="btn small">Pedidos</Link> : <Link to="/horario" className="btn small">Horario</Link>}</li>)}
              </ul>
            ) : <p className="muted small">Nada que choque con lo que hay planeado.</p>}
          </section>

          {review.review_form ? (
            <section className="card">
              <h2>Tu revisión</h2>
              <p className="small">{review.review_form.done ? 'Ya has guardado la revisión de esta semana.' : 'Aún no has guardado tu revisión de esta semana.'}</p>
              <Link to={`/a/${review.review_form.area}/${review.review_form.form}/nuevo`} className="btn small primary">{review.review_form.done ? 'Añadir otra' : 'Hacer mi revisión'}</Link>
            </section>
          ) : null}
          <p className="muted small">Son números de lo que registraste, no conclusiones. Pide a Claude "revisa mi semana" y los lee contigo.</p>
        </>
      )}
    </main>
  );
}
