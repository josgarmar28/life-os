-- LIFE OS · Planes puntuales (calendario mensual).
-- Un plan puntual es algo que él cuenta y que ocurre en una fecha (o varias seguidas): comida o cena con gente,
-- una cita, un compromiso, un viaje corto… No es la rutina diaria (eso es el horario) ni un viaje a España
-- (eso es core.trip, con su propia lógica). Aparece en el calendario mensual, en la agenda del día y en Hoy.
-- Claude puede crearlos, corregirlos y cancelarlos cuando él se lo pide en el chat (nivel 2: reversible);
-- nada se borra: cancelar deja el plan con estado 'cancelled'.

create table core.event (
  id          uuid primary key default gen_random_uuid(),
  title       text not null check (length(btrim(title)) between 1 and 120),
  kind        text not null default 'otro' check (kind in ('social', 'comida', 'cita', 'trabajo', 'otro')),
  date_from   date not null,
  date_to     date not null,
  -- Hora solo en planes de un día; sin hora = todo el día.
  start_time  time,
  end_time    time,
  place       text not null default '' check (length(place) <= 120),
  note        text not null default '' check (length(note) <= 500),
  status      text not null default 'planned' check (status in ('planned', 'cancelled')),
  request_id  uuid not null unique,
  actor       text not null,
  created_at  timestamptz not null default now(),
  updated_at  timestamptz not null default now(),
  check (date_to >= date_from and date_to - date_from <= 60),
  check (start_time is null or date_from = date_to),
  check (end_time is null or start_time is not null),
  check (end_time is null or end_time > start_time)
);
create index event_from_idx on core.event (date_from, date_to) where status <> 'cancelled';

create trigger event_touch before update on core.event for each row execute function core.touch();

---------------------------------------------------------------------------
-- Guardar (crear o editar) y cancelar
---------------------------------------------------------------------------

-- p_event: {"title","kind","date_from","date_to","start_time","end_time","place","note"}. Idempotente por p_request_id al crear.
create function api.save_event(p_event jsonb, p_request_id uuid, p_id uuid default null) returns uuid
language plpgsql security definer set search_path = pg_catalog, core as
$$
declare
  v_id     uuid;
  v_status text;
  v_title  text := btrim(coalesce(p_event ->> 'title', ''));
  v_from   date := (p_event ->> 'date_from')::date;
  v_to     date := coalesce((p_event ->> 'date_to')::date, (p_event ->> 'date_from')::date);
  v_start  time := nullif(p_event ->> 'start_time', '')::time;
  v_end    time := nullif(p_event ->> 'end_time', '')::time;
begin
  perform core.require_owner(true);
  perform pg_advisory_xact_lock(hashtext('core.event'));

  if p_id is null then
    select id into v_id from core.event where request_id = p_request_id;
    if found then
      return v_id;
    end if;
  else
    select status into v_status from core.event where id = p_id;
    if not found then
      raise exception 'event not found';
    end if;
    if v_status <> 'planned' then
      raise exception 'only a planned event can be edited';
    end if;
  end if;

  if v_title = '' or v_from is null then
    raise exception 'event needs title and date_from';
  end if;

  if p_id is null then
    insert into core.event (title, kind, date_from, date_to, start_time, end_time, place, note, request_id, actor)
    values (v_title, coalesce(nullif(p_event ->> 'kind', ''), 'otro'), v_from, v_to, v_start, v_end,
            btrim(coalesce(p_event ->> 'place', '')), btrim(coalesce(p_event ->> 'note', '')), p_request_id, core.actor())
    returning id into v_id;
    perform core.audit('event.create', 'core.event', v_id::text, jsonb_build_object('date_from', v_from, 'date_to', v_to));
  else
    v_id := p_id;
    update core.event
       set title = v_title, kind = coalesce(nullif(p_event ->> 'kind', ''), 'otro'), date_from = v_from, date_to = v_to,
           start_time = v_start, end_time = v_end, place = btrim(coalesce(p_event ->> 'place', '')),
           note = btrim(coalesce(p_event ->> 'note', '')), actor = core.actor()
     where id = p_id;
    perform core.audit('event.update', 'core.event', v_id::text, jsonb_build_object('date_from', v_from, 'date_to', v_to));
  end if;
  return v_id;
end
$$;

create function api.cancel_event(p_id uuid) returns void
language plpgsql security definer set search_path = pg_catalog, core as
$$
begin
  perform core.require_owner(true);
  update core.event set status = 'cancelled', actor = core.actor() where id = p_id and status <> 'cancelled';
  if not found and not exists (select 1 from core.event where id = p_id) then
    raise exception 'event not found';
  end if;
  perform core.audit('event.cancel', 'core.event', p_id::text, '{}'::jsonb);
end
$$;

---------------------------------------------------------------------------
-- Lectura y permisos
---------------------------------------------------------------------------

alter table core.event enable row level security;
create policy owner_read on core.event for select to authenticated using (core.is_owner());
revoke all on core.event from public;
grant select on core.event to authenticated;

create view api.events with (security_invoker = true) as
  select id, title, kind, date_from, date_to, start_time, end_time, place, note, status, actor, created_at, updated_at
    from core.event;
grant select on api.events to authenticated;

revoke execute on function api.save_event(jsonb, uuid, uuid), api.cancel_event(uuid) from public;
grant execute on function api.save_event(jsonb, uuid, uuid), api.cancel_event(uuid) to authenticated;
