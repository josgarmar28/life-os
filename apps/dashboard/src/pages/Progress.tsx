// Entreno › Progreso: cómo evolucionan las sesiones (volumen y series por semana), cada ejercicio a lo largo del
// tiempo, el reparto por músculo frente al plan y la comparación de dos entrenos. Un gimnasio cada vez: las
// cargas de Elevate y de La Zona no se mezclan. Todo sale de las series registradas; el 1RM es una estimación.
import { useMemo, useState } from 'react';
import { addDays, formatNumber, localDate, weekStart } from '@shared/stats.ts';
import { gymForDate, HOME_GYM, trainingGyms, type TrainingPlan } from '@shared/plans.ts';
import { loadEntries, useAsync, useStructure } from '../data';
import { usePlans, shortDate } from '../plans';
import { Skeleton } from '../components/Skeleton';
import { SectionNav } from '../components/SectionNav';
import { Empty } from '../components/Empty';
import { Icon } from '../components/Icon';
import { TrendChart } from '../components/TrendChart';
import { Link } from '../router';
import {
  compareSessions, defaultPair, exposures, lineOptions, metricSeries, parseSessions, perWeek, personalBest, sessionSets,
  sessionVolume, setsPerMuscle, type ExposureRow, type Metric, type Session, type SetLog,
} from '../progress';

const RANGES: [number, string][] = [[28, '4 semanas'], [84, '12 semanas'], [364, '1 año']];
const METRICS: [Metric, string][] = [['e1rm', '1RM estimado'], ['kg', 'Carga máxima'], ['volume', 'Volumen']];

const kg = (v: number) => formatNumber(v, 1);
const int = (v: number) => Math.round(v).toLocaleString('es-ES');
const signed = (v: number, d = 0) => `${v > 0 ? '+' : v < 0 ? '−' : ''}${formatNumber(Math.abs(v), d)}`;

/** "70 kg × 10, 9, 9 · RIR 2-1-1" o, si la carga cambia, "70×10 · 72,5×8". */
export function setsText(sets: SetLog[]): string {
  const loads = sets.map((s) => s.kg);
  const same = loads.every((l) => l === loads[0]);
  let text = same
    ? `${loads[0] !== null ? `${kg(loads[0])} kg × ` : ''}${sets.map((s) => s.reps ?? '–').join(', ')}`
    : sets.map((s) => `${s.kg !== null ? kg(s.kg) : '–'}×${s.reps ?? '–'}`).join(' · ');
  if (sets.some((s) => s.rir !== null)) text += ` · RIR ${sets.map((s) => s.rir ?? '–').join('-')}`;
  return text;
}

const shortDay = (d: string) => shortDate(d, { day: 'numeric', month: 'short' });

