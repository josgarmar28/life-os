-- LIFE OS · Puente con Apple Health (Fase 1): recibe del iPhone los datos de la Helio Strap que Zepp
-- escribe en Salud. Sin servicios de terceros: un Atajo de iOS (o una app equivalente) hace POST a la
-- Edge Function "ingest-health", que llama a api.ingest_health con un token que crea el dueño en Ajustes.
--
-- Capas (instrucciones del proyecto, §7):
--   * Dato original: raw.event (payload completo, inmutable y deduplicado; aquí quedan las series de pulso).
--   * Dato normalizado: health.observation (pulso en reposo, HRV), health.sleep_session y health.workout.
--     Todo con calidad `measured`, fuente `apple_health_zepp` y enlace a su dato original.
--   * Métricas calculadas, estimaciones y recomendaciones NO se guardan aquí: se calculan al leer.
-- Nada se sobrescribe: si Salud cambia un valor, se añade una versión nueva que sustituye a la anterior.

---------------------------------------------------------------------------
-- Métricas diarias nuevas
---------------------------------------------------------------------------

insert into health.metric_def (id, unit, plausible_min, plausible_max, description) values
  ('hrv_sdnn', 'ms', 1, 400, 'Variabilidad de la frecuencia cardíaca (SDNN, lecturas puntuales)')
on conflict (id) do nothing;

---------------------------------------------------------------------------
-- Sueño: una fila por noche (inicio, fin y minutos dormidos, tal como los da el dispositivo)
---------------------------------------------------------------------------

create table health.sleep_session (
  id            uuid primary key default gen_random_uuid(),
  started_at    timestamptz not null,
  ended_at      timestamptz not null,
  asleep_min    integer check (asleep_min between 0 and 1440),
  in_bed_min    integer check (in_bed_min between 0 and 1440),
  awake_min     integer check (awake_min between 0 and 1440),
  quality       health.quality not null default 'measured',
  source        text not null check (source <> ''),
  raw_event_id  uuid references raw.event (id),
  supersedes_id uuid references health.sleep_session (id),
  created_at    timestamptz not null default now(),
  check (ended_at > started_at and ended_at - started_at <= interval '24 hours')
);
alter table health.sleep_session enable row level security;
create unique index sleep_session_version_idx on health.sleep_session
  (source, started_at, coalesce(supersedes_id, '00000000-0000-0000-0000-000000000000'::uuid));
-- Historia lineal: cada versión solo puede sustituirse una vez.
create unique index sleep_session_supersedes_once_idx on health.sleep_session (supersedes_id) where supersedes_id is not null;
create index sleep_session_time_idx on health.sleep_session (started_at desc);
create trigger sleep_session_append_only before update or delete on health.sleep_session
  for each row execute function ops.deny_mutation();
create trigger sleep_session_no_truncate before truncate on health.sleep_session
  for each statement execute function ops.deny_mutation();

---------------------------------------------------------------------------
-- Entrenos: resumen por sesión (la serie de pulso completa queda solo en raw.event)
---------------------------------------------------------------------------

create table health.workout (
  id                uuid primary key default gen_random_uuid(),
  started_at        timestamptz not null,
  ended_at          timestamptz not null,
  sport             text not null check (sport <> '' and length(sport) <= 40),
  avg_hr            numeric(5, 1) check (avg_hr between 25 and 230),
  max_hr            numeric(5, 1) check (max_hr between 25 and 250),
  distance_m        numeric(9, 1) check (distance_m between 0 and 200000),
  active_kcal       numeric(7, 1) check (active_kcal between 0 and 10000),
  hr_recovery_1min  numeric(5, 1) check (hr_recovery_1min between 0 and 120),
  quality           health.quality not null default 'measured',
  source            text not null check (source <> ''),
  raw_event_id      uuid references raw.event (id),
  supersedes_id     uuid references health.workout (id),
  created_at        timestamptz not null default now(),
  check (ended_at > started_at and ended_at - started_at <= interval '24 hours'),
  check (avg_hr is null or max_hr is null or max_hr >= avg_hr)
);
alter table health.workout enable row level security;
create unique index workout_version_idx on health.workout
  (source, started_at, coalesce(supersedes_id, '00000000-0000-0000-0000-000000000000'::uuid));
