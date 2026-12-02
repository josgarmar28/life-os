// Revisión semanal en una pantalla: de los registros de la semana, los viajes y la agenda a una lista de
// secciones con cifras, los días atípicos que no se comparan, cruces entre áreas (solo números) y choques de
// agenda de la semana siguiente. Código determinista, sin IA: lo usan el dashboard (/revision) y el conector
// (lifeos_review), para que él y Claude vean lo mismo. Diseño: life-os/dashboard/viaje/02-propuesta-revision-semanal-v0.1.md
import type { Area, Entry, Field, Form } from './model.ts';
import { addDays, fieldSeries, formatDuration, formatNumber, mean } from './stats.ts';
import { awayDates, weekSettings, type SchedulePlan, type TrainingPlan, type WeekRow } from './plans.ts';
import { dueChecklist, type TripRow } from './trip.ts';
import { weekRange } from './week.ts';

export interface ReviewMetric {
  label: string;
  unit?: string;
  type: 'number' | 'duration';
  avg: number | null;
  prev: number | null;
  delta: number | null;
  /** Días con dato esta semana (sin contar los atípicos). */
  n: number;
}

export interface ReviewSection {
  key: 'cuerpo' | 'sueno' | 'entreno' | 'nutricion' | 'gasto' | 'proyectos';
  title: string;
  icon: string;
  metrics: ReviewMetric[];
  lines: string[];
}

export interface AtypicalDay {
  date: string;
  label: string;
}

export interface Clash {
  kind: 'entrega' | 'viaje' | 'teletrabajo' | 'pedido';
  text: string;
}

/**
 * Filtro de contexto antes de tocar las kcal (nutrición §3c, aprobado el 2-dic-2026): si la semana es «limpia»
 * (≥ 85 % de los 14 almuerzos y cenas según el plan), si es atípica (viaje, visita, ≥ 3 comidas libres,
 * enfermedad) y cómo fueron el sueño y el estrés. Umbrales a calibrar con sus datos.
 */
export interface KcalFilter {
  verdict: 'limpia' | 'no_limpia' | 'atipica' | 'incompleta' | 'sin_datos';
  /** Almuerzos y cenas según el plan sobre los días registrados (2 por día); pct de 0 a 1. */
  compliance: { done: number; of: number; days: number; pct: number | null } | null;
  free_meals: number | null;
  social_days: number | null;
  atypical: string[];
  sleep: { calidad: number | null; estres: number | null; bad_days: number; days: number; bad: boolean };
  /** Semanas limpias seguidas que acaban en esta (o en la anterior si esta aún no está completa). */
  clean_streak: number;
  lines: string[];
}

export interface Review {
  week: { start: string; end: string; elapsed: number };
  kcal_filter: KcalFilter | null;
  atypical: AtypicalDay[];
  sections: ReviewSection[];
  crosses: string[];
  clashes: Clash[];
  /** Tu revisión (Planificación → Revisión semanal): ¿ya la has guardado esta semana? */
  review_form: { area: string; form: string; done: boolean } | null;
  /** Hay algún registro en las dos semanas (si no, la pantalla dice que empieza en enero). */
  has_data: boolean;
}

export interface ReviewInput {
  areas: Area[];
  forms: Form[];
  fields: Field[];
  /** Registros vigentes desde 28 días antes del lunes de la semana hasta su domingo. */
  entries: Entry[];
  date: string;
  today: string;
  trips: TripRow[];
  weeks: WeekRow[];
  orders: { delivery_date: string; status: string }[];
  schedule: SchedulePlan | null;
  training: TrainingPlan | null;
}

/** Desde cuándo hay que traer registros: cuatro semanas atrás sirve para la media del gasto. */
export const reviewRange = (date: string) => {
  const { start, end } = weekRange(date);
  return { start, end, fetchFrom: addDays(start, -28) };
};

const SHORT_NIGHTS = 2;
// Nutrición §3c (umbrales [H]): limpia ≥ 85 % (12 de 14), investigar < 80 %, atípica con ≥ 3 comidas libres;
// día malo de sueño o estrés con calidad o estrés ≤ 2 (estrés: 5 = nada), semana mala con 3 días así o media < 3.
const CLEAN = 0.85;
const INVESTIGATE = 0.8;
const FREE_MEALS_ATYPICAL = 3;
const BAD_SCORE = 2;
const BAD_DAYS = 3;
const BAD_AVG = 3;
const pct = (v: number) => `${Math.round(v * 100)} %`;
const MIN_PAIRS = 5;

