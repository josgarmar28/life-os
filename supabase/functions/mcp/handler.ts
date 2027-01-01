// Conector MCP de LIFE OS: lógica del protocolo y de las herramientas, sin dependencias de Deno
// (se prueba con vitest desde apps/dashboard). La autenticación y el acceso a Supabase viven en index.ts.
//
// Transporte: "Streamable HTTP" sin estado, respondiendo JSON (sin SSE). Cada petición es
// independiente, lo que encaja con Edge Functions.
import type { Area, Entry, Field, Form, Proposal } from '../_shared/model.ts';
import { byOrder } from '../_shared/model.ts';
import { addDays, formatValue, localDate, summarizeForm } from '../_shared/stats.ts';
import { summarizeWeek, weekRange } from '../_shared/week.ts';
import { buildReview, reviewRange } from '../_shared/review.ts';
import {
  agendaFor, awayDates, gymForDate, gymOf, HOME_GYM, isoWeekday, localTime, nowAndNext, PLAN_LABEL, planFor, planSummary, trainingGyms, validatePlan, weekSettings, WEEKDAY_NAME,
  type GymPeriod, type MealsPlan, type PlanKind, type PlanRow, type SchedulePlan, type TrainingPlan, type WeekRow,
} from '../_shared/plans.ts';
import {
  checklistStatus, deriveTrip, planOfRow, tripDayFor, tripPayload, tripWarnings, upcomingTrips, validateTripInput,
  type TripInput, type TripPlan, type TripRow,
} from '../_shared/trip.ts';
import {
  EVENT_KINDS, eventPayload, eventsBetween, hhmm, timeLabel, validateEventInput,
  type EventInput, type EventKind, type EventRow,
} from '../_shared/events.ts';
import { boughtInStore, estimateStock, formatQty, menuAtFrom, shoppingList, storeList, type StockMove } from '../_shared/shopping.ts';
import { weekStart } from '../_shared/stats.ts';

export const SERVER_INFO = { name: 'lifeos', title: 'LIFE OS', version: '0.3.0' };
export const SUPPORTED_PROTOCOLS = ['2025-11-25', '2025-06-18', '2025-03-26', '2024-11-05'];

export const INSTRUCTIONS = [
  'LIFE OS es el sistema personal de martagon. Los datos son personales y de salud: úsalos solo para lo que él pide.',
  'Antes de registrar, llama a lifeos_structure para conocer áreas, formularios, claves, tipos y rangos.',
  'Registra solo lo que él te diga o lo que derive de forma explícita de lo que te diga; nunca inventes valores.',
  "Calidad: 'manual' si él lo dice, 'estimated' si es una estimación (p. ej. kcal). Nunca 'measured'.",
  'Cambiar la estructura (áreas, formularios, campos) se hace con lifeos_propose_change; él lo aprueba en el dashboard.',
  'Para revisiones (semana, tendencias, cómo se influyen sueño, entreno, nutrición, estrés y agenda) usa lifeos_review (la pantalla de revisión semanal), lifeos_week y lifeos_overview antes de opinar, y separa lo que dicen los datos de lo que infieres.',
  'Él registra en el dashboard; tú registras solo cuando te lo pide expresamente en el chat.',
  'Horario, rutina y menú son planes versionados: léelos con lifeos_agenda y lifeos_plan; para cambiarlos, propone una versión nueva con lifeos_propose_change (kind plan.save) y él la aprueba.',
  'Los viajes a España (o cuando viene ella) se leen con lifeos_trip y solo se crean o cancelan con lifeos_set_trip cuando él te lo pide en el chat: preparan gimnasio, días fuera, teletrabajo y checklist de golpe.',
  'Los planes puntuales que él te cuenta (comidas y cenas con gente, citas, compromisos) se leen con lifeos_events y, cuando te pide en el chat que los apuntes, se guardan con lifeos_set_event: salen en su calendario mensual, en la agenda del día y en Hoy. La rutina diaria no es un plan puntual.',
  'La despensa se estima con el menú; lifeos_pantry da el stock y la lista de lo que falta.',
  'Las fotos corporales y de pelo no existen aquí y no deben subirse a ningún sitio.',
].join(' ');

/** Acceso a datos que index.ts implementa con supabase-js (como el usuario, con RLS). */
export interface Api {
  areas(): Promise<Area[]>;
  forms(): Promise<Form[]>;
  fields(): Promise<Field[]>;
  entries(q: { ids?: string[]; formIds?: string[]; from?: string; to?: string; limit: number }): Promise<Entry[]>;
  proposals(q: { status?: string; limit: number }): Promise<Proposal[]>;
  plans(): Promise<PlanRow[]>;
  weeks(): Promise<WeekRow[]>;
  gymPeriods(): Promise<GymPeriod[]>;
  trips(): Promise<TripRow[]>;
  events(): Promise<EventRow[]>;
  stockMoves(): Promise<{ product: string; kind: StockMove['kind']; qty: number; occurred_at: string }[]>;
  orders(): Promise<OrderRow[]>;
  rpc<T = unknown>(fn: string, args: Record<string, unknown>): Promise<T>;
  timezone(): Promise<string>;
}

export interface Ctx {
  api: Api;
  now: Date;
  newId: () => string;
}

type Json = null | boolean | number | string | Json[] | { [k: string]: Json };
interface JsonRpcRequest {
  jsonrpc: '2.0';
  id?: string | number | null;
  method: string;
  params?: Record<string, unknown>;
}
interface JsonRpcResponse {
  jsonrpc: '2.0';
  id: string | number | null;
  result?: unknown;
  error?: { code: number; message: string; data?: unknown };
}

export class ToolError extends Error {}

export interface OrderRow {
  id: string;
  status: 'ordered' | 'received' | 'cancelled';
  delivery_date: string;
  items: { product: string; packages: number; amount: number; price?: number }[];
  total: number | null;
}

interface Tool {
  name: string;
  title: string;
  description: string;
  inputSchema: Record<string, unknown>;
  annotations: Record<string, boolean | string>;
  run: (args: Record<string, unknown>, ctx: Ctx) => Promise<unknown>;
}

const str = (v: unknown, name: string, required = false): string | undefined => {
  if (v === undefined || v === null || v === '') {
    if (required) throw new ToolError(`Falta "${name}".`);
    return undefined;
  }
  if (typeof v !== 'string') throw new ToolError(`"${name}" debe ser texto.`);
  return v;
};
/** Campos de un viaje en el esquema de las herramientas. */
function tripProps(): Record<string, unknown> {
  const date = (d: string) => ({ type: 'string', description: d });
  const time = (d: string) => ({ type: 'string', description: `${d} (HH:MM)` });
  return {
    kind: { type: 'string', enum: ['espana', 'visita'], description: '"espana" = va él a España (por defecto); "visita" = viene ella.' },
    date_from: date('Día de salida de Pully (o de llegada de ella), YYYY-MM-DD.'),
    date_to: date('Día de llegada a Pully (o de salida de ella), YYYY-MM-DD.'),
    leave_time: time('Hora de salida de Pully / de llegada de ella'),
    return_leave_time: time('Hora de salida de España (solo "espana")'),
    return_home_time: time('Hora de llegada a Pully / de salida de ella'),
    vacation_from: date('Primer día de vacaciones (por defecto ninguno: trabaja en remoto).'),
    vacation_to: date('Último día de vacaciones.'),
    gym: { type: 'string', description: 'Slug del gimnasio de allí (por defecto "la_zona" en "espana").' },
    gym_opens: time('Hora a la que abre el gimnasio (por defecto 07:00)'),
    commute_min: { type: 'integer', minimum: 0, maximum: 120, description: 'Minutos de trayecto a casa del gimnasio (por defecto 15).' },
    note: { type: 'string' },
  };
}

