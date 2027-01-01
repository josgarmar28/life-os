-- LIFE OS · Agua y sal: objetivos y aviso para beber (el cuestionario va en 20270101000001).
--
-- Pide martagon el 1-ene-2027 (hilo "Controlar agua y sal con recordatorios"):
--  * Registrar el agua a lo largo del día (un toque = un registro) y la sal, en Nutrición.
--  * Un aviso para beber si lleva tiempo sin registrar agua.
--
-- Cómo queda montado:
--  * Objetivos en core.setting (water_goal_ml, salt_ref_g). Son REFERENCIAS editables, no prescripciones.
--  * El aviso «agua» es un tercer recordatorio de core.push_reminder: ventana (de at_time a until_time),
--    cada every_min minutos desde el último registro de agua (o desde el inicio de la ventana), y deja
--    de avisar cuando llega al objetivo del día. Respeta la pausa de los avisos.

---------------------------------------------------------------------------
-- Objetivos (referencias editables por el dueño)
---------------------------------------------------------------------------

-- Agua: 2,5 L de bebida al día (EFSA: ingesta adecuada total de agua 2,5 L para hombres, de la que ≈ 20 %
-- llega con la comida). Sal: 5 g/día como referencia (OMS). Sus notas de nutrición dicen «sin restricción;
-- orina clara»: estos números no restringen nada, solo sirven de regla para las barras y los avisos.
insert into core.setting (key, value) values ('water_goal_ml', '2500'), ('salt_ref_g', '5') on conflict (key) do nothing;

