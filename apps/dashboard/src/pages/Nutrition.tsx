// Nutrición: el menú de la semana, el peso y las medidas en una sola página (y, aparte, los registros).
// Lo que ya existía no se duplica: el historial y las gráficas de cada cuestionario siguen en AreaPage
// («Registros»), las fichas de tendencia generales en Cuerpo, y el menú de cada día en el Horario.
import { useMemo, useState } from 'react';
import { addDays, fieldSeries, localDate, weekStart, type Point } from '@shared/stats.ts';
import type { Entry } from '@shared/model.ts';
import { isoWeekday, planFor, WEEKDAYS, WEEKDAY_NAME, WEEKDAY_SHORT, weekSettings, type MealsPlan, type Weekday } from '@shared/plans.ts';
import { loadEntries, useAsync, useStructure } from '../data';
import { shortDate, usePlans, usePlansFor } from '../plans';
import { Link } from '../router';
import { Skeleton } from '../components/Skeleton';
import { Empty } from '../components/Empty';
import { Icon } from '../components/Icon';
import { TrendChart } from '../components/TrendChart';
import { AreaPage } from './AreaPage';
import {
  BODY_AREA, fmtInt, fmtKg, fmtSigned, loggedDay, measureRows, NUTRITION_AREA, NUTRITION_DAY_FORM, shortDay, slotLabel, TAPE_FORM,
  weeklyRows, weekMenu, WEIGHT_FORM, weightSummary, type MeasureRow, type MenuDay,
} from '../nutrition';
import '../nutrition.css';

const DATE = /^\d{4}-\d{2}-\d{2}$/;

/** ¿Es una ruta de esta página? (Las de formularios, /a/nutricion/dia/nuevo, las sigue llevando EntryForm.) */
export function isNutritionPath(path: string): boolean {
  if (path === '/a/nutricion' || path === '/a/nutricion/menu' || path === '/a/nutricion/peso' || path === '/a/nutricion/registros') return true;
  const m = /^\/a\/nutricion\/menu\/(.+)$/.exec(path);
  return Boolean(m && DATE.test(m[1]));
}

export function Nutrition({ path }: { path: string }) {
  if (path === '/a/nutricion/registros') return <><NutritionNav active="registros" /><AreaPage key={path} slug={NUTRITION_AREA} /></>;
  if (path === '/a/nutricion/peso') return <Body />;
  const m = /^\/a\/nutricion\/menu\/(.+)$/.exec(path);
  return <Menu key={path} date={m?.[1]} />;
}

type Tab = 'menu' | 'peso' | 'registros';
const TABS: [Tab, string, string][] = [['menu', 'Menú', '/a/nutricion'], ['peso', 'Peso y medidas', '/a/nutricion/peso'], ['registros', 'Registros', '/a/nutricion/registros']];

export function NutritionNav({ active }: { active: Tab }) {
  return (
    <nav className="section-nav" aria-label="Nutrición">
      {TABS.map(([tab, label, to]) => (
        <Link key={tab} to={to} className={tab === active ? 'on' : ''} aria-current={tab === active ? 'page' : undefined}>{label}</Link>
      ))}
    </nav>
  );
}

/** Formulario activo de un área (por slug), o null. */
function useForm(areaSlug: string, formSlug: string) {
  const s = useStructure();
  const area = s.areas.find((a) => a.slug === areaSlug && a.status === 'active');
  const form = s.forms.find((f) => f.area_id === area?.id && f.slug === formSlug && f.status === 'active') ?? null;
  return { s, area, form, fields: form ? s.fields.filter((x) => x.form_id === form.id && x.status === 'active') : [] };
}

// ---------------------------------------------------------------------------
// Menú de la semana
// ---------------------------------------------------------------------------

