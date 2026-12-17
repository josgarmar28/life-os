-- LIFE OS · Pulso por sesión (Fase 3a): el temporizador de cardio guarda cuándo empezó y acabó cada
-- sesión (airbike A/B o carrera) y el Atajo del iPhone trae de Apple Health solo el pulso de esas franjas.
--
-- Capas (instrucciones del proyecto, §7):
--   * Plan y hora de la sesión: health.training_session (lo anota el dueño desde el dashboard; calidad `manual`).
--   * Dato medido: health.session_hr (pulso reducido a un punto cada 5 s, más media, máximo y mínimo;
--     calidad `measured`, fuente del puente). La función reduce las lecturas (casi una por segundo) antes de guardarlas.
--   * Métricas calculadas (media por fase, picos, recuperación, tiempo con esfuerzo ≤4): se calculan al leer.
-- Nada se sobrescribe: si Salud cambia el pulso de una franja, se añade una versión nueva.

---------------------------------------------------------------------------
-- Sesión: hora real de inicio y fin y fases planificadas
---------------------------------------------------------------------------

create table health.training_session (
  id          uuid primary key default gen_random_uuid(),
  kind        text not null check (kind in ('airbike', 'carrera')),
  protocol    text not null check (protocol <> '' and length(protocol) <= 40),
  started_at  timestamptz not null,
  ended_at    timestamptz not null,
  -- Segundos en pausa dentro de la franja. Con pausas, las fases planificadas no encajan en el reloj.
  paused_sec  integer not null default 0 check (paused_sec between 0 and 21600),
  -- Plan que seguía el temporizador: [{"kind":"fuerte","label":"Fuerte","seconds":40}, ...]
  phases      jsonb not null default '[]'::jsonb check (jsonb_typeof(phases) = 'array' and jsonb_array_length(phases) <= 200),
  quality     health.quality not null default 'manual',
  request_id  uuid not null unique,
  created_at  timestamptz not null default now(),
  check (ended_at > started_at and ended_at - started_at <= interval '6 hours')
);
alter table health.training_session enable row level security;
create index training_session_time_idx on health.training_session (started_at desc);
create unique index training_session_start_idx on health.training_session (kind, started_at);
create trigger training_session_append_only before update or delete on health.training_session
  for each row execute function ops.deny_mutation();
create trigger training_session_no_truncate before truncate on health.training_session
  for each statement execute function ops.deny_mutation();

---------------------------------------------------------------------------
-- Pulso de la sesión: serie reducida a un punto cada 5 s
---------------------------------------------------------------------------

create table health.session_hr (
  id            uuid primary key default gen_random_uuid(),
  session_id    uuid not null references health.training_session (id),
  n_raw         integer not null check (n_raw between 1 and 100000),
  avg_hr        numeric(5, 1) not null check (avg_hr between 25 and 250),
  max_hr        numeric(5, 1) not null check (max_hr between 25 and 250),
  min_hr        numeric(5, 1) not null check (min_hr between 25 and 250),
  -- [[segundos desde 1970, lpm], ...] ordenado; un punto cada 5 s (media del tramo)
  series        jsonb not null check (jsonb_typeof(series) = 'array' and jsonb_array_length(series) between 1 and 5000),
  quality       health.quality not null default 'measured',
  source        text not null check (source <> ''),
  raw_event_id  uuid references raw.event (id),
  supersedes_id uuid references health.session_hr (id),
  created_at    timestamptz not null default now(),
  check (max_hr >= avg_hr and avg_hr >= min_hr)
);
alter table health.session_hr enable row level security;
create unique index session_hr_version_idx on health.session_hr
  (session_id, coalesce(supersedes_id, '00000000-0000-0000-0000-000000000000'::uuid));
create unique index session_hr_supersedes_once_idx on health.session_hr (supersedes_id) where supersedes_id is not null;
create trigger session_hr_append_only before update or delete on health.session_hr
  for each row execute function ops.deny_mutation();