create or replace function api.whoami() returns jsonb
language sql stable security definer set search_path = pg_catalog, core as
$$
  select jsonb_build_object('is_owner', core.is_owner(), 'actor', core.actor(), 'timezone', core.timezone(),
    'tracking_from', (select value #>> '{}' from core.setting where key = 'tracking_from'),
    'water_goal_ml', (select (value #>> '{}')::integer from core.setting where key = 'water_goal_ml'),
    'salt_ref_g', (select (value #>> '{}')::numeric from core.setting where key = 'salt_ref_g'));
$$;

create function api.save_hydration_goals(p_water_ml integer, p_salt_g numeric) returns void
language plpgsql security definer set search_path = pg_catalog, core as
$$
begin
  perform core.require_owner(false);
  if p_water_ml is null or p_water_ml not between 500 and 8000 then
    raise exception 'water goal must be between 500 and 8000 ml';
  end if;
  if p_salt_g is null or p_salt_g not between 1 and 30 then
    raise exception 'salt reference must be between 1 and 30 g';
  end if;
  insert into core.setting (key, value, updated_at) values ('water_goal_ml', to_jsonb(p_water_ml), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  insert into core.setting (key, value, updated_at) values ('salt_ref_g', to_jsonb(p_salt_g), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  perform core.audit('hydration.goals', 'core.setting', 'water_goal_ml', jsonb_build_object('water_ml', p_water_ml, 'salt_g', p_salt_g));
end
$$;

revoke execute on function api.save_hydration_goals(integer, numeric) from public;
grant execute on function api.save_hydration_goals(integer, numeric) to authenticated;

---------------------------------------------------------------------------
-- Aviso para beber
---------------------------------------------------------------------------

alter table core.push_reminder drop constraint push_reminder_key_check;
alter table core.push_reminder add constraint push_reminder_key_check check (key in ('dia', 'semana', 'agua'));
-- Solo el aviso «agua» usa estas dos: hasta qué hora avisa y cada cuántos minutos sin registrar agua.
alter table core.push_reminder add column until_time time not null default '19:00';
alter table core.push_reminder add column every_min integer not null default 120 check (every_min between 30 and 480);

-- Por defecto: de 06:00 a 19:00 (se acuesta a las 20:30, alarma a las 05:00), si lleva 2 h sin registrar.
insert into core.push_reminder (key, at_time, until_time, every_min, days)
values ('agua', '06:00', '19:00', 120, array[1, 2, 3, 4, 5, 6, 7]) on conflict (key) do nothing;

-- Último aviso de agua enviado (los demás salen una vez al día y van en push_log).
create table core.push_nudge (
  key      text primary key check (key in ('agua')),
  sent_at  timestamptz not null
);
alter table core.push_nudge enable row level security;
revoke all on core.push_nudge from public;

create or replace function api.push_settings() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, core as
$$
begin
  perform core.require_owner(false);
  return jsonb_build_object(
    'public_key', (select public_key from core.push_config),
    'paused_until', (select paused_until from core.push_config),
    'subscriptions', coalesce((select jsonb_agg(jsonb_build_object('id', id, 'endpoint', endpoint, 'label', label,
        'created_at', created_at, 'last_ok_at', last_ok_at) order by created_at) from core.push_subscription), '[]'::jsonb),
    'reminders', (select jsonb_agg(jsonb_build_object('key', key, 'enabled', enabled, 'at', to_char(at_time, 'HH24:MI'),
        'until', to_char(until_time, 'HH24:MI'), 'every_min', every_min, 'days', days) order by case key when 'dia' then 1 when 'semana' then 2 else 3 end) from core.push_reminder));
end
$$;

drop function api.save_push_reminder(text, boolean, time, smallint[]);
create function api.save_push_reminder(p_key text, p_enabled boolean, p_at time, p_days smallint[],
                                       p_until time default null, p_every_min integer default null) returns void
language plpgsql security definer set search_path = pg_catalog, core as
$$
begin
  perform core.require_owner(false);
  if p_key = 'agua' and p_until is not null and p_until <= p_at then
    raise exception 'until must be after the start';
  end if;
  update core.push_reminder
     set enabled = p_enabled, at_time = p_at, days = (select array_agg(distinct d order by d) from unnest(p_days) d),
         until_time = coalesce(p_until, until_time), every_min = coalesce(p_every_min, every_min), updated_at = now()
   where key = p_key;
  if not found then
    raise exception 'reminder not found';
  end if;
  perform core.audit('push.reminder', 'core.push_reminder', p_key,
    jsonb_build_object('enabled', p_enabled, 'at', p_at, 'days', p_days, 'until', p_until, 'every_min', p_every_min));
end
$$;

revoke execute on function api.save_push_reminder(text, boolean, time, smallint[], time, integer) from public;
grant execute on function api.save_push_reminder(text, boolean, time, smallint[], time, integer) to authenticated;

create or replace function api.push_claim(p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = pg_catalog, core as
$$
declare
  v_tz      text := core.timezone();
  v_local   timestamp := p_now at time zone v_tz;
  v_date    date := v_local::date;
  v_out     jsonb := '[]'::jsonb;
  v_missing text;
  v_form    uuid;
  v_goal    integer;
  v_total   numeric;
  v_drink   timestamp;
  v_sent    timestamp;
  v_ref     timestamp;
  v_mins    integer;
  w         core.push_reminder%rowtype;
  r         record;
begin
  -- En pausa: no sale nada (ni se anota) antes del día indicado; ese día se reanudan solos.
  if exists (select 1 from core.push_config where paused_until is not null and v_date < paused_until) then
    return v_out;
  end if;
  for r in
    select * from core.push_reminder
     where enabled
       and key <> 'agua'
       and extract(isodow from v_local)::smallint = any (days)
       and v_local >= v_date + at_time
       and v_local < v_date + at_time + interval '2 hours'
     order by key
  loop
    insert into core.push_log (key, local_date) values (r.key, v_date) on conflict do nothing;
    if not found then
      continue;
    end if;
    if r.key = 'dia' then
      -- Lo que falta de la mañana: peso y registro de mañana (si existen, están activos y son diarios).
      select string_agg(f.name, ' y ' order by m.o) into v_missing
        from (values (1, 'cuerpo', 'peso'), (2, 'sueno', 'manana')) m (o, area, form)
        join core.area a on a.slug = m.area and a.status = 'active'
        join core.form f on f.area_id = a.id and f.slug = m.form and f.status = 'active' and f.cadence = 'daily'
       where not exists (
         select 1 from core.entry e
          where e.form_id = f.id and e.local_date = v_date and not e.is_void
            and not exists (select 1 from core.entry n where n.supersedes_id = e.id));
      if v_missing is not null then
        v_out := v_out || jsonb_build_object('key', 'dia', 'title', 'Empezar el día', 'body', 'Falta: ' || v_missing || '.',
          'url', '/', 'tag', 'dia');
      end if;
    elsif r.key = 'semana' then
      v_out := v_out || jsonb_build_object('key', 'semana', 'title', 'Revisión semanal',
        'body', '30 min: hecho frente a planeado y la semana que viene.', 'url', '/semana', 'tag', 'semana');
    end if;
  end loop;

  -- Agua: dentro de la ventana, si pasaron every_min minutos desde el último registro de agua de hoy, el
  -- último aviso o el inicio de la ventana (lo más reciente), y aún no ha llegado al objetivo del día.
  select * into w from core.push_reminder
   where key = 'agua' and enabled
     and extract(isodow from v_local)::smallint = any (days)
     and v_local >= v_date + at_time and v_local < v_date + until_time;
  if found then
    select f.id into v_form from core.form f
      join core.area a on a.id = f.area_id and a.slug = 'nutricion' and a.status = 'active'
     where f.slug = 'hidratacion' and f.status = 'active';
    if v_form is not null then
      select coalesce(sum((e.data ->> 'agua_ml')::numeric), 0), max(e.occurred_at at time zone v_tz)
        into v_total, v_drink
        from core.entry e
       where e.form_id = v_form and e.local_date = v_date and not e.is_void and e.data ? 'agua_ml'
         and not exists (select 1 from core.entry n where n.supersedes_id = e.id);
      select coalesce((value #>> '{}')::integer, 2500) into v_goal from core.setting where key = 'water_goal_ml';
      v_goal := coalesce(v_goal, 2500);
      select sent_at at time zone v_tz into v_sent from core.push_nudge where key = 'agua';
      v_ref := greatest(v_date + w.at_time, coalesce(v_drink, '-infinity'), coalesce(v_sent, '-infinity'));
      if v_total < v_goal and v_local >= v_ref + make_interval(mins => w.every_min) then
        insert into core.push_nudge (key, sent_at) values ('agua', p_now)
        on conflict (key) do update set sent_at = excluded.sent_at;
        v_mins := floor(extract(epoch from v_local - v_drink) / 60)::integer;
        v_out := v_out || jsonb_build_object('key', 'agua', 'title', 'Bebe agua',
          'body', case
            when v_drink is null then 'Aún no has registrado agua hoy.'
            when v_mins < 60 then 'Llevas ' || v_mins || ' min sin registrar agua.'
            else 'Llevas ' || (v_mins / 60) || ' h ' || lpad((v_mins % 60)::text, 2, '0') || ' min sin registrar agua.'
          end || ' Hoy: ' || replace(to_char(v_total / 1000, 'FM0.0'), '.', ',') || ' de '
            || replace(to_char(v_goal / 1000.0, 'FM0.0'), '.', ',') || ' L.',
          'url', '/', 'tag', 'agua');
      end if;
    end if;
  end if;

  delete from core.push_log where local_date < v_date - 30;
  return v_out;
end
$$;

revoke execute on function api.push_claim(timestamptz) from public;
grant execute on function api.push_claim(timestamptz) to service_role;