function Menu({ date: initial }: { date?: string }) {
  const { s, form: dayForm } = useForm(NUTRITION_AREA, NUTRITION_DAY_FORM);
  const p = usePlans();
  const today = localDate(new Date(), s.timezone);
  const date = initial ?? today;
  const ws = weekStart(date);
  const plansAt = usePlansFor(date);
  const planAt = (d: string) => planFor<MealsPlan>(p.plans, 'meals', d);
  const week = useMemo(() => weekMenu((d) => planFor<MealsPlan>(p.plans, 'meals', d)?.content ?? null, ws), [p.plans, ws]);
  const logged = useAsync(
    () => (dayForm ? loadEntries({ formIds: [dayForm.id], from: ws, to: addDays(ws, 6) }) : Promise.resolve([] as Entry[])),
    [dayForm?.id, ws],
    dayForm ? `nut-dia:${dayForm.id}:${ws}` : undefined,
  );
  const day = week.days[isoWeekday(date) - 1];
  const settings = weekSettings(p.weeks, plansAt.schedule?.content ?? null, ws);
  const away = settings.away.includes(isoWeekday(date));
  const dayPlan = planAt(date);
  const hasMenu = week.days.some(Boolean);
  const dayLogged = loggedDay(logged.data ?? [], date);

  return (
    <main className="nut">
      <NutritionNav active="menu" />
      <header className="page-head">
        <span className="eyebrow">Semana del {shortDay(ws)} al {shortDay(addDays(ws, 6))}</span>
        <h1>Nutrición</h1>
        {dayPlan ? <p className="muted">{dayPlan.row.name}</p> : null}
        <div className="row gap week-nav">
          <Link to={`/a/nutricion/menu/${addDays(ws, -7)}`} className="btn small ghost" aria-label="Semana anterior"><Icon name="chevron-left" size={18} /></Link>
          <span className="grow center">{ws === weekStart(today) ? 'Esta semana' : `${shortDate(ws, { day: 'numeric', month: 'short' })} – ${shortDate(addDays(ws, 6), { day: 'numeric', month: 'short' })}`}</span>
          <Link to={`/a/nutricion/menu/${addDays(ws, 7)}`} className="btn small ghost" aria-label="Semana siguiente"><Icon name="chevron-right" size={18} /></Link>
        </div>
      </header>

      {!hasMenu && !p.loading ? (
        <Empty icon="salad" title="Aún no hay menú para esta semana.">
          <p>Importa el menú en Ajustes › Planes o pídeselo a Claude.</p>
          <Link to="/ajustes" className="btn">Ir a Ajustes</Link>
        </Empty>
      ) : (
        <>
          <nav className="day-chips" aria-label="Día">
            {WEEKDAYS.map((wd) => {
              const d = addDays(ws, wd - 1);
              return (
                <Link key={wd} to={`/a/nutricion/menu/${d}`} className={d === date ? 'day-chip on' : d === today ? 'day-chip today' : 'day-chip'}
                  aria-current={d === date ? 'date' : undefined} aria-label={WEEKDAY_NAME[wd]}>
                  <span>{WEEKDAY_SHORT[wd]}</span><small>{d.slice(8)}</small>
                </Link>
              );
            })}
          </nav>
          {dayPlan?.preview ? <p className="banner">Vista previa: este menú empieza el {shortDate(dayPlan.row.valid_from, { day: 'numeric', month: 'long' })}.</p> : null}
          <DayCard day={day} date={date} away={away} logged={dayLogged} loggedLoading={logged.loading && !logged.data} />
          <WeekTable week={week} today={today} date={date} logged={logged.data ?? []} />
        </>
      )}
      <p className="muted small nut-foot">
        Las kcal y la proteína del menú son las del plan; lo que ves como «registrado» es lo que anotas tú en Registros (estimación).
        {' '}<Link to="/compra" className="link">Ver la compra</Link>
      </p>
    </main>
  );
}