create unique index workout_supersedes_once_idx on health.workout (supersedes_id) where supersedes_id is not null;
create index workout_time_idx on health.workout (started_at desc);
create trigger workout_append_only before update or delete on health.workout
  for each row execute function ops.deny_mutation();
create trigger workout_no_truncate before truncate on health.workout
  for each statement execute function ops.deny_mutation();

create policy app_reader_read on health.sleep_session for select to app_reader using (true);
create policy app_reader_read on health.workout for select to app_reader using (true);
grant select on health.sleep_session, health.workout to app_reader;

---------------------------------------------------------------------------
-- Token del puente (solo su hash; el texto se enseña una vez al crearlo)
---------------------------------------------------------------------------

create table core.ingest_config (
  singleton    boolean primary key default true check (singleton),
  token_hash   text,
  created_at   timestamptz,
  last_used_at timestamptz,
  last_ok_at   timestamptz,
  last_counts  jsonb
);
insert into core.ingest_config default values;
alter table core.ingest_config enable row level security;
revoke all on core.ingest_config from public;

create function core.sha256_hex(p_text text) returns text
language sql immutable as
$$ select encode(sha256(convert_to(p_text, 'UTF8')), 'hex') $$;

-- Crea (o sustituye) el token. Solo el dueño; un agente (Claude) no puede.
create function api.ingest_token_rotate() returns text
language plpgsql security definer set search_path = pg_catalog, core as
$$
declare
  v_token text := 'lifeos_' || replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', '');
begin
  perform core.require_owner(false);
  update core.ingest_config
     set token_hash = core.sha256_hex(v_token), created_at = now(), last_used_at = null, last_ok_at = null, last_counts = null
   where singleton;
  perform core.audit('ingest.token_create', 'core.ingest_config', null, '{}'::jsonb);
  return v_token;
end
$$;

create function api.ingest_token_revoke() returns void
language plpgsql security definer set search_path = pg_catalog, core as
$$
begin
  perform core.require_owner(false);
  update core.ingest_config set token_hash = null, created_at = null where singleton;
  perform core.audit('ingest.token_revoke', 'core.ingest_config', null, '{}'::jsonb);
end
$$;

create function api.ingest_status() returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, core, health as
$$
begin
  perform core.require_owner(false);
  return (select jsonb_build_object(
      'has_token', token_hash is not null, 'created_at', created_at, 'last_used_at', last_used_at,
      'last_ok_at', last_ok_at, 'last_counts', last_counts,
      'totals', jsonb_build_object(
        'observations', (select count(*) from health.observation where source = 'apple_health_zepp'),
        'sleep', (select count(*) from health.sleep_session where source = 'apple_health_zepp'),
        'workouts', (select count(*) from health.workout where source = 'apple_health_zepp')))
    from core.ingest_config);
end
$$;

---------------------------------------------------------------------------
-- Registro con versiones (núcleo compartido; sin permisos para nadie)
---------------------------------------------------------------------------

-- 'new' | 'unchanged' | 'corrected'
create function health._record_daily(p_metric text, p_value numeric, p_at timestamptz, p_source text, p_raw uuid) returns text
language plpgsql security definer set search_path = pg_catalog, health as
$$
declare
  v_last health.observation%rowtype;
begin
  select o.* into v_last from health.observation o
   where o.metric_id = p_metric and o.measured_at = p_at and o.source = p_source
     and not exists (select 1 from health.observation n where n.supersedes_id = o.id);
  if not found then
    perform health._record(p_metric, p_value, p_at, 'measured', p_source, p_raw, null);
    return 'new';
  end if;
  if v_last.value = p_value then
    return 'unchanged';
  end if;
  perform health._record(p_metric, p_value, p_at, 'measured', p_source, p_raw, v_last.id);
  return 'corrected';
end
$$;

create function health._record_sleep(
  p_start timestamptz, p_end timestamptz, p_asleep integer, p_in_bed integer, p_awake integer, p_source text, p_raw uuid
) returns text
language plpgsql security definer set search_path = pg_catalog, health as
$$
declare
  v_last health.sleep_session%rowtype;