create trigger session_hr_no_truncate before truncate on health.session_hr
  for each statement execute function ops.deny_mutation();

create policy app_reader_read on health.training_session for select to app_reader using (true);
create policy app_reader_read on health.session_hr for select to app_reader using (true);
grant select on health.training_session, health.session_hr to app_reader;

---------------------------------------------------------------------------
-- El dueño anota la sesión (idempotente por request_id y por inicio)
---------------------------------------------------------------------------

create function api.session_window_save(
  p_request_id uuid, p_kind text, p_protocol text, p_started_at timestamptz, p_ended_at timestamptz,
  p_paused_sec integer, p_phases jsonb
) returns uuid
language plpgsql security definer set search_path = pg_catalog, core, health as
$$
declare
  v_id uuid;
begin
  perform core.require_owner(false);
  select id into v_id from health.training_session where request_id = p_request_id or (kind = p_kind and started_at = p_started_at);
  if found then
    return v_id;
  end if;
  insert into health.training_session (kind, protocol, started_at, ended_at, paused_sec, phases, request_id)
  values (p_kind, p_protocol, p_started_at, p_ended_at, coalesce(p_paused_sec, 0), coalesce(p_phases, '[]'::jsonb), p_request_id)
  returning id into v_id;
  return v_id;
end
$$;

---------------------------------------------------------------------------
-- Puente: qué sesiones esperan pulso, y recibir el pulso (solo con el token del puente)
---------------------------------------------------------------------------

-- Comprueba el token del puente (mismo mensaje que api.ingest_health).
create function core.ingest_check_token(p_token text) returns void
language plpgsql security definer set search_path = pg_catalog, core as
$$
declare
  v_cfg core.ingest_config;
begin
  select * into v_cfg from core.ingest_config where singleton;
  if v_cfg.token_hash is null or p_token is null or core.sha256_hex(p_token) <> v_cfg.token_hash then
    raise exception 'invalid token' using errcode = '28000';
  end if;
  update core.ingest_config set last_used_at = now() where singleton;
end
$$;

-- Sesiones terminadas hace más de 3 minutos, de los últimos 14 días y posteriores a `p_from`, sin pulso aún.
create function api.ingest_pending_sessions(p_token text, p_from timestamptz) returns jsonb
language plpgsql security definer set search_path = pg_catalog, core, health as
$$
begin
  perform core.ingest_check_token(p_token);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', s.id, 'kind', s.kind, 'protocol', s.protocol,
        'start', to_char(s.started_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"'),
        'end', to_char(s.ended_at at time zone 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS"Z"')) order by s.started_at)
      from health.training_session s
     where s.ended_at < now() - interval '3 minutes'
       and s.started_at >= greatest(coalesce(p_from, '-infinity'::timestamptz), now() - interval '14 days')
       and not exists (select 1 from health.session_hr h where h.session_id = s.id)
  ), '[]'::jsonb);
end
$$;

create function health._record_session_hr(
  p_session uuid, p_n_raw integer, p_avg numeric, p_max numeric, p_min numeric, p_series jsonb, p_source text, p_raw uuid
) returns text
language plpgsql security definer set search_path = pg_catalog, health as
$$
declare
  v_last health.session_hr%rowtype;
begin
  select h.* into v_last from health.session_hr h
   where h.session_id = p_session and not exists (select 1 from health.session_hr n where n.supersedes_id = h.id);
  if not found then
    insert into health.session_hr (session_id, n_raw, avg_hr, max_hr, min_hr, series, source, raw_event_id)
    values (p_session, p_n_raw, p_avg, p_max, p_min, p_series, p_source, p_raw);
    return 'new';
  end if;
  if (v_last.n_raw, v_last.avg_hr, v_last.max_hr, v_last.min_hr, v_last.series) is not distinct from (p_n_raw, p_avg, p_max, p_min, p_series) then
    return 'unchanged';
  end if;
  insert into health.session_hr (session_id, n_raw, avg_hr, max_hr, min_hr, series, source, raw_event_id, supersedes_id)
  values (p_session, p_n_raw, p_avg, p_max, p_min, p_series, p_source, p_raw, v_last.id);
  return 'corrected';