function DayCard({ day, date, away, logged, loggedLoading }: { day: MenuDay | null; date: string; away: boolean; logged: ReturnType<typeof loggedDay>; loggedLoading: boolean }) {
  const title = `${WEEKDAY_NAME[isoWeekday(date)]} ${Number(date.slice(8))}`;
  if (!day) {
    return (
      <section className="card" aria-labelledby="nut-day-h">
        <h2 id="nut-day-h" className="cap">{title}</h2>
        <p className="muted">El menú no tiene este día.</p>
      </section>
    );
  }
  const kind = day.kind === 'pesas' ? 'día de pesas' : day.kind === 'cardio' ? 'día de cardio' : day.kind === 'descanso' ? 'descanso' : null;
  return (
    <section className="card" aria-labelledby="nut-day-h">
      <div className="card-head">
        <h2 id="nut-day-h" className="cap">{title}{kind ? <span className="muted small"> · {kind}</span> : null}</h2>
        <Link to={`/horario/${date}`} className="small more-link">Horario<Icon name="chevron-right" size={14} /></Link>
      </div>
      {away ? <p className="muted small nut-away">Fuera de casa este día: el menú es la referencia, no la despensa.</p> : null}
      <ol className="nut-meals">
        {day.meals.map((m) => (
          <li key={m.slot}>
            <details>
              <summary>
                <span className="nut-slot">{slotLabel(m.slot)}{m.time ? <small>{m.time}</small> : null}</span>
                <span className="nut-name">{m.name}
                  {m.kcal !== null ? <small className="muted nut-macros">{fmtInt(m.kcal)} kcal{m.protein !== null ? ` · ${fmtInt(m.protein)} g de proteína` : ''}</small> : null}
                </span>
              </summary>
              {m.ingredients.length ? (
                <ul className="list compact">
                  {m.ingredients.map((g) => <li key={g.name}><span className="grow">{g.name}</span><span className="muted">{g.amount.toLocaleString('es-ES')} {g.unit}</span></li>)}
                </ul>
              ) : <p className="muted small">Sin ingredientes en el plan.</p>}
              {m.recipeNotes ? <p className="muted small">{m.recipeNotes}</p> : null}
              {m.note ? <p className="muted small">{m.note}</p> : null}
            </details>
          </li>
        ))}
      </ol>
      <dl className="nut-totals">
        <div><dt>{day.missing.length ? 'Comidas con dato en el plan' : 'Según el menú'}</dt><dd>{day.kcal ? `${fmtInt(day.kcal)} kcal · ${fmtInt(day.protein)} g de proteína` : 'el plan no trae kcal'}</dd></div>
        <div><dt>Registrado</dt><dd>{loggedLoading ? '…' : logged && (logged.kcal !== null || logged.protein !== null)
          ? `${logged.kcal !== null ? `${fmtInt(logged.kcal)} kcal` : '— kcal'} · ${logged.protein !== null ? `${fmtInt(logged.protein)} g` : '— g'}${logged.followed ? ` · menú: ${logged.followed}` : ''}`
          : 'sin registro este día'}</dd></div>
      </dl>
      {day.missing.length ? <p className="muted small">Sin kcal o proteína en el plan (no suman): {day.missing.join(', ').toLowerCase()}.</p> : null}
    </section>
  );
}