begin
  if p_end > now() + interval '5 minutes' then
    raise exception 'sleep session ends in the future';
  end if;
  select s.* into v_last from health.sleep_session s
   where s.source = p_source and s.started_at = p_start
     and not exists (select 1 from health.sleep_session n where n.supersedes_id = s.id);
  if not found then
    insert into health.sleep_session (started_at, ended_at, asleep_min, in_bed_min, awake_min, source, raw_event_id)
    values (p_start, p_end, p_asleep, p_in_bed, p_awake, p_source, p_raw);
    return 'new';
  end if;
  if (v_last.ended_at, v_last.asleep_min, v_last.in_bed_min, v_last.awake_min)
       is not distinct from (p_end, p_asleep, p_in_bed, p_awake) then
    return 'unchanged';
  end if;
  insert into health.sleep_session (started_at, ended_at, asleep_min, in_bed_min, awake_min, source, raw_event_id, supersedes_id)
  values (p_start, p_end, p_asleep, p_in_bed, p_awake, p_source, p_raw, v_last.id);
  return 'corrected';
end
$$;

create function health._record_workout(
  p_start timestamptz, p_end timestamptz, p_sport text, p_avg numeric, p_max numeric, p_dist numeric,
  p_kcal numeric, p_rec numeric, p_source text, p_raw uuid
) returns text
language plpgsql security definer set search_path = pg_catalog, health as
$$
declare
  v_last health.workout%rowtype;
begin
  if p_end > now() + interval '5 minutes' then
    raise exception 'workout ends in the future';
  end if;
  select w.* into v_last from health.workout w
   where w.source = p_source and w.started_at = p_start
     and not exists (select 1 from health.workout n where n.supersedes_id = w.id);
  if not found then
    insert into health.workout (started_at, ended_at, sport, avg_hr, max_hr, distance_m, active_kcal, hr_recovery_1min, source, raw_event_id)
    values (p_start, p_end, p_sport, p_avg, p_max, p_dist, p_kcal, p_rec, p_source, p_raw);
    return 'new';
  end if;
  if (v_last.ended_at, v_last.sport, v_last.avg_hr, v_last.max_hr, v_last.distance_m, v_last.active_kcal, v_last.hr_recovery_1min)
       is not distinct from (p_end, p_sport, round(p_avg, 1), round(p_max, 1), round(p_dist, 1), round(p_kcal, 1), round(p_rec, 1)) then
    return 'unchanged';
  end if;
  insert into health.workout (started_at, ended_at, sport, avg_hr, max_hr, distance_m, active_kcal, hr_recovery_1min, source, raw_event_id, supersedes_id)
  values (p_start, p_end, p_sport, p_avg, p_max, p_dist, p_kcal, p_rec, p_source, p_raw, v_last.id);
  return 'corrected';
end
$$;

---------------------------------------------------------------------------
-- Ingesta (solo la Edge Function, con service_role)
---------------------------------------------------------------------------

-- El payload ya viene normalizado por _shared/ingest-health.ts; aquí se vuelve a validar (rangos, versiones).
-- Cada elemento se registra por separado: uno inválido no tumba el lote y queda en ops.dead_letter.
create function api.ingest_health(p_token text, p_payload jsonb) returns jsonb
language plpgsql security definer set search_path = pg_catalog, core, health, raw, ops as
$$
declare
  c_source constant text := 'apple_health_zepp';
  v_cfg core.ingest_config;
  v_raw uuid;
  v_item jsonb;
  v_i integer;
  v_res text;
  v_counts jsonb := '{"new":0,"unchanged":0,"corrected":0,"rejected":0}'::jsonb;
  v_errors jsonb := '[]'::jsonb;