function tripInput(args: Record<string, unknown>): TripInput {
  const kind = (str(args.kind, 'kind') ?? 'espana') as TripInput['kind'];
  if (kind !== 'espana' && kind !== 'visita') throw new ToolError('"kind" debe ser "espana" o "visita".');
  const from = str(args.date_from, 'date_from', true)!;
  const to = str(args.date_to, 'date_to', true)!;
  if (!isDate(from) || !isDate(to)) throw new ToolError('"date_from" y "date_to" deben ser YYYY-MM-DD.');
  const vf = str(args.vacation_from, 'vacation_from');
  const vt = str(args.vacation_to, 'vacation_to');
  if ((vf && !isDate(vf)) || (vt && !isDate(vt))) throw new ToolError('Las vacaciones deben ser YYYY-MM-DD.');
  return {
    kind, date_from: from, date_to: to,
    leave_time: str(args.leave_time, 'leave_time') ?? null,
    return_leave_time: str(args.return_leave_time, 'return_leave_time') ?? null,
    return_home_time: str(args.return_home_time, 'return_home_time') ?? null,
    vacation_from: vf ?? null, vacation_to: vt ?? null,
    gym: kind === 'espana' ? str(args.gym, 'gym') ?? 'la_zona' : null,
    gym_opens: str(args.gym_opens, 'gym_opens') ?? null,
    commute_min: args.commute_min === undefined ? null : Number(args.commute_min),
    note: str(args.note, 'note') ?? '',
  };
}

function summarize(p: TripPlan) {
  return {
    nights: p.nights, short: p.short, comeback: p.comeback,
    away_dates: p.away_dates, remote_dates: p.remote_dates, night_dates: p.night_dates, night_tag: p.night_tag,
    gym: p.gym_from && p.gym_to ? { slug: p.input.gym, from: p.gym_from, to: p.gym_to } : null,
    days: p.days.map((d) => ({ date: d.date, role: d.role, away: d.away, vacation: d.vacation, remote: d.remote, gym: d.gym })),
    checklist: p.checklist.map((c) => ({ key: c.key, label: c.label, due: c.due })),
    notes: p.notes,
  };
}

function eventSummary(e: EventRow) {
  return {
    id: e.id, title: e.title, kind: e.kind, from: e.date_from, to: e.date_to, time: timeLabel(e),
    ...(e.place ? { place: e.place } : {}), ...(e.note ? { note: e.note } : {}),
  };
}

const isDate = (s: string) => /^\d{4}-\d{2}-\d{2}$/.test(s);
const isUuid = (s: string) => /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(s);

async function loadStructure(api: Api) {
  const [areas, forms, fields] = await Promise.all([api.areas(), api.forms(), api.fields()]);
  return { areas, forms, fields };
}

async function resolveForm(api: Api, areaSlug: string, formSlug: string) {
  const { areas, forms, fields } = await loadStructure(api);
  const area = areas.find((a) => a.slug === areaSlug);
  if (!area) throw new ToolError(`No existe el área "${areaSlug}". Usa lifeos_structure.`);
  const form = forms.find((f) => f.area_id === area.id && f.slug === formSlug);
  if (!form) throw new ToolError(`No existe el formulario "${formSlug}" en "${areaSlug}". Usa lifeos_structure.`);
  return { area, form, fields: fields.filter((f) => f.form_id === form.id) };
}

function describeField(f: Field) {
  const out: Record<string, unknown> = { key: f.key, label: f.label, type: f.type };
  if (f.unit) out.unit = f.unit;
  if (f.min !== null) out.min = f.min;
  if (f.max !== null) out.max = f.max;
  if (f.required) out.required = true;
  if (f.help) out.help = f.help;
  if (f.options.length) out.options = f.options.map((o) => o.value);
  if (f.columns.length) out.columns = f.columns.map((c) => ({ key: c.key, label: c.label, type: c.type, ...(c.required ? { required: true } : {}) }));
  return out;
}

function readableEntry(e: Entry, fields: Field[]) {
  const values: Record<string, string> = {};
  for (const [k, v] of Object.entries(e.data)) {
    const f = fields.find((x) => x.form_id === e.form_id && x.key === k);
    values[k] = f ? formatValue(f, v) : JSON.stringify(v);
  }
  return values;
}