function WeekTable({ week, today, date, logged }: { week: ReturnType<typeof weekMenu>; today: string; date: string; logged: Entry[] }) {
  const short = (n: string) => n.replace(/^R\d+\s+/, '');
  const code = (n: string) => /^R\d+(?=\s)/.exec(n)?.[0] ?? n;
  const partial = week.days.some((d) => d?.missing.length);
  const any = week.days.some(Boolean);
  if (!any) return null;
  return (
    <section className="card" aria-labelledby="nut-week-h">
      <h2 id="nut-week-h">Toda la semana</h2>
      {week.constant.length ? (
        <p className="muted small">Siempre lo mismo (los días que toca): {week.constant.map((c) => `${slotLabel(c.slot).toLowerCase()} (${short(c.name)})`).join(', ')}.</p>
      ) : null}
      <div className="nut-scroll">
        <table className="nut-table">
          <thead>
            <tr>
              <th scope="col">Día</th>
              {week.varying.map((slot) => <th key={slot} scope="col">{slotLabel(slot)}</th>)}
              <th scope="col" className="num">kcal{partial ? '*' : ''}</th>
              <th scope="col" className="num">Prot.{partial ? '*' : ''}</th>
              <th scope="col" className="num">Reg.</th>
            </tr>
          </thead>
          <tbody>
            {week.days.map((d, i) => {
              const dd = addDays(weekStart(date), i);
              const l = loggedDay(logged, dd);
              return (
                <tr key={dd} className={dd === date ? 'on' : dd === today ? 'today' : ''}>
                  <th scope="row"><Link to={`/a/nutricion/menu/${dd}`}>{WEEKDAY_SHORT[(i + 1) as Weekday]} {Number(dd.slice(8))}</Link></th>
                  {week.varying.map((slot) => <td key={slot}>{d ? code(d.meals.find((m) => m.slot === slot)?.name ?? '—') : '—'}</td>)}
                  <td className="num">{d?.kcal ? fmtInt(d.kcal) : '—'}</td>
                  <td className="num">{d?.protein ? fmtInt(d.protein) : '—'}</td>
                  <td className="num">{l?.kcal != null ? fmtInt(l.kcal) : '—'}</td>
                </tr>
              );
            })}
          </tbody>
        </table>
      </div>
      <p className="muted small">Las comidas con código (R1, R2…) son las recetas de la lista. «Reg.» = kcal que anotaste ese día.{partial ? ' * Suma solo las comidas que traen kcal en el plan.' : ''}</p>
    </section>
  );
}

// ---------------------------------------------------------------------------
// Peso y medidas
// ---------------------------------------------------------------------------

const RANGES: [number, string][] = [[30, '30 días'], [90, '90 días'], [365, '1 año']];

function Body() {
  const { s, form: weightForm } = useForm(BODY_AREA, WEIGHT_FORM);
  const { form: tapeForm, fields: tapeFields } = useForm(BODY_AREA, TAPE_FORM);
  const { form: dayForm } = useForm(NUTRITION_AREA, NUTRITION_DAY_FORM);
  const today = localDate(new Date(), s.timezone);
  const [days, setDays] = useState(90);
  const from = addDays(today, -(days - 1));
  // Las semanas de la tabla llegan hasta 8 atrás aunque el periodo de la gráfica sea más corto.
  const loadFrom = addDays(today, -Math.max(days - 1, 8 * 7 + 7));
  const load = (form: { id: string } | null, fromDate?: string) => (form ? loadEntries({ formIds: [form.id], from: fromDate, to: today }) : Promise.resolve([] as Entry[]));
  const weightEntries = useAsync(() => load(weightForm, loadFrom), [weightForm?.id, loadFrom, today], weightForm ? `nut-peso:${weightForm.id}:${loadFrom}:${today}` : undefined);
  const dayEntries = useAsync(() => load(dayForm, loadFrom), [dayForm?.id, loadFrom, today], dayForm ? `nut-kcal:${dayForm.id}:${loadFrom}:${today}` : undefined);
  const tapeEntries = useAsync(() => load(tapeForm), [tapeForm?.id, today], tapeForm ? `nut-cinta:${tapeForm.id}:${today}` : undefined);

  const weightSeriesAll = useMemo(() => fieldSeries({ key: 'peso', type: 'number' }, weightEntries.data ?? [], undefined, today), [weightEntries.data, today]);
  const weightSeries = weightSeriesAll.filter((pt) => pt.date >= from);
  const sum = useMemo(() => weightSummary(weightSeriesAll, today), [weightSeriesAll, today]);
  const kcalSeries: Point[] = useMemo(() => fieldSeries({ key: 'kcal', type: 'integer' }, dayEntries.data ?? [], undefined, today), [dayEntries.data, today]);
  const proteinSeries: Point[] = useMemo(() => fieldSeries({ key: 'proteina', type: 'number' }, dayEntries.data ?? [], undefined, today), [dayEntries.data, today]);
  const rows = useMemo(() => weeklyRows(weightSeriesAll, kcalSeries, proteinSeries, today, 8), [weightSeriesAll, kcalSeries, proteinSeries, today]);
  const measures = useMemo(() => measureRows(tapeFields, tapeEntries.data ?? [], today), [tapeFields, tapeEntries.data, today]);
  const loading = (!weightEntries.data && weightEntries.loading) || (!tapeEntries.data && tapeEntries.loading);
  const error = weightEntries.error ?? tapeEntries.error ?? dayEntries.error;

  return (
    <main className="nut">
      <NutritionNav active="peso" />
      <header className="page-head">
        <span className="eyebrow">Últimos {days} días</span>
        <h1>Nutrición</h1>
        <p className="muted">Peso y medidas: se decide con la media de 7 días y con varias semanas, no con un día.</p>
      </header>
      <div className="subtabs" role="radiogroup" aria-label="Periodo">
        {RANGES.map(([d, label]) => (
          <button key={d} type="button" role="radio" aria-checked={days === d} className={days === d ? 'on' : ''} onClick={() => setDays(d)}>{label}</button>
        ))}
      </div>
      {error ? <p className="error">No se pudieron cargar los datos: {error}</p> : null}
      {loading ? <Skeleton rows={3} /> : null}

      {!loading ? (
        <>
          <WeightCard sum={sum} series={weightSeries} from={from} today={today} hasForm={Boolean(weightForm)} />
          <WeeksCard rows={rows} />
          <MeasuresCard rows={measures} today={today} hasForm={Boolean(tapeForm)} />
        </>
      ) : null}
    </main>
  );
}