begin
  select * into v_cfg from core.ingest_config where singleton;
  if v_cfg.token_hash is null or p_token is null or core.sha256_hex(p_token) <> v_cfg.token_hash then
    raise exception 'invalid token' using errcode = '28000';
  end if;
  update core.ingest_config set last_used_at = now() where singleton;

  if jsonb_typeof(p_payload) <> 'object' then
    raise exception 'payload must be an object' using errcode = '22023';
  end if;

  -- Dato original, completo e inmutable. Mismo contenido = misma fila.
  v_raw := raw.ingest_event('health_bridge', 'req-' || left(core.sha256_hex(p_payload::text), 24), p_payload);

  for v_item, v_i in
    select e.value, (e.ordinality - 1)::integer from jsonb_array_elements(coalesce(p_payload -> 'observations', '[]')) with ordinality e
  loop
    begin
      v_res := health._record_daily(v_item ->> 'metric', (v_item ->> 'value')::numeric, (v_item ->> 'at')::timestamptz, c_source, v_raw);
      v_counts := jsonb_set(v_counts, array[v_res], to_jsonb((v_counts ->> v_res)::integer + 1));
    exception when others then
      v_counts := jsonb_set(v_counts, '{rejected}', to_jsonb((v_counts ->> 'rejected')::integer + 1));
      if jsonb_array_length(v_errors) < 20 then
        v_errors := v_errors || jsonb_build_object('kind', 'observations', 'index', v_i, 'error', sqlerrm);
        perform ops.log_dead_letter('health_bridge', v_item, sqlerrm, 1);
      end if;
    end;
  end loop;

  for v_item, v_i in
    select e.value, (e.ordinality - 1)::integer from jsonb_array_elements(coalesce(p_payload -> 'sleep', '[]')) with ordinality e
  loop
    begin
      v_res := health._record_sleep((v_item ->> 'start')::timestamptz, (v_item ->> 'end')::timestamptz,
        round((v_item ->> 'asleep_min')::numeric)::integer, round((v_item ->> 'in_bed_min')::numeric)::integer,
        round((v_item ->> 'awake_min')::numeric)::integer, c_source, v_raw);
      v_counts := jsonb_set(v_counts, array[v_res], to_jsonb((v_counts ->> v_res)::integer + 1));
    exception when others then
      v_counts := jsonb_set(v_counts, '{rejected}', to_jsonb((v_counts ->> 'rejected')::integer + 1));
      if jsonb_array_length(v_errors) < 20 then
        v_errors := v_errors || jsonb_build_object('kind', 'sleep', 'index', v_i, 'error', sqlerrm);
        perform ops.log_dead_letter('health_bridge', v_item, sqlerrm, 1);
      end if;
    end;
  end loop;

  for v_item, v_i in
    select e.value, (e.ordinality - 1)::integer from jsonb_array_elements(coalesce(p_payload -> 'workouts', '[]')) with ordinality e
  loop
    begin
      v_res := health._record_workout((v_item ->> 'start')::timestamptz, (v_item ->> 'end')::timestamptz,
        coalesce(nullif(v_item ->> 'sport', ''), 'unknown'),
        round((v_item ->> 'avg_hr')::numeric, 1), round((v_item ->> 'max_hr')::numeric, 1),
        round((v_item ->> 'distance_m')::numeric, 1), round((v_item ->> 'active_kcal')::numeric, 1),
        round((v_item ->> 'hr_recovery_1min')::numeric, 1), c_source, v_raw);
      v_counts := jsonb_set(v_counts, array[v_res], to_jsonb((v_counts ->> v_res)::integer + 1));
    exception when others then
      v_counts := jsonb_set(v_counts, '{rejected}', to_jsonb((v_counts ->> 'rejected')::integer + 1));
      if jsonb_array_length(v_errors) < 20 then
        v_errors := v_errors || jsonb_build_object('kind', 'workouts', 'index', v_i, 'error', sqlerrm);
        perform ops.log_dead_letter('health_bridge', v_item, sqlerrm, 1);
      end if;
    end;
  end loop;

  update core.ingest_config
     set last_ok_at = case when (v_counts ->> 'rejected')::integer = 0 then now() else last_ok_at end,
         last_counts = v_counts
   where singleton;
  -- Auditoría sin datos de salud: solo cuántos elementos.
  insert into ops.audit_log (actor, action, table_name, row_id, detail)
  values ('bridge', 'ingest.health', 'raw.event', v_raw::text, v_counts);

  return jsonb_build_object('raw_event_id', v_raw, 'counts', v_counts, 'errors', v_errors);
end
$$;

---------------------------------------------------------------------------
-- Permisos
---------------------------------------------------------------------------

revoke execute on function core.sha256_hex(text), api.ingest_token_rotate(), api.ingest_token_revoke(),
  api.ingest_status(), api.ingest_health(text, jsonb), health._record_daily(text, numeric, timestamptz, text, uuid),
  health._record_sleep(timestamptz, timestamptz, integer, integer, integer, text, uuid),
  health._record_workout(timestamptz, timestamptz, text, numeric, numeric, numeric, numeric, numeric, text, uuid)
  from public;
grant execute on function api.ingest_token_rotate(), api.ingest_token_revoke(), api.ingest_status() to authenticated;
grant execute on function api.ingest_health(text, jsonb) to service_role;