export function Progress() {
  const s = useStructure();
  const p = usePlans();
  const today = localDate(new Date(), s.timezone);
  const area = s.areas.find((a) => a.slug === 'entreno');
  const form = s.forms.find((f) => f.area_id === area?.id && f.slug === 'sesion');

  const entries = useAsync(
    () => loadEntries({ formIds: form ? [form.id] : [], from: addDays(today, -364), to: today }),
    [form?.id, today],
    `progreso:${form?.id}:${today}`,
  );
  const all = useMemo(() => parseSessions(entries.data ?? []), [entries.data]);

  const gyms = useMemo(() => trainingGyms(p.plans, today), [p.plans, today]);
  const dayGym = gymForDate(p.periods, today);
  const [chosen, setChosen] = useState<string | null>(null);
  const withData = new Set(all.map((x) => x.gym));
  const gymList = gyms.length ? gyms : [{ gym: HOME_GYM, label: 'Elevate', mode: 'progresion' as const, plan: null }];
  const gym = chosen ?? (gymList.some((g) => g.gym === dayGym) ? dayGym : gymList[0].gym);
  const current = gymList.find((g) => g.gym === gym) ?? gymList[0];
  const plan: TrainingPlan | null = current.plan?.content ?? null;

  const [days, setDays] = useState(84);
  const from = addDays(today, -(days - 1));
  const mine = useMemo(() => all.filter((x) => x.gym === gym), [all, gym]);
  const inRange = useMemo(() => mine.filter((x) => x.date >= from && x.date <= today), [mine, from, today]);

  const head = (
    <>
      <SectionNav section="entreno" />
      <header className="page-head">
        <h1>Entreno</h1>
        <p className="muted">Progreso: qué mejora, en qué ejercicios y cómo se reparte el trabajo.</p>
      </header>
    </>
  );

  if (!form) return <main>{head}<p className="error">Falta el cuestionario Entrenamiento › Sesión de pesas.</p></main>;
  if (!entries.data && entries.loading) return <main>{head}<Skeleton rows={4} /></main>;

  if (!all.length) {
    return (
      <main>
        {head}
        <Empty icon="trending-up" title="Aún no hay sesiones registradas.">
          <p>Las gráficas aparecen solas según termines entrenos en el modo entreno (el registro empieza el 4 de enero). Con dos sesiones ya se compara; con tres o cuatro se ve la tendencia.</p>
          <Link to="/entreno" className="btn primary">Ir al entreno de hoy</Link>
        </Empty>
      </main>
    );
  }

  return (
    <main>
      {head}
      {gymList.length > 1 ? (
        <div className="chips" role="radiogroup" aria-label="Gimnasio">
          {gymList.map((g) => (
            <button key={g.gym} type="button" role="radio" aria-checked={g.gym === gym} className={g.gym === gym ? 'chip on' : 'chip'}
              onClick={() => setChosen(g.gym)}>{g.label}{withData.has(g.gym) ? '' : ' · sin datos'}</button>
          ))}
        </div>
      ) : null}
      <div className="subtabs" role="radiogroup" aria-label="Periodo">
        {RANGES.map(([d, label]) => (
          <button key={d} type="button" role="radio" aria-checked={days === d} className={days === d ? 'on' : ''} onClick={() => setDays(d)}>{label}</button>
        ))}
      </div>
      {current.mode === 'mantenimiento' ? <p className="muted small">{current.label} está en mantenimiento: misma carga que la última vez y RIR 1-2; su progreso va aparte del de casa y no decide escalones.</p> : null}
      {!mine.length ? (
        <Empty icon="dumbbell" title={`Sin sesiones en ${current.label}.`}><p>Cuando entrenes allí aparecerán aquí, separadas de las de los otros gimnasios.</p></Empty>
      ) : (
        <>
          <Overview sessions={inRange} from={from} to={today} />
          <Muscles sessions={inRange} plan={plan} from={from} to={today} />
          <OneLine sessions={inRange} all={mine} plan={plan} />
          <Compare sessions={mine} />
        </>
      )}
    </main>
  );
}

function Overview({ sessions, from, to: end }: { sessions: Session[]; from: string; to: string }) {
  const sets = sessions.reduce((a, x) => a + sessionSets(x), 0);
  const volume = sessions.reduce((a, x) => a + sessionVolume(x), 0);
  const perSession = perWeek(sessions, from, end, () => 1);
  const weeklySets = perWeek(sessions, from, end, sessionSets);
  const weeklyVol = perWeek(sessions, from, end, sessionVolume);
  const weeks = Math.max(1, perSession.length);
  return (
    <section className="card">
      <h2 className="h-icon"><Icon name="trending-up" />Resumen del periodo</h2>
      <div className="tiles summary-tiles">
        <div className="tile"><span className="tile-label">Sesiones</span><span className="tile-value">{sessions.length}</span><span className="muted small">{formatNumber(sessions.length / weeks, 1)} por semana</span></div>
        <div className="tile"><span className="tile-label">Series</span><span className="tile-value">{int(sets)}</span><span className="muted small">{int(sets / weeks)} por semana</span></div>
        <div className="tile"><span className="tile-label">Volumen</span><span className="tile-value">{int(volume / 1000)}<small> t</small></span><span className="muted small">kg × repeticiones</span></div>
      </div>
      {sessions.length ? (
        <div className="trends">
          <figure className="trend-block">
            <figcaption className="muted small">Series por semana</figcaption>
            <TrendChart series={weeklySets} from={weekStart(from)} to={end} label="Series por semana" format={(v) => String(Math.round(v))} bars />
          </figure>
          <figure className="trend-block">
            <figcaption className="muted small">Volumen por semana (kg movidos: carga × repeticiones)</figcaption>
            <TrendChart series={weeklyVol} from={weekStart(from)} to={end} label="Volumen por semana" format={(v) => int(v)} bars />
          </figure>
          <p className="muted small">La semana en curso sale incompleta hasta que termine.</p>
        </div>
      ) : <p className="muted small">Sin sesiones en este periodo.</p>}
    </section>
  );
}