function WeightCard({ sum, series, from, today, hasForm }: { sum: ReturnType<typeof weightSummary>; series: Point[]; from: string; today: string; hasForm: boolean }) {
  return (
    <section className="card" aria-labelledby="nut-peso-h">
      <div className="card-head">
        <h2 id="nut-peso-h">Peso</h2>
        {hasForm ? <Link to="/a/cuerpo/peso/nuevo" className="btn small primary">Registrar</Link> : null}
      </div>
      {!sum.last ? (
        <p className="muted">Aún no hay pesos. Regístralo cada mañana, en ayunas y tras ir al baño: con 4 días en una semana ya sale la media.</p>
      ) : (
        <>
          <dl className="nut-stats">
            <div><dt>Media 7 días</dt><dd>{sum.avg7 !== null ? fmtKg(sum.avg7) : '—'}<small>{sum.avg7 !== null ? `${sum.n7} ${sum.n7 === 1 ? 'día' : 'días'} con dato` : 'sin pesos esta semana'}</small></dd></div>
            <div><dt>Vs. semana anterior</dt><dd>{sum.delta !== null ? fmtSigned(sum.delta, 2, 'kg') : '—'}<small>{sum.avgPrev7 !== null ? `antes ${fmtKg(sum.avgPrev7)}` : 'falta la semana anterior'}</small></dd></div>
            <div><dt>Ritmo (4 semanas)</dt><dd>{sum.ratePerWeek !== null ? `${fmtSigned(sum.ratePerWeek, 2, 'kg')}/sem` : '—'}<small>{sum.ratePct !== null ? `${fmtSigned(sum.ratePct, 2)} % del peso por semana` : 'hacen falta ≥ 6 pesos en 2 semanas'}</small></dd></div>
            <div><dt>Último peso</dt><dd>{fmtKg(sum.last.value)}<small>{shortDay(sum.last.date)}</small></dd></div>
          </dl>
          {series.length >= 2 ? (
            <figure className="trend-block">
              <figcaption className="muted small">Peso diario y media de 7 días (kg)</figcaption>
              <TrendChart series={series} from={from} to={today} label="Peso" format={(v) => v.toLocaleString('es-ES', { maximumFractionDigits: 1 })} />
              <p className="muted small legend"><span className="legend-dot" /> cada día · <span className="legend-line" /> media de 7 días</p>
            </figure>
          ) : <p className="muted small">Con dos pesos o más aparece la gráfica.</p>}
        </>
      )}
    </section>
  );
}