export const TOOLS: Tool[] = [
  {
    name: 'lifeos_structure',
    title: 'Estructura de LIFE OS',
    description: 'Lista áreas, formularios (cuestionarios) y campos con su clave, tipo, unidad, rango y opciones. Úsalo antes de registrar o proponer cambios.',
    inputSchema: {
      type: 'object',
      properties: { include_archived: { type: 'boolean', description: 'Incluir lo archivado (por defecto no).' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { api }) {
      const all = args.include_archived === true;
      const { areas, forms, fields } = await loadStructure(api);
      return areas
        .filter((a) => all || a.status === 'active')
        .sort(byOrder)
        .map((a) => ({
          area: a.slug,
          name: a.name,
          status: a.status,
          description: a.description || undefined,
          forms: forms
            .filter((f) => f.area_id === a.id && (all || f.status === 'active'))
            .sort(byOrder)
            .map((f) => ({
              form: f.slug,
              name: f.name,
              cadence: f.cadence,
              status: f.status,
              form_id: f.id,
              fields: fields
                .filter((x) => x.form_id === f.id && (all || x.status === 'active'))
                .sort(byOrder)
                .map((x) => ({ ...describeField(x), field_id: x.id, ...(x.status !== 'active' ? { status: x.status } : {}) })),
            })),
        }));
    },
  },
  {
    name: 'lifeos_overview',
    title: 'Vista general',
    description: 'Resumen de hoy: qué cuestionarios faltan según su cadencia y los indicadores principales (último valor, media de 7 días y cambio frente a la semana anterior).',
    inputSchema: {
      type: 'object',
      properties: { date: { type: 'string', description: 'Fecha YYYY-MM-DD (por defecto hoy en su zona horaria).' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { api, now }) {
      const tz = await api.timezone();
      const today = str(args.date, 'date') ?? localDate(now, tz);
      if (!isDate(today)) throw new ToolError('"date" debe ser YYYY-MM-DD.');
      const { areas, forms, fields } = await loadStructure(api);
      const activeForms = forms.filter((f) => f.status === 'active' && areas.some((a) => a.id === f.area_id && a.status === 'active'));
      const entries = await api.entries({ formIds: activeForms.map((f) => f.id), from: addDays(today, -59), to: today, limit: 5000 });
      return {
        date: today,
        timezone: tz,
        areas: areas
          .filter((a) => a.status === 'active')
          .sort(byOrder)
          .map((a) => ({
            area: a.slug,
            name: a.name,
            forms: activeForms
              .filter((f) => f.area_id === a.id)
              .sort(byOrder)
              .map((f) => {
                const s = summarizeForm(f, fields, entries, today);
                return {
                  form: f.slug,
                  name: f.name,
                  cadence: f.cadence,
                  done: s.status.done,
                  period: s.status.label || undefined,
                  last_entry: s.status.last,
                  entries_30d: s.count30,
                  indicators: s.fields.map((x) => ({
                    key: x.field.key,
                    label: x.field.label,
                    unit: x.field.unit || undefined,
                    last: x.last,
                    avg7: x.avg7 === null ? null : Math.round(x.avg7 * 100) / 100,
                    days_with_data_7d: x.n7,
                    change_vs_prev_week: x.delta7 === null ? null : Math.round(x.delta7 * 100) / 100,
                  })),
                };
              }),
          })),
      };
    },
  },
  {
    name: 'lifeos_week',
    title: 'Semana entre áreas',
    description: 'Semana de lunes a domingo con TODAS las áreas: cumplimiento de cada cuestionario según su cadencia y los indicadores numéricos día a día (sueño, energía, estrés, peso, duración del entreno…), con su media y el cambio frente a la semana anterior. Úsalo para la revisión semanal y para buscar relaciones entre áreas (p. ej. noches malas y rendimiento). Para el detalle de un registro, usa lifeos_entries.',
    inputSchema: {
      type: 'object',
      properties: { date: { type: 'string', description: 'Cualquier día de la semana, YYYY-MM-DD (por defecto, la semana actual en su zona horaria).' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { api, now }) {
      const tz = await api.timezone();
      const today = localDate(now, tz);
      const date = str(args.date, 'date') ?? today;
      if (!isDate(date)) throw new ToolError('"date" debe ser YYYY-MM-DD.');
      const { areas, forms, fields } = await loadStructure(api);
      const { fetchFrom, end } = weekRange(date);
      const active = forms.filter((f) => f.status === 'active');
      const entries = await api.entries({ formIds: active.map((f) => f.id), from: fetchFrom, to: end, limit: 5000 });
      const w = summarizeWeek(areas, forms, fields, entries, date, today);
      const r2 = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);
      return {
        week: { start: w.start, end: w.end, days: w.dates, days_elapsed: w.elapsed },
        timezone: tz,
        compliance: w.forms.map((f) => ({
          area: f.area.slug, form: f.form.slug, name: f.form.name, cadence: f.form.cadence,
          entries: f.count, days_with_entries: f.days, expected_so_far: f.expected,
        })),
        indicators: w.indicators.map((i) => ({
          area: i.area.slug, form: i.form.slug, key: i.field.key, label: i.field.label, unit: i.field.unit || undefined,
          type: i.field.type, by_day: i.days, avg: r2(i.avg), prev_week_avg: r2(i.prevAvg), change: r2(i.delta), days_with_data: i.n,
        })),
      };
    },
  },
  {
    name: 'lifeos_review',
    title: 'Revisión semanal',
    description: 'Los mismos números que la pantalla "Revisión semanal" del dashboard (solo lectura): por área (cuerpo, sueño, entreno, nutrición, gasto registrado, proyectos y francés) la media de la semana frente a la anterior SIN contar los días de viaje o atípicos, las molestias repetidas, un cruce sueño-energía solo con cinco noches o más, el filtro de nutrición antes de tocar las kcal (kcal_filter: cumplimiento sobre 14 almuerzos y cenas, semana limpia ≥ 85 %, atípica, sueño y estrés, semanas limpias seguidas), y lo que choca en la semana siguiente (entregas en días fuera, viajes y su checklist, teletrabajo sin elegir, pedido de Migros pendiente). Úsalo al revisar la semana con él: lee los números, separa lo que dicen de lo que infieres y no cambies planes sin lifeos_propose_change.',
    inputSchema: {
      type: 'object',
      properties: { date: { type: 'string', description: 'Cualquier día de la semana a revisar, YYYY-MM-DD (por defecto, la semana actual en su zona horaria).' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { api, now }) {
      const tz = await api.timezone();
      const today = localDate(now, tz);
      const date = str(args.date, 'date') ?? today;
      if (!isDate(date)) throw new ToolError('"date" debe ser YYYY-MM-DD.');
      const { areas, forms, fields } = await loadStructure(api);
      const { start, end, fetchFrom } = reviewRange(date);
      const active = forms.filter((f) => f.status === 'active');
      const [entries, plans, weeks, orders, periods, trips] = await Promise.all([
        api.entries({ formIds: active.map((f) => f.id), from: fetchFrom, to: end, limit: 5000 }),
        api.plans(), api.weeks(), api.orders(), api.gymPeriods(), api.trips(),
      ]);
      const gym = gymForDate(periods, start);
      const schedule = planFor<SchedulePlan>(plans, 'schedule', start);
      const training = planFor<TrainingPlan>(plans, 'training', start, gym) ?? (gym !== HOME_GYM ? planFor<TrainingPlan>(plans, 'training', start) : null);
      const review = buildReview({ areas, forms, fields, entries, date, today, trips, weeks, orders, schedule: schedule?.content ?? null, training: training?.content ?? null });
      const r2 = (v: number | null) => (v === null ? null : Math.round(v * 100) / 100);
      return {
        ...review,
        timezone: tz,
        kcal_filter: review.kcal_filter ? {
          ...review.kcal_filter,
          compliance: review.kcal_filter.compliance ? { ...review.kcal_filter.compliance, pct: r2(review.kcal_filter.compliance.pct) } : null,
          sleep: { ...review.kcal_filter.sleep, calidad: r2(review.kcal_filter.sleep.calidad), estres: r2(review.kcal_filter.sleep.estres) },
        } : null,
        sections: review.sections.map((sec) => ({ ...sec, metrics: sec.metrics.map((m) => ({ ...m, avg: r2(m.avg), prev: r2(m.prev), delta: r2(m.delta) })) })),
      };
    },
  },
  {
    name: 'lifeos_agenda',
    title: 'Qué toca un día',
    description: 'Agenda de un día según su horario, rutina y menú: bloques con hora, sesión de entreno con ejercicios, comidas con receta, cocina por lotes y entregas, teniendo en cuenta sus días de teletrabajo y fuera de casa de esa semana. La sesión de entreno es la de la rutina del gimnasio de ese día ("gym": el de un periodo en otro gimnasio o, si no, el de casa). Indica qué toca ahora y después si es hoy.',
    inputSchema: {
      type: 'object',
      properties: { date: { type: 'string', description: 'YYYY-MM-DD (por defecto, hoy en su zona horaria).' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { api, now }) {
      const tz = await api.timezone();
      const today = localDate(now, tz);
      const date = str(args.date, 'date') ?? today;
      if (!isDate(date)) throw new ToolError('"date" debe ser YYYY-MM-DD.');
      const [plans, weeks, orders, periods, trips, events] = await Promise.all([api.plans(), api.weeks(), api.orders(), api.gymPeriods(), api.trips(), api.events()]);
      const gym = gymForDate(periods, date);
      const schedule = planFor<SchedulePlan>(plans, 'schedule', date);
      const training = planFor<TrainingPlan>(plans, 'training', date, gym) ?? (gym !== HOME_GYM ? planFor<TrainingPlan>(plans, 'training', date) : null);
      const meals = planFor<MealsPlan>(plans, 'meals', date);
      if (!schedule && !training && !meals) return { date, note: 'Aún no hay planes importados en el dashboard.' };
      const a = agendaFor({ date, schedule: schedule?.content ?? null, training: training?.content ?? null, meals: meals?.content ?? null, weeks, deliveries: orders, trip: tripDayFor(trips, date), events });
      const nn = date === today ? nowAndNext(a.items, localTime(now, tz)) : null;
      const preview = [schedule, training, meals].filter((x) => x?.preview).map((x) => `${PLAN_LABEL[x!.row.kind]} empieza el ${x!.row.valid_from}`);
      return {
        date, weekday: WEEKDAY_NAME[isoWeekday(date)], timezone: tz,
        telework: a.telework, away: a.away, gym,
        ...(a.allDay.length ? { plans_all_day: a.allDay.map((e) => eventSummary(e)) } : {}),
        ...(preview.length ? { preview_only: preview } : {}),
        ...(nn ? { now: nn.now?.title ?? null, next: nn.next ? `${nn.next.start} ${nn.next.title}` : null } : {}),
        items: a.items.map((i) => ({
          start: i.start, end: i.end, title: i.title, detail: i.detail,
          ...(i.training ? { training: { name: i.training.name, kind: i.training.kind, exercises: i.training.exercises.map((x) => x.sets ? `${x.name}: ${x.sets}×${x.reps?.[0]}-${x.reps?.[1]}${x.rir ? ` RIR ${x.rir[0]}-${x.rir[1]}` : ''}` : `${x.name}${x.minutes ? ` ${x.minutes} min` : ''}`) } } : {}),
          ...(i.meal ? { meal: { slot: i.meal.meal.slot, recipe: i.meal.recipe.name, note: i.meal.meal.note } } : {}),
          ...(i.cook ? { cook: i.cook.recipes.map((r) => `${r.recipe.name} × ${r.servings}`) } : {}),
          ...(i.delivery ? { delivery: `${i.delivery.items} productos` } : {}),
          ...(i.event ? { plan: eventSummary(i.event) } : {}),
        })),
      };
    },
  },
  {
    name: 'lifeos_plan',
    title: 'Leer un plan',
    description: 'Devuelve el plan vigente (o el próximo, si aún no ha empezado) de un tipo: schedule (horario por bloques), training (rutina por día con ejercicios, series, reps, RIR, descanso y tipo de carga) o meals (productos con envase y precio, recetas por ración, menú semanal, sesiones de cocina y parámetros del pedido). Incluye el contenido exacto para proponer una versión nueva con lifeos_propose_change (plan.save), y la lista de versiones. Las rutinas van por gimnasio (content.gym; sin él, el de casa "elevate"): "gyms" lista cada gimnasio con su modo (progresion o mantenimiento) y "gym" elige cuál devolver. Cada sesión de pesas guarda "gimnasio"; las líneas de cada gimnasio tienen claves propias, así que su historial va aparte, pero sus series cuentan para el volumen semanal de cada músculo. Las sesiones en modo mantenimiento no deciden escalones ni estancamientos.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['schedule', 'training', 'meals'] },
        date: { type: 'string', description: 'Fecha a la que se refiere, YYYY-MM-DD (por defecto, hoy).' },
        gym: { type: 'string', description: 'Solo training: slug del gimnasio (por defecto, el de casa, "elevate").' },
      },
      required: ['kind'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { api, now }) {
      const kind = str(args.kind, 'kind', true) as PlanKind;
      if (!PLAN_LABEL[kind]) throw new ToolError('"kind" debe ser schedule, training o meals.');
      const date = str(args.date, 'date') ?? localDate(now, await api.timezone());
      if (!isDate(date)) throw new ToolError('"date" debe ser YYYY-MM-DD.');
      const gym = str(args.gym, 'gym') ?? HOME_GYM;
      const [plans, periods] = await Promise.all([api.plans(), kind === 'training' ? api.gymPeriods() : Promise.resolve([] as GymPeriod[])]);
      const cur = planFor<unknown>(plans, kind, date, gym);
      return {
        kind, label: PLAN_LABEL[kind],
        ...(kind === 'training' ? {
          gym,
          gyms: trainingGyms(plans, date).map((g) => ({ gym: g.gym, label: g.label, mode: g.mode, version: g.plan.row.version, valid_from: g.plan.row.valid_from, preview: g.plan.preview })),
          periods: periods.filter((p) => p.date_to >= date).map((p) => ({ id: p.id, gym: p.gym, from: p.date_from, to: p.date_to, note: p.note || undefined })),
        } : {}),
        versions: plans.filter((p) => p.kind === kind).sort((a, b) => b.version - a.version)
          .map((p) => ({ version: p.version, name: p.name, valid_from: p.valid_from, status: p.status, source: p.source, ...(kind === 'training' ? { gym: gymOf(p.content) } : {}) })),
        current: cur ? { version: cur.row.version, name: cur.row.name, valid_from: cur.row.valid_from, preview: cur.preview, summary: planSummary(kind, cur.content), content: cur.content } : null,
      };
    },
  },
  {
    name: 'lifeos_pantry',
    title: 'Despensa y lista de la compra',
    description: 'Stock estimado de cada producto del menú (último recuento + compras − lo que el menú gasta cada día, sin contar los días fuera de casa) y la lista de lo que falta para un pedido con entrega en una fecha, en envases y con coste. Lo pedido y aún no recibido cuenta como si llegara en su fecha. Los productos con buy "tienda" (frescos) no van en el pedido: salen en store, la compra semanal en tienda para el día store_day.',
    inputSchema: {
      type: 'object',
      properties: {
        delivery: { type: 'string', description: 'Día de entrega del próximo pedido, YYYY-MM-DD (por defecto, dentro de 3 días).' },
        store_day: { type: 'string', description: 'Día de la compra de frescos en tienda, YYYY-MM-DD (por defecto, hoy, o el primer día del menú si aún no ha empezado).' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { api, now }) {
      const tz = await api.timezone();
      const today = localDate(now, tz);
      const delivery = str(args.delivery, 'delivery') ?? addDays(today, 3);
      if (!isDate(delivery) || delivery <= today) throw new ToolError('"delivery" debe ser una fecha futura YYYY-MM-DD.');
      const storeDay = str(args.store_day, 'store_day');
      if (storeDay !== undefined && (!isDate(storeDay) || storeDay < today)) throw new ToolError('"store_day" debe ser hoy o una fecha futura YYYY-MM-DD.');
      const [plans, weeks, rawMoves, orders] = await Promise.all([api.plans(), api.weeks(), api.stockMoves(), api.orders()]);
      const meals = planFor<MealsPlan>(plans, 'meals', today);
      if (!meals) return { note: 'Aún no hay menú importado en el dashboard.' };
      const moves: StockMove[] = rawMoves.map((m) => ({ ...m, qty: Number(m.qty), local_date: localDate(new Date(m.occurred_at), tz) }));
      const incoming: StockMove[] = orders.filter((o) => o.status === 'ordered' && o.delivery_date <= delivery)
        .flatMap((o) => o.items.map((i) => ({ product: i.product, kind: 'purchase' as const, qty: i.amount, occurred_at: `${o.delivery_date}T09:00:00Z`, local_date: o.delivery_date })));
      // El consumo sigue el menú que rige cada día (nada antes del primero) y cada lista usa el menú de su día.
      const menu = menuAtFrom(plans);
      const away = awayDates(weeks, addDays(today, -400), addDays(delivery, 60));
      const orderMeals = planFor<MealsPlan>(plans, 'meals', delivery) ?? meals;
      const stock = estimateStock(meals.content, [...moves, ...incoming], today, away, menu);
      const orderStock = orderMeals === meals ? stock : estimateStock(orderMeals.content, [...moves, ...incoming], today, away, menu);
      const list = shoppingList(orderMeals.content, orderStock, today, delivery, { away, menu });
      const day = storeDay ?? (meals.preview ? meals.row.valid_from : today);
      const storeMeals = planFor<MealsPlan>(plans, 'meals', day) ?? meals;
      const storeStock = storeMeals === meals ? stock : estimateStock(storeMeals.content, moves, today, away, menu);
      const store = storeMeals.content.products.some(boughtInStore) ? storeList(storeMeals.content, storeStock, today, day, { away, menu }) : null;
      const line = (l: typeof list.lines[number]) => ({ product: l.product.key, name: l.product.name, packages: l.packages, need: formatQty(l.product, l.need), at_delivery: l.unknown ? 'sin contar' : formatQty(l.product, l.atDelivery), cost: l.cost });
      return {
        today, ...(meals.preview ? { note: `El menú empieza el ${meals.row.valid_from}: hasta entonces no se descuenta nada.` } : {}),
        stock: stock.map((s) => ({ product: s.product.key, name: s.product.name, storage: s.product.storage, estimate: s.qty === null ? null : formatQty(s.product, Math.max(0, s.qty)), counted: s.counted, days_left: s.daysLeft === null ? null : Math.round(s.daysLeft) })),
        shopping: {
          delivery: list.delivery, covers_until: list.until, menu: orderMeals.row.name, total: list.total, min_order: orderMeals.content.min_order ?? null,
          lines: list.lines.filter((l) => l.packages > 0).map(line), other_shops: list.other.filter((l) => l.packages > 0).map(line),
          pending_orders: orders.filter((o) => o.status === 'ordered').map((o) => ({ delivery_date: o.delivery_date, items: o.items.length })),
        },
        ...(store ? { store: { day: store.day, covers_until: store.until, every_days: storeMeals.content.store_every_days ?? 7, menu: storeMeals.row.name, total: store.total, lines: store.lines.filter((l) => l.packages > 0).map(line) } } : {}),
      };
    },
  },
  {
    name: 'lifeos_record_stock',
    title: 'Registrar despensa',
    description: 'Registra recuentos (count: lo que hay ahora), compras (purchase) o ajustes (adjust, con signo, p. ej. algo caducado) de productos del menú, solo cuando él lo pide en el chat. qty en la unidad del producto (g, ml o ud; ver lifeos_plan meals). Usa el mismo request_id para reintentar sin duplicar.',
    inputSchema: {
      type: 'object',
      properties: {
        moves: {
          type: 'array', minItems: 1, maxItems: 100,
          items: {
            type: 'object',
            properties: { product: { type: 'string' }, kind: { type: 'string', enum: ['count', 'purchase', 'adjust'] }, qty: { type: 'number' }, note: { type: 'string' } },
            required: ['product', 'kind', 'qty'], additionalProperties: false,
          },
        },
        request_id: { type: 'string', description: 'UUID para reintentar sin duplicar.' },
      },
      required: ['moves'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(args, { api, newId }) {
      const moves = args.moves as { product: string; kind: string; qty: number }[];
      if (!Array.isArray(moves) || !moves.length) throw new ToolError('Falta "moves".');
      const meals = planFor<MealsPlan>(await api.plans(), 'meals', '9999-12-31');
      const known = new Set((meals?.content.products ?? []).map((p) => p.key));
      const unknown = moves.filter((m) => !known.has(m.product)).map((m) => m.product);
      if (unknown.length) throw new ToolError(`Productos que no están en el menú: ${unknown.join(', ')}. Usa las claves de lifeos_plan meals.`);
      const requestId = str(args.request_id, 'request_id') ?? newId();
      if (!isUuid(requestId)) throw new ToolError('"request_id" debe ser un UUID.');
      const n = await api.rpc<number>('record_stock', { p_moves: moves, p_request_id: requestId });
      return { recorded: n, request_id: requestId };
    },
  },
  {
    name: 'lifeos_set_week',
    title: 'Ajustar una semana',
    description: 'Fija los días de teletrabajo y los días fuera de casa de una semana (1 = lunes … 7 = domingo), cuando él te lo dice. El horario, la cocina corta y la despensa se ajustan solos. Sustituye lo que hubiera para esa semana.',
    inputSchema: {
      type: 'object',
      properties: {
        date: { type: 'string', description: 'Cualquier día de la semana, YYYY-MM-DD.' },
        telework: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 5 } },
        away: { type: 'array', items: { type: 'integer', minimum: 1, maximum: 7 } },
        note: { type: 'string' },
      },
      required: ['date', 'telework'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(args, { api }) {
      const date = str(args.date, 'date', true)!;
      if (!isDate(date)) throw new ToolError('"date" debe ser YYYY-MM-DD.');
      const days = (v: unknown, max: number, name: string) => {
        if (v === undefined) return [];
        if (!Array.isArray(v) || v.some((d) => !Number.isInteger(d) || d < 1 || d > max)) throw new ToolError(`"${name}" debe ser una lista de días 1-${max}.`);
        return [...new Set(v as number[])].sort();
      };
      const telework = days(args.telework, 5, 'telework');
      const away = days(args.away, 7, 'away');
      const ws = weekStart(date);
      await api.rpc('save_week', { p_week_start: ws, p_telework: telework, p_away: away, p_note: str(args.note, 'note') ?? '' });
      const schedule = planFor<SchedulePlan>(await api.plans(), 'schedule', ws);
      return { week_start: ws, ...weekSettings([{ week_start: ws, telework: telework as WeekRow['telework'], away: away as WeekRow['away'], note: '' }], schedule?.content ?? null, ws) };
    },
  },
  {
    name: 'lifeos_set_gym_period',
    title: 'Periodo en otro gimnasio',
    description: 'Registra, cambia o borra un periodo en otro gimnasio (p. ej. "estoy en España del 22 al 25": gym "la_zona"), cuando él te lo dice. Dentro del periodo, cada día usa la sesión de la rutina de ese gimnasio para su día de la semana; fuera, la del gimnasio de casa. Los periodos no se solapan. Para borrar, pasa solo "delete_id" (los ids salen en lifeos_plan kind training).',
    inputSchema: {
      type: 'object',
      properties: {
        gym: { type: 'string', description: 'Slug del gimnasio (el "gym" de su rutina, p. ej. "la_zona").' },
        from: { type: 'string', description: 'Primer día, YYYY-MM-DD.' },
        to: { type: 'string', description: 'Último día (incluido), YYYY-MM-DD.' },
        note: { type: 'string' },
        id: { type: 'string', description: 'Para cambiar un periodo existente.' },
        delete_id: { type: 'string', description: 'Para borrar un periodo.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    async run(args, { api, now }) {
      const del = str(args.delete_id, 'delete_id');
      if (del) {
        await api.rpc('delete_gym_period', { p_id: del });
        return { deleted: del };
      }
      const gym = str(args.gym, 'gym', true)!;
      const from = str(args.from, 'from', true)!;
      const to = str(args.to, 'to', true)!;
      if (!isDate(from) || !isDate(to)) throw new ToolError('"from" y "to" deben ser YYYY-MM-DD.');
      if (to < from) throw new ToolError('"to" no puede ser anterior a "from".');
      const plans = await api.plans();
      const gyms = trainingGyms(plans, from);
      if (!gyms.some((g) => g.gym === gym)) {
        throw new ToolError(`No hay rutina para el gimnasio "${gym}". Gimnasios con rutina: ${gyms.map((g) => g.gym).join(', ') || 'ninguno'}.`);
      }
      const id = await api.rpc<string>('save_gym_period', { p_gym: gym, p_from: from, p_to: to, p_note: str(args.note, 'note') ?? '', p_id: str(args.id, 'id') ?? null });
      const today = localDate(now, await api.timezone());
      return { id, gym, from, to, note: 'Esos días el entreno y la agenda usan la rutina de ese gimnasio.', ...(to < today ? { warning: 'El periodo ya ha pasado.' } : {}) };
    },
  },
  {
    name: 'lifeos_trip',
    title: 'Viajes a España',
    description: 'Sin argumentos: viajes próximos con su checklist (maleta, burrito, pedido de Migros…) y qué cambia cada día. Con "date_from" y "date_to" (y las horas): vista previa de un viaje SIN guardar, con exactamente lo que le saldría en el dashboard (días fuera de casa, gimnasio de allí, teletrabajo, noches, vuelta normal o exprés, avisos). Para crearlo, usa lifeos_set_trip cuando él lo pida.',
    inputSchema: { type: 'object', properties: tripProps(), additionalProperties: false },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { api, now }) {
      const tz = await api.timezone();
      const today = localDate(now, tz);
      const trips = await api.trips();
      if (args.date_from === undefined && args.date_to === undefined) {
        const next = upcomingTrips(trips, today);
        return {
          today,
          trips: next.map((t) => ({
            ...summarize(planOfRow(t)),
            id: t.id, kind: t.kind, from: t.date_from, to: t.date_to, gym: t.gym ? { slug: t.gym, from: t.gym_from, to: t.gym_to } : null,
            away_dates: t.away_dates, remote_dates: t.remote_dates, night_dates: t.night_dates,
            maleta: t.packed_at ? { prendas: (t.packed ?? []).length, llegado: Boolean(t.arrived_at), vuelto: Boolean(t.returned_at) } : null,
            checklist: checklistStatus(t, today).map((c) => ({ key: c.key, label: c.label, detail: c.detail, due: c.due, done: c.done, due_now: c.due_now })),
          })),
          ...(next.length ? {} : { note: 'No hay viajes próximos.' }),
        };
      }
      const input = tripInput(args);
      const errors = validateTripInput(input);
      if (errors.length) throw new ToolError(errors.join(' '));
      const plan = deriveTrip(input);
      const [plans, orders, periods] = await Promise.all([api.plans(), api.orders(), api.gymPeriods()]);
      const schedule = planFor<SchedulePlan>(plans, 'schedule', input.date_from);
      const warnings = tripWarnings(plan, { trips, periods, orders, schedule: schedule?.content ?? null, gyms: trainingGyms(plans, input.date_from).map((g) => g.gym) });
      return { preview: true, saved: false, ...summarize(plan), warnings: [...plan.warnings, ...warnings] };
    },
  },
  {
    name: 'lifeos_set_trip',
    title: 'Crear o cancelar un viaje',
    description: 'Cuando él te lo pide en el chat: crea un viaje (mismos campos que lifeos_trip; aplica gimnasio de allí, días fuera, teletrabajo y noches de una vez y de forma atómica, con las reglas por defecto) o lo cancela con "cancel_id" (deshace solo lo que el viaje añadió, sin tocar lo que él cambió a mano). Antes enséñale la vista previa de lifeos_trip. Si falta la hora de salida, pídesela: no la inventes.',
    inputSchema: {
      type: 'object',
      properties: { ...tripProps(), cancel_id: { type: 'string', description: 'Id del viaje a cancelar (sale en lifeos_trip).' }, request_id: { type: 'string', description: 'UUID para que reintentar no duplique.' } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    async run(args, { api, newId }) {
      const cancel = str(args.cancel_id, 'cancel_id');
      if (cancel) {
        if (!isUuid(cancel)) throw new ToolError('"cancel_id" debe ser un UUID de lifeos_trip.');
        await api.rpc('cancel_trip', { p_id: cancel });
        return { cancelled: cancel, note: 'Se ha deshecho lo que añadió el viaje; lo que cambiaste a mano se queda.' };
      }
      const input = tripInput(args);
      const errors = validateTripInput(input);
      if (errors.length) throw new ToolError(errors.join(' '));
      const plan = deriveTrip(input);
      const [plans, weeks, trips, orders, periods] = await Promise.all([api.plans(), api.weeks(), api.trips(), api.orders(), api.gymPeriods()]);
      const schedule = planFor<SchedulePlan>(plans, 'schedule', input.date_from);
      const warnings = tripWarnings(plan, { trips, periods, orders, schedule: schedule?.content ?? null, gyms: trainingGyms(plans, input.date_from).map((g) => g.gym) });
      if (warnings.some((w) => /^Choca con/.test(w))) throw new ToolError(warnings.filter((w) => /^Choca con/.test(w)).join(' '));
      if (plan.gym_from && input.gym && !trainingGyms(plans, input.date_from).some((g) => g.gym === input.gym)) {
        throw new ToolError(`No hay rutina para el gimnasio "${input.gym}". Gimnasios con rutina: ${trainingGyms(plans, input.date_from).map((g) => g.gym).join(', ') || 'ninguno'}.`);
      }
      const requestId = str(args.request_id, 'request_id') ?? newId();
      if (!isUuid(requestId)) throw new ToolError('"request_id" debe ser un UUID.');
      const id = await api.rpc<string>('save_trip', { p_trip: tripPayload(plan, weeks, schedule?.content ?? null), p_request_id: requestId, p_id: null });
      return { id, request_id: requestId, ...summarize(plan), warnings: [...plan.warnings, ...warnings] };
    },
  },
  {
    name: 'lifeos_events',
    title: 'Planes puntuales',
    description: 'Los planes puntuales que él te ha contado (comidas y cenas con gente, citas, compromisos) y sus viajes, en un rango de fechas: lo mismo que ve en su calendario mensual. No incluye la rutina diaria. Por defecto, de hoy a 60 días.',
    inputSchema: {
      type: 'object',
      properties: {
        from: { type: 'string', description: 'Desde YYYY-MM-DD (por defecto, hoy).' },
        to: { type: 'string', description: 'Hasta YYYY-MM-DD (por defecto, 60 días después de "from").' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { api, now }) {
      const tz = await api.timezone();
      const from = str(args.from, 'from') ?? localDate(now, tz);
      const to = str(args.to, 'to') ?? addDays(from, 60);
      if (!isDate(from) || !isDate(to)) throw new ToolError('"from" y "to" deben ser YYYY-MM-DD.');
      if (to < from) throw new ToolError('"to" no puede ser anterior a "from".');
      const [events, trips] = await Promise.all([api.events(), api.trips()]);
      return {
        from, to,
        plans: eventsBetween(events, from, to).map((e) => eventSummary(e)),
        trips: trips.filter((t) => t.status !== 'cancelled' && t.date_from <= to && t.date_to >= from)
          .map((t) => ({ id: t.id, kind: t.kind, from: t.date_from, to: t.date_to })),
      };
    },
  },
  {
    name: 'lifeos_set_event',
    title: 'Crear, corregir o cancelar un plan puntual',
    description: 'Cuando él te lo pide en el chat: apunta un plan puntual en su calendario (comida o cena con gente, cita, compromiso…), lo corrige (con "id") o lo cancela (con "cancel_id"). Sale en su calendario mensual, en la agenda del día y en Hoy. Usa "date" para un solo día (con "start_time" opcional) o "date_from" y "date_to" para varios días seguidos (sin hora). No inventes datos: si falta el día, pregúntaselo. Los viajes a España NO van aquí (lifeos_set_trip); la rutina diaria tampoco. Antes de crear, mira lifeos_events por si ya está.',
    inputSchema: {
      type: 'object',
      properties: {
        title: { type: 'string', description: 'Nombre corto, p. ej. "Cena con Pablo".' },
        kind: { type: 'string', enum: [...EVENT_KINDS], description: 'social = quedada; comida = comida o cena con gente o fuera; cita = médico, gestión…; trabajo; otro (por defecto).' },
        date: { type: 'string', description: 'Un solo día, YYYY-MM-DD.' },
        date_from: { type: 'string', description: 'Primer día, YYYY-MM-DD (varios días).' },
        date_to: { type: 'string', description: 'Último día, YYYY-MM-DD (incluido).' },
        start_time: { type: 'string', description: 'Hora de inicio HH:MM (solo un día; sin hora = todo el día).' },
        end_time: { type: 'string', description: 'Hora de fin HH:MM.' },
        place: { type: 'string' },
        note: { type: 'string' },
        id: { type: 'string', description: 'Para corregir un plan existente (sale en lifeos_events); se reemplazan todos sus campos.' },
        cancel_id: { type: 'string', description: 'Para cancelar un plan.' },
        request_id: { type: 'string', description: 'UUID para que reintentar no duplique.' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: false, openWorldHint: false },
    async run(args, { api, now, newId }) {
      const cancel = str(args.cancel_id, 'cancel_id');
      if (cancel) {
        if (!isUuid(cancel)) throw new ToolError('"cancel_id" debe ser un UUID de lifeos_events.');
        await api.rpc('cancel_event', { p_id: cancel });
        return { cancelled: cancel, note: 'El plan queda cancelado y deja de salir en su calendario y su agenda.' };
      }
      const single = str(args.date, 'date');
      const from = single ?? str(args.date_from, 'date_from', true)!;
      const to = single ?? str(args.date_to, 'date_to') ?? from;
      if (single && (args.date_from !== undefined || args.date_to !== undefined)) throw new ToolError('Usa "date" o "date_from"/"date_to", no ambos.');
      const kind = (str(args.kind, 'kind') ?? 'otro') as EventKind;
      const input: EventInput = {
        title: str(args.title, 'title', true)!, kind, date_from: from, date_to: to,
        start_time: str(args.start_time, 'start_time') ?? null, end_time: str(args.end_time, 'end_time') ?? null,
        place: str(args.place, 'place') ?? '', note: str(args.note, 'note') ?? '',
      };
      const errors = validateEventInput(input);
      if (errors.length) throw new ToolError(errors.join(' '));
      const id = str(args.id, 'id');
      if (id && !isUuid(id)) throw new ToolError('"id" debe ser un UUID de lifeos_events.');
      const existing = await api.events();
      const same = existing.find((e) => e.status !== 'cancelled' && e.id !== id && e.date_from === from && e.date_to === to && e.title.trim().toLowerCase() === input.title.trim().toLowerCase());
      if (same) throw new ToolError(`Ya hay un plan "${same.title}" ese día (id ${same.id}). Si quieres cambiarlo, pasa "id"; si no, no lo dupliques.`);
      const requestId = str(args.request_id, 'request_id') ?? newId();
      if (!isUuid(requestId)) throw new ToolError('"request_id" debe ser un UUID.');
      const savedId = await api.rpc<string>('save_event', { p_event: eventPayload(input), p_request_id: requestId, p_id: id ?? null });
      const today = localDate(now, await api.timezone());
      const warnings: string[] = [];
      if (to < today) warnings.push('El plan ya ha pasado.');
      const trips = (await api.trips()).filter((t) => t.status !== 'cancelled' && t.date_from <= to && t.date_to >= from);
      if (trips.length) warnings.push(`Cae durante su viaje del ${trips[0].date_from} al ${trips[0].date_to}.`);
      return { id: savedId, request_id: requestId, plan: eventSummary({ ...input, id: savedId, status: 'planned', start_time: hhmm(input.start_time), end_time: hhmm(input.end_time) } as EventRow), ...(warnings.length ? { warnings } : {}) };
    },
  },
  {
    name: 'lifeos_entries',
    title: 'Leer registros',
    description: 'Devuelve los registros vigentes (sin versiones corregidas ni borradas) de un área o formulario y un rango de fechas, con valores en bruto y legibles.',
    inputSchema: {
      type: 'object',
      properties: {
        area: { type: 'string', description: 'Slug del área (p. ej. "sueno"). Opcional.' },
        form: { type: 'string', description: 'Slug del formulario dentro del área. Requiere "area".' },
        from: { type: 'string', description: 'Desde YYYY-MM-DD (por defecto, hace 14 días).' },
        to: { type: 'string', description: 'Hasta YYYY-MM-DD (por defecto, hoy).' },
        limit: { type: 'integer', minimum: 1, maximum: 500, description: 'Máximo de registros (por defecto 100).' },
      },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { api, now }) {
      const tz = await api.timezone();
      const to = str(args.to, 'to') ?? localDate(now, tz);
      const from = str(args.from, 'from') ?? addDays(to, -13);
      if (!isDate(from) || !isDate(to)) throw new ToolError('"from" y "to" deben ser YYYY-MM-DD.');
      const limit = Math.min(Math.max(Number(args.limit ?? 100) || 100, 1), 500);
      const { areas, forms, fields } = await loadStructure(api);
      let formIds: string[] | undefined;
      const areaSlug = str(args.area, 'area');
      const formSlug = str(args.form, 'form');
      if (formSlug && !areaSlug) throw new ToolError('"form" requiere "area".');
      if (areaSlug) {
        const area = areas.find((a) => a.slug === areaSlug);
        if (!area) throw new ToolError(`No existe el área "${areaSlug}".`);
        formIds = forms.filter((f) => f.area_id === area.id && (!formSlug || f.slug === formSlug)).map((f) => f.id);
        if (formSlug && !formIds.length) throw new ToolError(`No existe el formulario "${formSlug}" en "${areaSlug}".`);
      }
      const entries = await api.entries({ formIds, from, to, limit });
      return {
        from,
        to,
        count: entries.length,
        truncated: entries.length >= limit,
        entries: entries.map((e) => {
          const form = forms.find((f) => f.id === e.form_id);
          const area = areas.find((a) => a.id === form?.area_id);
          return {
            entry_id: e.id,
            area: area?.slug,
            form: form?.slug,
            local_date: e.local_date,
            occurred_at: e.occurred_at,
            data: e.data,
            readable: readableEntry(e, fields),
            note: e.note || undefined,
            source: e.source,
            quality: e.quality,
          };
        }),
      };
    },
  },
  {
    name: 'lifeos_add_entry',
    title: 'Registrar datos',
    description: 'Guarda un registro nuevo en un formulario. La base de datos valida tipos, rangos y obligatorios y rechaza claves desconocidas. Usa las claves de lifeos_structure.',
    inputSchema: {
      type: 'object',
      properties: {
        area: { type: 'string' },
        form: { type: 'string' },
        data: { type: 'object', description: 'Valores por clave de campo. Tablas: lista de objetos por columna.' },
        local_date: { type: 'string', description: 'Día al que pertenece (YYYY-MM-DD). Por defecto, hoy.' },
        occurred_at: { type: 'string', description: 'Momento ISO 8601. Por defecto, ahora.' },
        note: { type: 'string' },
        quality: { type: 'string', enum: ['manual', 'estimated'], description: 'manual (lo dijo él) o estimated (estimación).' },
        request_id: { type: 'string', description: 'UUID para reintentos seguros: el mismo request_id nunca duplica.' },
      },
      required: ['area', 'form', 'data'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(args, { api, newId }) {
      const { form } = await resolveForm(api, str(args.area, 'area', true)!, str(args.form, 'form', true)!);
      if (!args.data || typeof args.data !== 'object' || Array.isArray(args.data)) throw new ToolError('"data" debe ser un objeto.');
      const requestId = str(args.request_id, 'request_id') ?? newId();
      if (!isUuid(requestId)) throw new ToolError('"request_id" debe ser un UUID.');
      const localDateArg = str(args.local_date, 'local_date');
      if (localDateArg && !isDate(localDateArg)) throw new ToolError('"local_date" debe ser YYYY-MM-DD.');
      const id = await api.rpc<string>('add_entry', {
        p_form_id: form.id,
        p_values: args.data,
        p_request_id: requestId,
        p_occurred_at: str(args.occurred_at, 'occurred_at') ?? null,
        p_local_date: localDateArg ?? null,
        p_note: str(args.note, 'note') ?? '',
        p_quality: str(args.quality, 'quality') ?? 'manual',
        p_supersedes_id: null,
      });
      return { saved: true, entry_id: id, request_id: requestId };
    },
  },
  {
    name: 'lifeos_correct_entry',
    title: 'Corregir un registro',
    description: 'Sustituye un registro por una versión nueva con todos sus valores (los que no envíes desaparecen de la versión vigente). La versión anterior queda en el historial.',
    inputSchema: {
      type: 'object',
      properties: {
        entry_id: { type: 'string' },
        data: { type: 'object', description: 'Valores completos de la nueva versión.' },
        note: { type: 'string' },
        quality: { type: 'string', enum: ['manual', 'estimated'] },
        request_id: { type: 'string' },
      },
      required: ['entry_id', 'data'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: true, openWorldHint: false },
    async run(args, { api, newId }) {
      const entryId = str(args.entry_id, 'entry_id', true)!;
      if (!isUuid(entryId)) throw new ToolError('"entry_id" debe ser un UUID.');
      const [prev] = await api.entries({ ids: [entryId], limit: 1 });
      if (!prev) throw new ToolError('Ese registro no existe o ya no es la versión vigente.');
      const requestId = str(args.request_id, 'request_id') ?? newId();
      const id = await api.rpc<string>('add_entry', {
        p_form_id: prev.form_id,
        p_values: args.data,
        p_request_id: requestId,
        p_occurred_at: prev.occurred_at,
        p_local_date: prev.local_date,
        p_note: str(args.note, 'note') ?? prev.note,
        p_quality: str(args.quality, 'quality') ?? (prev.quality === 'measured' ? 'manual' : prev.quality),
        p_supersedes_id: entryId,
      });
      return { saved: true, entry_id: id, replaces: entryId };
    },
  },
  {
    name: 'lifeos_delete_entry',
    title: 'Borrar un registro',
    description: 'Anula un registro (deja de contar; queda en el historial). Solo si él lo pide.',
    inputSchema: {
      type: 'object',
      properties: { entry_id: { type: 'string' }, note: { type: 'string' }, request_id: { type: 'string' } },
      required: ['entry_id'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: true, idempotentHint: true, openWorldHint: false },
    async run(args, { api, newId }) {
      const entryId = str(args.entry_id, 'entry_id', true)!;
      if (!isUuid(entryId)) throw new ToolError('"entry_id" debe ser un UUID.');
      await api.rpc('void_entry', { p_entry_id: entryId, p_request_id: str(args.request_id, 'request_id') ?? newId(), p_note: str(args.note, 'note') ?? '' });
      return { deleted: true, entry_id: entryId };
    },
  },
  {
    name: 'lifeos_propose_change',
    title: 'Proponer un cambio de estructura',
    description:
      'Crea una propuesta que él aprueba o rechaza en el dashboard; nada cambia hasta entonces. Usa los identificadores de lifeos_structure (slugs y claves); si lo indicado ya existe, la propuesta lo modifica. '
      + 'kind y payload: '
      + 'area.save {slug, name, description?, icon?, sort_order?}; '
      + 'form.save {area, slug, name, description?, cadence (daily|weekly|biweekly|monthly|per_session|free), sort_order?, fields?: [campo…]} crea o modifica el cuestionario y sus campos de una vez; '
      + 'field.save {area, form, key, label, type, help?, unit?, min?, max?, step?, options? [{value,label}], columns? [{key,label,type,unit?,min?,max?,required?,options?}], required?, on_overview?, sort_order?}; '
      + 'form.archive {area, form}; field.archive {area, form, key}; note {text} para una recomendación sin cambios; '
      + 'plan.save {kind (schedule|training|meals), name, valid_from YYYY-MM-DD, content} crea una versión nueva y completa de un plan (parte de lifeos_plan y cambia solo lo necesario; content con el mismo formato). '
      + 'Tipos: number, integer, scale, boolean, text, choice, multi, date, time, duration (minutos), table. Los slugs de área y cuestionario van en minúsculas con guiones (pruebas-flexibilidad); las claves de campo, en minúsculas con guiones bajos (hombro_izq). La clave y el tipo de un campo existente no cambian: archívalo y crea otro.',
    inputSchema: {
      type: 'object',
      properties: {
        kind: { type: 'string', enum: ['area.save', 'form.save', 'field.save', 'form.archive', 'field.archive', 'plan.save', 'note'] },
        payload: { type: 'object' },
        rationale: { type: 'string', description: 'Por qué, en una o dos frases, para que él decida.' },
      },
      required: ['kind', 'payload', 'rationale'],
      additionalProperties: false,
    },
    annotations: { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false },
    async run(args, { api }) {
      if (args.kind === 'plan.save') {
        const x = (args.payload ?? {}) as Record<string, unknown>;
        if (!PLAN_LABEL[x.kind as PlanKind]) throw new ToolError('plan.save: kind debe ser schedule, training o meals.');
        if (typeof x.name !== 'string' || !x.name.trim()) throw new ToolError('plan.save: falta name.');
        if (typeof x.valid_from !== 'string' || !isDate(x.valid_from)) throw new ToolError('plan.save: valid_from debe ser YYYY-MM-DD.');
        const errors = validatePlan(x.kind as PlanKind, x.content);
        if (errors.length) throw new ToolError(`plan.save: el plan no es válido:\n- ${errors.slice(0, 20).join('\n- ')}`);
      }
      // Mismas reglas que la base de datos: mejor avisar ahora que al aprobar (el 8-dic falló una así).
      if (args.kind === 'area.save' || args.kind === 'form.save' || args.kind === 'field.save') {
        const x = (args.payload ?? {}) as Record<string, unknown>;
        const errors = structureNameErrors(args.kind, x);
        if (errors.length) throw new ToolError(`${args.kind}: ${errors.join(' ')}`);
      }
      const id = await api.rpc<string>('create_proposal', {
        p_kind: str(args.kind, 'kind', true),
        p_payload: args.payload,
        p_rationale: str(args.rationale, 'rationale', true),
      });
      return { proposal_id: id, status: 'pending', next: 'martagon la aprueba o rechaza en el dashboard (Propuestas).' };
    },
  },
  {
    name: 'lifeos_proposals',
    title: 'Ver propuestas',
    description: 'Lista propuestas y su estado (pending, applied, rejected, failed, expired).',
    inputSchema: {
      type: 'object',
      properties: { status: { type: 'string', enum: ['pending', 'applied', 'rejected', 'failed', 'expired'] }, limit: { type: 'integer', minimum: 1, maximum: 100 } },
      additionalProperties: false,
    },
    annotations: { readOnlyHint: true, openWorldHint: false },
    async run(args, { api }) {
      const list = await api.proposals({ status: str(args.status, 'status'), limit: Math.min(Number(args.limit ?? 20) || 20, 100) });
      return list.map((p) => ({ proposal_id: p.id, kind: p.kind, status: p.status, rationale: p.rationale, payload: p.payload, created_at: p.created_at, result: p.result }));
    },
  },
];

function ok(id: JsonRpcResponse['id'], result: unknown): JsonRpcResponse {
  return { jsonrpc: '2.0', id, result };
}
function fail(id: JsonRpcResponse['id'], code: number, message: string): JsonRpcResponse {
  return { jsonrpc: '2.0', id, error: { code, message } };
}

/** Traduce los errores de la base de datos (en inglés) para que Claude se los explique bien a él. */
export function explainDbError(message: string): string {
  const m = message.replace(/^.*?ERROR:\s*/, '');
  if (/use api\.create_proposal/.test(m)) return 'No permitido para Claude: cambia la estructura con lifeos_propose_change.';
  if (/not authorized/.test(m)) return 'Sin permiso: la cuenta conectada no es la del dueño.';
  return `La base de datos rechazó el registro: ${m}`;
}

async function callTool(params: Record<string, unknown> | undefined, ctx: Ctx) {
  const name = params?.name;
  const tool = TOOLS.find((t) => t.name === name);
  if (!tool) throw Object.assign(new Error(`Unknown tool: ${String(name)}`), { rpcCode: -32602 });
  const args = (params?.arguments ?? {}) as Record<string, unknown>;
  try {
    const result = await tool.run(args, ctx);
    return {
      content: [{ type: 'text', text: JSON.stringify(result, null, 2) }],
      structuredContent: Array.isArray(result) ? { items: result } : (result as Json),
      isError: false,
    };
  } catch (e) {
    const msg = e instanceof ToolError ? e.message : explainDbError(e instanceof Error ? e.message : String(e));
    return { content: [{ type: 'text', text: msg }], isError: true };
  }
}

export async function handleMessage(msg: JsonRpcRequest, ctx: Ctx): Promise<JsonRpcResponse | null> {
  const isNotification = msg.id === undefined;
  if (msg?.jsonrpc !== '2.0' || typeof msg.method !== 'string') {
    return isNotification ? null : fail(msg?.id ?? null, -32600, 'Invalid Request');
  }
  if (isNotification) return null;
  const id = msg.id ?? null;
  try {
    switch (msg.method) {
      case 'initialize': {
        const requested = String(msg.params?.protocolVersion ?? '');
        return ok(id, {
          protocolVersion: SUPPORTED_PROTOCOLS.includes(requested) ? requested : SUPPORTED_PROTOCOLS[0],
          capabilities: { tools: { listChanged: false } },
          serverInfo: SERVER_INFO,
          instructions: INSTRUCTIONS,
        });
      }
      case 'ping':
        return ok(id, {});
      case 'tools/list':
        return ok(id, {
          tools: TOOLS.map(({ name, title, description, inputSchema, annotations }) => ({ name, title, description, inputSchema, annotations })),
        });
      case 'tools/call':
        return ok(id, await callTool(msg.params, ctx));
      default:
        return fail(id, -32601, `Method not found: ${msg.method}`);
    }
  } catch (e) {
    const code = (e as { rpcCode?: number }).rpcCode ?? -32603;
    return fail(id, code, e instanceof Error ? e.message : 'Internal error');
  }
}

/** Procesa el cuerpo de un POST (mensaje único o lote). Devuelve null si no hay respuesta (solo notificaciones). */
export async function handleBody(body: unknown, ctx: Ctx): Promise<unknown | null> {
  if (Array.isArray(body)) {
    const out = (await Promise.all(body.map((m) => handleMessage(m as JsonRpcRequest, ctx)))).filter(Boolean);
    return out.length ? out : null;
  }
  return handleMessage(body as JsonRpcRequest, ctx);
}

const SLUG = /^[a-z0-9]+(-[a-z0-9]+)*$/;
const KEY = /^[a-z][a-z0-9_]{0,39}$/;

/** Slugs con guiones y claves con guiones bajos, como exigen core.area, core.form y core.field. */
export function structureNameErrors(kind: string, x: Record<string, unknown>): string[] {
  const out: string[] = [];
  const slug = (v: unknown, what: string) => {
    if (typeof v === 'string' && (!SLUG.test(v) || v.length > 40)) out.push(`El slug ${what} «${v}» solo admite minúsculas, números y guiones (p. ej. pruebas-flexibilidad).`);
  };
  const key = (v: unknown) => {
    if (typeof v === 'string' && !KEY.test(v)) out.push(`La clave «${v}» debe empezar por letra y llevar solo minúsculas, números y guiones bajos (p. ej. hombro_izq).`);
  };
  if (kind === 'area.save') slug(x.slug, 'del área');
  if (kind === 'form.save') {
    slug(x.slug, 'del cuestionario');
    if (Array.isArray(x.fields)) for (const f of x.fields as Record<string, unknown>[]) key(f?.key);
  }
  if (kind === 'field.save') key(x.key);
  return out;
}