function Muscles({ sessions, plan, from, to: end }: { sessions: Session[]; plan: TrainingPlan | null; from: string; to: string }) {
  const rows = useMemo(() => setsPerMuscle(sessions, plan, from, end), [sessions, plan, from, end]);
  if (!rows.length) return null;
  const max = Math.max(...rows.map((r) => Math.max(r.avg, r.planned)), 1);
  return (
    <section className="card">
      <h2>Series por músculo</h2>
      <p className="muted small">Media por semana de las semanas con entreno, frente a lo que pide la rutina. Cada serie cuenta para el primer músculo que nombra el plan.</p>
      <ul className="list muscle-list">
        {rows.map((r) => {
          const ratio = r.planned ? r.avg / r.planned : 1;
          return (
            <li key={r.muscle}>
              <span className="grow">
                <strong>{r.muscle}</strong>
                <span className="muscle-bar" aria-hidden="true">
                  <span className="muscle-fill" style={{ width: `${Math.min(100, (r.avg / max) * 100)}%` }} />
                  <span className="muscle-plan" style={{ left: `${Math.min(100, (r.planned / max) * 100)}%` }} />
                </span>
              </span>
              <span className={`small tabular ${ratio < 0.8 ? 'warn-text' : 'muted'}`}>{formatNumber(r.avg, 1)} de {r.planned}<span className="muted"> · última sem. {r.last}</span></span>
            </li>
          );
        })}
      </ul>
    </section>
  );
}

function OneLine({ sessions, all, plan }: { sessions: Session[]; all: Session[]; plan: TrainingPlan | null }) {
  const options = useMemo(() => lineOptions(all, plan), [all, plan]);
  const [key, setKey] = useState<string | null>(null);
  const [metric, setMetric] = useState<Metric>('e1rm');
  const line = options.find((o) => o.key === key) ?? options[0];
  if (!line) return null;
  const rows: ExposureRow[] = exposures(sessions, line.key);
  const series = metricSeries(rows, metric);
  const best = personalBest(exposures(all, line.key));
  const machines = [...new Set(rows.map((r) => r.machine).filter((m): m is string => Boolean(m)))];
  const first = series[0];
  const last = series[series.length - 1];
  const fmt = metric === 'volume' ? int : kg;
  return (
    <section className="card">
      <h2>Un ejercicio en el tiempo</h2>
      <select aria-label="Ejercicio" value={line.key} onChange={(e) => setKey(e.target.value)}>
        {options.map((o) => <option key={o.key} value={o.key}>{o.name}{o.day ? ` · ${o.day}` : ''}</option>)}
      </select>
      <div className="subtabs" role="radiogroup" aria-label="Medida">
        {METRICS.map(([m, label]) => (
          <button key={m} type="button" role="radio" aria-checked={metric === m} className={metric === m ? 'on' : ''} onClick={() => setMetric(m)}>{label}</button>
        ))}
      </div>
      {series.length >= 2 ? (
        <>
          <TrendChart series={series} from={series[0].date} to={series[series.length - 1].date} label={`${line.name}: ${METRICS.find(([m]) => m === metric)![1]}`} format={fmt} connect />
          <p className="small">
            {fmt(first.value)} → <strong>{fmt(last.value)}</strong>{' kg'}{' '}
            <span className={last.value >= first.value ? 'ok-text' : 'warn-text'}>({signed(last.value - first.value, metric === 'volume' ? 0 : 1)}{first.value > 0 ? ` · ${signed(((last.value - first.value) / first.value) * 100, 1)} %` : ''})</span>
            <span className="muted"> en {rows.length} sesiones</span>
          </p>
        </>
      ) : <p className="muted small">{rows.length ? 'Hace falta otra sesión con este ejercicio para dibujar la evolución.' : 'Sin sesiones de este ejercicio en el periodo.'}</p>}
      {best ? <p className="muted small">Mejor 1RM estimado: <strong>{kg(best.value)} kg</strong> ({shortDay(best.date)}).</p> : null}
      {machines.length > 1 ? <p className="banner">Cambiaste de máquina en este ejercicio ({machines.join(', ')}): las cargas no son comparables entre ellas.</p> : null}
      {rows.length ? (
        <details>
          <summary>Sesiones ({rows.length})</summary>
          <ul className="list">
            {[...rows].reverse().map((r) => (
              <li key={r.date + r.day}>
                <span className="grow">
                  <strong>{shortDay(r.date)}</strong>{r.machine ? <span className="muted small"> · {r.machine}</span> : null}
                  <span className="block small tabular">{setsText(r.sets)}</span>
                </span>
                <span className="small muted tabular">{r.stats.best1rm !== null ? `1RM ≈ ${kg(r.stats.best1rm)}` : ''}{r.stats.maxMolestia > 0 ? ` · molestia ${r.stats.maxMolestia}` : ''}</span>
              </li>
            ))}
          </ul>
        </details>
      ) : null}
      <p className="muted small">El 1RM se estima con la fórmula de Epley sobre repeticiones + RIR; sirve para ver la tendencia en la misma máquina, no como marca real.</p>
    </section>
  );
}