end
$$;

-- {"session_hr":[{"session_id":…,"n_raw":1650,"avg_hr":137,"max_hr":170,"min_hr":88,"series":[[1788500000,95],…]}]}
-- `p_from`: no se acepta pulso de sesiones anteriores a esa fecha (todo LIFE OS empieza el 4-ene-2027).
create function api.ingest_session_hr(p_token text, p_payload jsonb, p_from timestamptz) returns jsonb
language plpgsql security definer set search_path = pg_catalog, core, health, raw, ops as
$$
declare
  c_source constant text := 'apple_health_zepp';
  v_raw uuid;
  v_item jsonb;
  v_i integer;
  v_res text;
  v_session health.training_session%rowtype;
  v_counts jsonb := '{"new":0,"unchanged":0,"corrected":0,"rejected":0}'::jsonb;
  v_errors jsonb := '[]'::jsonb;
begin
  perform core.ingest_check_token(p_token);
  if jsonb_typeof(p_payload) <> 'object' then
    raise exception 'payload must be an object' using errcode = '22023';
  end if;
  v_raw := raw.ingest_event('health_bridge', 'req-' || left(core.sha256_hex(p_payload::text), 24), p_payload);

  for v_item, v_i in
    select e.value, (e.ordinality - 1)::integer from jsonb_array_elements(coalesce(p_payload -> 'session_hr', '[]')) with ordinality e
  loop
    begin
      select * into v_session from health.training_session where id = (v_item ->> 'session_id')::uuid;
      if not found then
        raise exception 'unknown session';
      end if;
      if p_from is not null and v_session.started_at < p_from then
        raise exception 'session before the start date';
      end if;
      v_res := health._record_session_hr(v_session.id, (v_item ->> 'n_raw')::integer,
        round((v_item ->> 'avg_hr')::numeric, 1), round((v_item ->> 'max_hr')::numeric, 1), round((v_item ->> 'min_hr')::numeric, 1),
        v_item -> 'series', c_source, v_raw);
      v_counts := jsonb_set(v_counts, array[v_res], to_jsonb((v_counts ->> v_res)::integer + 1));
    exception when others then
      v_counts := jsonb_set(v_counts, '{rejected}', to_jsonb((v_counts ->> 'rejected')::integer + 1));
      if jsonb_array_length(v_errors) < 20 then
        v_errors := v_errors || jsonb_build_object('kind', 'session_hr', 'index', v_i, 'error', sqlerrm);
        -- Sin copiar la serie al registro de errores: solo qué sesión y por qué.
        perform ops.log_dead_letter('health_bridge', jsonb_build_object('session_id', v_item -> 'session_id'), sqlerrm, 1);
      end if;
    end;
  end loop;

  update core.ingest_config
     set last_ok_at = case when (v_counts ->> 'rejected')::integer = 0 then now() else last_ok_at end,
         last_counts = v_counts
   where singleton;
  insert into ops.audit_log (actor, action, table_name, row_id, detail)
  values ('bridge', 'ingest.session_hr', 'raw.event', v_raw::text, v_counts);

  return jsonb_build_object('raw_event_id', v_raw, 'counts', v_counts, 'errors', v_errors);
end
$$;

revoke execute on function api.session_window_save(uuid, text, text, timestamptz, timestamptz, integer, jsonb),
  core.ingest_check_token(text), api.ingest_pending_sessions(text, timestamptz),
  health._record_session_hr(uuid, integer, numeric, numeric, numeric, jsonb, text, uuid),
  api.ingest_session_hr(text, jsonb, timestamptz) from public;
grant execute on function api.session_window_save(uuid, text, text, timestamptz, timestamptz, integer, jsonb) to authenticated;
grant execute on function api.ingest_pending_sessions(text, timestamptz), api.ingest_session_hr(text, jsonb, timestamptz) to service_role;