function WeeksCard({ rows: all }: { rows: ReturnType<typeof weeklyRows> }) {
  const used = (r: (typeof all)[number]) => r.weight !== null || r.kcal !== null || r.protein !== null;
  const last = all.map(used).lastIndexOf(true);
  const rows = all.slice(0, Math.max(last + 1, 0));
  const any = rows.length > 0;
  return (
    <section className="card" aria-labelledby="nut-weeks-h">
      <h2 id="nut-weeks-h">Semana a semana</h2>
      {!any ? <p className="muted">Cuando haya pesos y kcal anotadas, aquí ves cada semana junta: qué pasó con el peso y con lo que comiste.</p> : (
        <>
          <div className="nut-scroll">
            <table className="nut-table">
              <thead>
                <tr><th scope="col">Semana</th><th scope="col" className="num">Peso medio</th><th scope="col" className="num">Cambio</th><th scope="col" className="num">kcal</th><th scope="col" className="num">Prot.</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.start} className={r.current ? 'today' : ''}>
                    <th scope="row">{shortDay(r.start)}{r.current ? <small> (en curso)</small> : null}</th>
                    <td className="num">{r.weight !== null ? <>{fmtKg(r.weight)}<small>{r.weightDays} d</small></> : '—'}</td>
                    <td className="num">{r.weightDelta !== null ? fmtSigned(r.weightDelta, 2) : '—'}</td>
                    <td className="num">{r.kcal !== null ? <>{fmtInt(r.kcal)}<small>{r.kcalDays} d</small></> : '—'}</td>
                    <td className="num">{r.protein !== null ? <>{fmtInt(r.protein)}<small>{r.proteinDays} d</small></> : '—'}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          <p className="muted small">Cada semana es de lunes a domingo; «d» = días con dato. Las kcal y la proteína son estimaciones tuyas. Una media con 3 días o menos es orientativa.</p>
        </>
      )}
    </section>
  );
}

function MeasuresCard({ rows, today, hasForm }: { rows: MeasureRow[]; today: string; hasForm: boolean }) {
  return (
    <section className="card" aria-labelledby="nut-med-h">
      <div className="card-head">
        <h2 id="nut-med-h">Medidas con cinta</h2>
        {hasForm ? <Link to="/a/cuerpo/cinta/nuevo" className="btn small primary">Registrar</Link> : null}
      </div>
      {!rows.length ? (
        <p className="muted">Aún no hay medidas. Mismo día y condiciones cada vez, media de dos mediciones por punto. Las fotos no van al dashboard.</p>
      ) : (
        <>
          <div className="nut-scroll">
            <table className="nut-table">
              <thead>
                <tr><th scope="col">Punto</th><th scope="col" className="num">Última</th><th scope="col" className="num">vs. ant.</th><th scope="col" className="num">vs. inicio</th></tr>
              </thead>
              <tbody>
                {rows.map((r) => {
                  const u = r.field.unit;
                  return (
                    <tr key={r.field.id}>
                      <th scope="row">{r.field.label}</th>
                      <td className="num">{r.last!.value.toLocaleString('es-ES', { maximumFractionDigits: 1 })}{u ? ` ${u}` : ''}<small>{shortDay(r.last!.date)}</small></td>
                      <td className="num">{r.deltaPrev !== null ? fmtSigned(r.deltaPrev, 1) : '—'}</td>
                      <td className="num">{r.deltaFirst !== null ? fmtSigned(r.deltaFirst, 1) : '—'}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
          {rows.filter((r) => r.series.length >= 2).slice(0, 12).map((r) => (
            <details key={r.field.id} className="more nut-measure">
              <summary>{r.field.label}: evolución ({r.series.length} mediciones)</summary>
              <TrendChart series={r.series} from={r.series[0].date} to={today > r.series[r.series.length - 1].date ? r.series[r.series.length - 1].date : today}
                label={r.field.label} format={(v) => v.toLocaleString('es-ES', { maximumFractionDigits: 1 })} />
            </details>
          ))}
          <p className="muted small">Una diferencia pequeña puede ser ruido de la medición: mira la tendencia de varias semanas.</p>
        </>
      )}
      <Link to="/a/cuerpo" className="link small">Historial completo en Cuerpo</Link>
    </section>
  );
}