function Compare({ sessions }: { sessions: Session[] }) {
  const pair = useMemo(() => defaultPair(sessions), [sessions]);
  const [a, setA] = useState<string | null>(null);
  const [b, setB] = useState<string | null>(null);
  if (!pair) {
    return <section className="card"><h2>Comparar dos entrenos</h2><p className="muted small">Con dos sesiones registradas podrás compararlas ejercicio a ejercicio.</p></section>;
  }
  const sa = sessions.find((x) => x.id === (a ?? pair.a));
  const sb = sessions.find((x) => x.id === (b ?? pair.b));
  const label = (x: Session) => `${shortDay(x.date)}${x.day ? ` · ${x.day}` : ''}`;
  const rows = sa && sb ? compareSessions(sa, sb) : [];
  const volA = sa ? sessionVolume(sa) : 0;
  const volB = sb ? sessionVolume(sb) : 0;
  const recent = [...sessions].reverse();
  return (
    <section className="card">
      <h2>Comparar dos entrenos</h2>
      <div className="compare-pick">
        <label>Antes<select value={sa?.id} onChange={(e) => setA(e.target.value)}>{recent.map((x) => <option key={x.id} value={x.id}>{label(x)}</option>)}</select></label>
        <label>Después<select value={sb?.id} onChange={(e) => setB(e.target.value)}>{recent.map((x) => <option key={x.id} value={x.id}>{label(x)}</option>)}</select></label>
      </div>
      {sa && sb ? (
        <>
          <p className="small">
            Series {sessionSets(sa)} → <strong>{sessionSets(sb)}</strong> · volumen {int(volA)} → <strong>{int(volB)}</strong> kg
            {volA > 0 ? <span className={volB >= volA ? 'ok-text' : 'warn-text'}> ({signed(((volB - volA) / volA) * 100, 1)} %)</span> : null}
          </p>
          <ul className="list">
            {rows.map((r) => {
              const la = sa.lines.find((l) => l.key === r.key);
              const lb = sb.lines.find((l) => l.key === r.key);
              return (
                <li key={r.key}>
                  <span className="grow">
                    <strong>{r.name}</strong>
                    <span className="block small tabular muted">{la ? setsText(la.sets) : 'no se hizo'}</span>
                    <span className="block small tabular">{lb ? setsText(lb.sets) : 'no se hizo'}</span>
                    {r.machineChanged ? <span className="block small warn-text">Máquina distinta: no comparable.</span> : null}
                  </span>
                  <span className="small tabular">
                    {r.delta1rm !== null && !r.machineChanged ? <span className={r.delta1rm > 0.5 ? 'ok-text' : r.delta1rm < -0.5 ? 'warn-text' : 'muted'}>{signed(r.delta1rm, 1)} %</span> : <span className="muted">—</span>}
                  </span>
                </li>
              );
            })}
          </ul>
          <p className="muted small">El porcentaje es el cambio del 1RM estimado de cada ejercicio. Arriba, el entreno «antes»; debajo, el «después».</p>
        </>
      ) : null}
    </section>
  );
}