const dateOf = (d: string) => new Date(`${d}T12:00:00Z`).toLocaleDateString('es-ES', { weekday: 'short', day: 'numeric', month: 'short', timeZone: 'UTC' });
const num = (v: number, d = 1) => formatNumber(v, d);
const money = (v: number) => v.toLocaleString('es-ES', { minimumFractionDigits: 2, maximumFractionDigits: 2 });

export function buildReview(i: ReviewInput): Review {
  const { start, end } = weekRange(i.date);
  const prevStart = addDays(start, -7);
  const elapsed = i.today < start ? 0 : i.today > end ? 7 : Math.round((Date.parse(`${i.today}T00:00:00Z`) - Date.parse(`${start}T00:00:00Z`)) / 86_400_000) + 1;

  const areaBySlug = new Map(i.areas.filter((a) => a.status === 'active').map((a) => [a.slug, a]));
  const form = (areaSlug: string, slug: string): Form | undefined => {
    const a = areaBySlug.get(areaSlug);
    return a ? i.forms.find((f) => f.area_id === a.id && f.slug === slug && f.status === 'active') : undefined;
  };
  const field = (f: Form | undefined, key: string): Field | undefined => (f ? i.fields.find((x) => x.form_id === f.id && x.key === key && x.status === 'active') : undefined);
  const entriesOf = (f: Form | undefined) => (f ? i.entries.filter((e) => e.form_id === f.id) : []);

  // --- Días atípicos: de viaje o de visita (según los viajes) y los que él marcó «viaje» o «día atípico» ---
  const atypicalMap = new Map<string, string>();
  for (const t of i.trips.filter((x) => x.status !== 'cancelled')) {
    for (let d = t.date_from; d <= t.date_to; d = addDays(d, 1)) atypicalMap.set(d, t.kind === 'espana' ? 'Viaje a España' : 'Visita');
  }
  const manana = form('sueno', 'manana');
  for (const e of entriesOf(manana)) {
    const tags = e.data.etiquetas;
    if (Array.isArray(tags) && (tags.includes('viaje') || tags.includes('atipico'))) atypicalMap.set(e.local_date, atypicalMap.get(e.local_date) ?? 'Día atípico');
  }
  const atypical: AtypicalDay[] = [...atypicalMap.entries()].filter(([d]) => d >= prevStart && d <= end).sort(([a], [b]) => a.localeCompare(b)).map(([date, label]) => ({ date, label }));

  // --- Cifras de un campo: media de la semana frente a la anterior, sin los días atípicos ---
  const metric = (f: Form | undefined, key: string, label: string, unit?: string): ReviewMetric | null => {
    const fld = field(f, key);
    if (!f || !fld || (fld.type !== 'number' && fld.type !== 'integer' && fld.type !== 'scale' && fld.type !== 'duration')) return null;
    const pts = fieldSeries(fld, entriesOf(f), prevStart, end).filter((p) => !atypicalMap.has(p.date));
    const cur = pts.filter((p) => p.date >= start).map((p) => p.value);
    const prev = pts.filter((p) => p.date < start).map((p) => p.value);
    const avg = mean(cur);
    const pAvg = mean(prev);
    return { label, unit: unit ?? (fld.unit || undefined), type: fld.type === 'duration' ? 'duration' : 'number', avg, prev: pAvg, delta: avg !== null && pAvg !== null ? avg - pAvg : null, n: cur.length };
  };
  const inWeek = (f: Form | undefined) => entriesOf(f).filter((e) => e.local_date >= start && e.local_date <= end);
  const daysWith = (es: Entry[]) => new Set(es.map((e) => e.local_date)).size;
  const keep = (...m: (ReviewMetric | null)[]) => m.filter((x): x is ReviewMetric => x !== null);

  const sections: ReviewSection[] = [];

  // Cuerpo
  {
    const peso = form('cuerpo', 'peso');
    const cinta = form('cuerpo', 'cinta');
    const lines: string[] = [];
    const cf = field(cinta, 'cintura_ombligo');
    if (cinta && cf) {
      const last = fieldSeries(cf, entriesOf(cinta)).slice(-2);
      if (last.length) {
        const [p, l] = [last[last.length - 2], last[last.length - 1]];
        lines.push(`Cintura (ombligo): ${num(l.value)} cm el ${dateOf(l.date)}${p ? ` (antes ${num(p.value)} cm el ${dateOf(p.date)})` : ''}.`);
      }
    }
    sections.push({ key: 'cuerpo', title: 'Cuerpo', icon: '⚖️', metrics: keep(metric(peso, 'peso', 'Peso', 'kg')), lines });
  }

  // Sueño
  {
    const lines: string[] = [];
    if (manana) lines.push(`Registros de mañana: ${daysWith(inWeek(manana))} de ${elapsed} días.`);
    sections.push({
      key: 'sueno', title: 'Sueño', icon: '🌙', lines,
      metrics: keep(metric(manana, 'zepp_duracion', 'Duración (Zepp)'), metric(manana, 'calidad', 'Calidad'), metric(manana, 'energia', 'Energía'), metric(manana, 'estres', 'Estrés (5 = nada)')),
    });
  }

  // Entreno
  {
    const sesion = form('entreno', 'sesion');
    const cardio = form('entreno', 'cardio');
    const done = new Set([...inWeek(sesion), ...inWeek(cardio)].map((e) => e.local_date)).size;
    const planned = i.training ? i.training.days.filter((d) => d.exercises.length > 0).length : null;
    const lines: string[] = [];
    if (sesion || cardio) lines.push(`Sesiones hechas: ${done}${planned !== null ? ` de ${planned} planeadas` : ''}.`);
    const bad: { date: string; zona: string; molestia: number }[] = [];
    for (const e of [...entriesOf(sesion)].filter((x) => x.local_date >= addDays(start, -7))) {
      const rows = e.data.series;
      if (!Array.isArray(rows)) continue;
      for (const r of rows as Record<string, unknown>[]) {
        const m = Number(r.molestia);
        if (Number.isFinite(m) && m >= 3) bad.push({ date: e.local_date, zona: String(r.zona ?? r.linea ?? 'sin zona'), molestia: m });
      }
    }
    const thisWeek = bad.filter((b) => b.date >= start);
    for (const zona of [...new Set(thisWeek.map((b) => b.zona))]) {
      const mine = bad.filter((b) => b.zona === zona);
      const dates = [...new Set(mine.map((b) => b.date))].sort();
      lines.push(`Molestia ≥ 3 en ${zona}: hasta ${Math.max(...mine.map((b) => b.molestia))}/10${dates.length > 1 ? `, en ${dates.length} días (${dates.map(dateOf).join(', ')})` : ` el ${dateOf(dates[0])}`}.`);
    }
    sections.push({ key: 'entreno', title: 'Entreno', icon: '🏋️', metrics: keep(metric(sesion, 'pre_energia', 'Energía antes de la sesión')), lines });
  }

  // Nutrición
  {
    const dia = form('nutricion', 'dia');
    const lines: string[] = [];
    if (dia) {
      lines.push(`Días registrados: ${daysWith(inWeek(dia))} de ${elapsed}.`);
      const menu = field(dia, 'menu');
      if (menu) {
        const counts = new Map<string, number>();
        for (const e of inWeek(dia)) if (typeof e.data.menu === 'string') counts.set(e.data.menu, (counts.get(e.data.menu) ?? 0) + 1);
        if (counts.size) lines.push(`¿Seguiste el menú?: ${[...counts.entries()].map(([v, n]) => `${menu.options.find((o) => o.value === v)?.label ?? v} ${n}`).join(', ')}.`);
      }
    }
    sections.push({ key: 'nutricion', title: 'Nutrición', icon: '🍽️', metrics: keep(metric(dia, 'kcal', 'Kcal (estimadas)', 'kcal'), metric(dia, 'proteina', 'Proteína (estimada)', 'g'), metric(dia, 'hambre', 'Hambre (5 = nada)')), lines });
  }

  // Gasto: solo lo que él registró (sin bancos)
  {
    const mov = form('finanzas', 'movimiento');
    const lines: string[] = [];
    if (mov) {
      const sum = (from: string, to: string, cur: string) => entriesOf(mov)
        .filter((e) => e.local_date >= from && e.local_date <= to && e.data.tipo === 'gasto' && e.data.moneda === cur && typeof e.data.importe === 'number')
        .reduce((s, e) => s + (e.data.importe as number), 0);
      const currencies = [...new Set(entriesOf(mov).filter((e) => e.local_date >= addDays(start, -28)).map((e) => e.data.moneda).filter((m): m is string => typeof m === 'string'))].sort();
      for (const c of currencies) {
        const now = sum(start, end, c);
        const before = sum(addDays(start, -28), addDays(start, -1), c) / 4;
        lines.push(`Gasto registrado en ${c}: ${money(now)} esta semana${before > 0 ? ` · media de las 4 anteriores ${money(before)}` : ''}.`);
      }
    }
    sections.push({ key: 'gasto', title: 'Gasto', icon: '💶', metrics: [], lines });
  }

  // Proyectos y francés
  {
    const rev = form('planificacion', 'revision');
    const emp = form('proyectos', 'empresa');
    sections.push({ key: 'proyectos', title: 'Proyectos y francés', icon: '🚀', lines: [], metrics: keep(metric(rev, 'horas_frances', 'Horas de francés', 'h'), metric(emp, 'horas', 'Horas de empresa', 'h')) });
  }

  // --- ¿Cuenta esta semana para ajustar las kcal? (nutrición §3c) ---
  const nutri = form('nutricion', 'dia');
  const planFld = field(nutri, 'comidas_plan');
  const freeFld = field(nutri, 'comidas_libres');
  const socialFld = field(nutri, 'plan_social');
  const calFld = field(manana, 'calidad');
  const estFld = field(manana, 'estres');
  const filterOf = (ws: string): Omit<KcalFilter, 'clean_streak' | 'lines'> => {
    const we = addDays(ws, 6);
    const series = (f: Form | undefined, fld: Field | undefined) => (fld ? fieldSeries(fld, entriesOf(f), ws, we) : []);
    const planned = series(nutri, planFld).map((x) => Math.max(0, Math.min(2, x.value)));
    const compliance = planFld ? { done: planned.reduce((a, b) => a + b, 0), of: planned.length * 2, days: planned.length, pct: planned.length ? planned.reduce((a, b) => a + b, 0) / (planned.length * 2) : null } : null;
    const free = series(nutri, freeFld);
    const free_meals = freeFld ? free.reduce((a, x) => a + x.value, 0) : null;
    const social_days = socialFld ? new Set(entriesOf(nutri).filter((e) => e.local_date >= ws && e.local_date <= we && e.data.plan_social === true).map((e) => e.local_date)).size : null;

    const atypical: string[] = [];
    for (const t of i.trips.filter((x) => x.status !== 'cancelled' && x.date_from <= we && x.date_to >= ws)) {
      const txt = t.kind === 'espana' ? 'viaje a España' : 'visita';
      if (!atypical.includes(txt)) atypical.push(txt);
    }
    const tags = new Set(entriesOf(manana).filter((e) => e.local_date >= ws && e.local_date <= we).flatMap((e) => (Array.isArray(e.data.etiquetas) ? e.data.etiquetas : [])));
    if (tags.has('viaje') && !atypical.some((a) => a.startsWith('viaje'))) atypical.push('viaje');
    if (tags.has('enfermedad')) atypical.push('enfermedad');
    if (tags.has('atipico')) atypical.push('día atípico');
    if (free_meals !== null && free_meals >= FREE_MEALS_ATYPICAL) atypical.push(`${free_meals} comidas libres`);

    const cal = series(manana, calFld);
    const est = series(manana, estFld);
    const days = new Set([...cal, ...est].map((x) => x.date));
    const bad_days = [...days].filter((d) => cal.some((x) => x.date === d && x.value <= BAD_SCORE) || est.some((x) => x.date === d && x.value <= BAD_SCORE)).length;
    const calidad = mean(cal.map((x) => x.value));
    const estres = mean(est.map((x) => x.value));
    const sleep = { calidad, estres, bad_days, days: days.size, bad: bad_days >= BAD_DAYS || (calidad !== null && calidad < BAD_AVG) || (estres !== null && estres < BAD_AVG) };

    const verdict: KcalFilter['verdict'] = !compliance || (!compliance.days && !atypical.length) ? 'sin_datos'
      : atypical.length ? 'atipica'
        : compliance.days < 7 ? 'incompleta'
          : compliance.pct! >= CLEAN ? 'limpia' : 'no_limpia';
    return { verdict, compliance, free_meals, social_days, atypical, sleep };
  };
  let kcal_filter: KcalFilter | null = null;
  if (nutri && planFld) {
    const f = filterOf(start);
    // Racha: semanas limpias seguidas que acaban en esta; si esta aún no está completa, en la anterior.
    let clean_streak = 0;
    for (let k = f.verdict === 'incompleta' && i.today <= end ? 1 : 0; k <= 4; k++) {
      if ((k === 0 ? f : filterOf(addDays(start, -7 * k))).verdict !== 'limpia') break;
      clean_streak++;
    }
    const lines: string[] = [];
    const c = f.compliance!;
    if (c.days) {
      const missing = 7 - c.days;
      lines.push(`Cumplimiento del plan: ${c.done} de ${c.of} almuerzos y cenas (${pct(c.pct!)})${missing ? `; faltan ${missing} ${missing === 1 ? 'día' : 'días'} por registrar` : ''}.`);
      if (c.pct! < INVESTIGATE) lines.push('Por debajo del 80 %: antes de tocar las kcal, averiguar la causa (hambre, aburrimiento o logística). No se recorta.');
    } else lines.push('Cumplimiento del plan: sin registrar todavía («Almuerzo y cena según el plan» en el registro de comida).');
    const ctx = [
      f.free_meals !== null ? `${f.free_meals} ${f.free_meals === 1 ? 'comida libre' : 'comidas libres'} o fuera` : null,
      f.social_days !== null ? `${f.social_days} ${f.social_days === 1 ? 'día' : 'días'} con plan social` : null,
    ].filter(Boolean);
    if (ctx.length) lines.push(`${ctx.join(' · ')}.`);
    if (f.atypical.length) lines.push(`Semana atípica (${f.atypical.join(', ')}): se registra, pero no se usa para subir ni bajar kcal.`);
    if (f.sleep.days) {
      const parts = [f.sleep.calidad !== null ? `calidad ${num(f.sleep.calidad)}` : null, f.sleep.estres !== null ? `estrés ${num(f.sleep.estres)} (5 = nada)` : null].filter(Boolean);
      lines.push(`Sueño y estrés: ${parts.join(', ')} de media; ${f.sleep.bad_days} ${f.sleep.bad_days === 1 ? 'día malo' : 'días malos'}.${f.sleep.bad ? ' Semana mala: si tocaba recortar, se aplaza 1 semana.' : ''}`);
    }
    const verdictText: Record<KcalFilter['verdict'], string> = {
      limpia: 'Semana limpia.',
      no_limpia: 'Semana no limpia (menos del 85 %): no cuenta para ajustar las kcal.',
      atipica: 'Semana atípica: no cuenta para ajustar las kcal.',
      incompleta: i.today <= end ? 'Semana en curso.' : 'Semana sin registrar entera: no cuenta para ajustar las kcal.',
      sin_datos: 'Sin datos de cumplimiento esta semana.',
    };
    lines.unshift(verdictText[f.verdict]);
    lines.push(clean_streak >= 2
      ? `${clean_streak} semanas limpias seguidas: ya se pueden mirar las señales para ajustar las kcal (si han pasado 2 semanas desde el último cambio).`
      : `Semanas limpias seguidas: ${clean_streak}. Hacen falta 2 para tocar las kcal.`);
    kcal_filter = { ...f, clean_streak, lines };
  }

  // --- Cruces: solo números, sin conclusiones ---
  const crosses: string[] = [];
  {
    const dur = field(manana, 'zepp_duracion');
    const ene = field(manana, 'energia');
    if (manana && dur && ene) {
      const d = new Map(fieldSeries(dur, entriesOf(manana), start, end).map((p) => [p.date, p.value]));
      const e = new Map(fieldSeries(ene, entriesOf(manana), start, end).map((p) => [p.date, p.value]));
      const pairs = [...d.entries()].filter(([date]) => e.has(date) && !atypicalMap.has(date)).map(([date, m]) => ({ date, m, e: e.get(date)! })).sort((a, b) => a.m - b.m);
      if (pairs.length >= MIN_PAIRS) {
        const short = pairs.slice(0, SHORT_NIGHTS);
        const rest = pairs.slice(SHORT_NIGHTS);
        crosses.push(`Las ${SHORT_NIGHTS} noches más cortas (${short.map((p) => formatDuration(p.m)).join(' y ')}): energía media ${num(mean(short.map((p) => p.e))!)} frente a ${num(mean(rest.map((p) => p.e))!)} en las otras ${rest.length}. Son números de una semana, no una conclusión.`);
      }
    }
  }

  // --- Choques de agenda de la semana siguiente ---
  const clashes: Clash[] = [];
  const nextStart = addDays(start, 7);
  const nextEnd = addDays(start, 13);
  const away = awayDates(i.weeks, nextStart, nextEnd);
  for (const t of i.trips.filter((x) => x.status === 'planned')) for (const d of t.away_dates) if (d >= nextStart && d <= nextEnd) away.add(d);
  for (const o of i.orders.filter((x) => x.status === 'ordered')) {
    if (o.delivery_date >= nextStart && o.delivery_date <= nextEnd && away.has(o.delivery_date)) {
      clashes.push({ kind: 'entrega', text: `Entrega de Migros el ${dateOf(o.delivery_date)}, un día fuera de casa.` });
    }
  }
  for (const t of i.trips.filter((x) => x.status === 'planned' && x.date_to >= nextStart && x.date_from <= nextEnd)) {
    clashes.push({ kind: 'viaje', text: `Viaje ${t.kind === 'espana' ? 'a España' : 'de visita'} del ${dateOf(t.date_from)} al ${dateOf(t.date_to)} en la semana que viene.` });
  }
  for (const c of dueChecklist(i.trips, i.today).filter((x) => x.trip.date_from <= nextEnd)) {
    clashes.push({ kind: 'viaje', text: `Pendiente del viaje del ${dateOf(c.trip.date_from)}: ${c.item.label}.` });
  }
  {
    const ws = weekSettings(i.weeks, i.schedule, nextStart);
    if (i.schedule) {
      if (!ws.chosen) clashes.push({ kind: 'teletrabajo', text: `Teletrabajo de la semana que viene sin elegir: se aplicarán los días por defecto (${ws.telework.map((d) => ['L', 'M', 'X', 'J', 'V'][d - 1]).join(', ') || 'ninguno'}).` });
      if (!ws.telework.some((d) => d === 3 || d === 4)) clashes.push({ kind: 'teletrabajo', text: 'Sin teletrabajo entre miércoles y jueves la semana que viene: el lote 3 de cocina no tiene día.' });
    }
  }
  {
    const pending = i.orders.filter((o) => o.status === 'ordered' && o.delivery_date >= i.today);
    const last = [...i.orders].filter((o) => o.status !== 'cancelled').sort((a, b) => b.delivery_date.localeCompare(a.delivery_date))[0];
    if (!pending.length && last) {
      const since = Math.round((Date.parse(`${i.today}T00:00:00Z`) - Date.parse(`${last.delivery_date}T00:00:00Z`)) / 86_400_000);
      if (since >= 12) clashes.push({ kind: 'pedido', text: `Sin pedido de Migros pendiente: el último llegó hace ${since} días (el pedido cubre 14).` });
    }
  }

  const revForm = form('planificacion', 'revision');
  const has_data = i.entries.some((e) => e.local_date >= prevStart && e.local_date <= end);
  return {
    week: { start, end, elapsed },
    kcal_filter,
    atypical, sections, crosses, clashes,
    review_form: revForm ? { area: 'planificacion', form: 'revision', done: inWeek(revForm).length > 0 } : null,
    has_data,
  };
}
