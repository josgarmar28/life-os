-- Modo viaje, parte 2: la maleta. El viaje recuerda qué prendas viajaron y cada paso mueve las prendas entre
-- armarios con api.move_garments (queda el traslado). Todo en una llamada por paso: o se hace entero o nada.
-- Solo el dueño (Claude no mueve la ropa de la maleta).

alter table core.trip
  add column packed uuid[] not null default '{}' check (cardinality(packed) <= 200),
  add column packed_at timestamptz,
  add column arrived_at timestamptz,
  add column returned_at timestamptz;

create or replace view api.trips with (security_invoker = true) as
  select id, kind, date_from, date_to, leave_time, return_leave_time, return_home_time, vacation_from, vacation_to,
         gym, gym_opens, commute_min, gym_from, gym_to, away_dates, remote_dates, night_dates, checklist, note, status,
         actor, created_at, updated_at, packed, packed_at, arrived_at, returned_at
    from core.trip;

-- "Maleta hecha": las prendas elegidas pasan a "en tránsito" y quedan apuntadas en el viaje.
create function api.pack_trip(p_id uuid, p_ids uuid[], p_request_id uuid) returns integer
language plpgsql security definer set search_path = pg_catalog, core as
$$
declare
  v_n integer;
  v_ids uuid[];
begin
  perform core.require_owner(false);
  select array_agg(distinct x) into v_ids from unnest(p_ids) x;
  if v_ids is null or cardinality(v_ids) not between 1 and 200 then
    raise exception 'pack between 1 and 200 garments';
  end if;
  if (select count(*) from core.garment where id = any (v_ids) and status <> 'archived') <> cardinality(v_ids) then
    raise exception 'garment not found';
  end if;
  perform 1 from core.trip where id = p_id and status = 'planned' and packed_at is null for update;
  if not found then
    raise exception 'trip cannot be packed';
  end if;
  v_n := api.move_garments(v_ids, null, p_request_id, 'maleta del viaje');
  update core.trip
     set packed = v_ids, packed_at = now(), checklist = checklist || jsonb_build_object('maleta', true), actor = core.actor()
   where id = p_id;
  perform core.audit('trip.pack', 'core.trip', p_id::text, jsonb_build_object('garments', cardinality(v_ids), 'moved', v_n));
  return v_n;
end
$$;

-- Deshacer la maleta antes de salir: las prendas vuelven al armario de casa.
create function api.unpack_trip(p_id uuid, p_home uuid, p_request_id uuid) returns integer
language plpgsql security definer set search_path = pg_catalog, core as
$$
declare
  v_ids uuid[];
  v_n integer;
begin
  perform core.require_owner(false);
  select packed into v_ids from core.trip where id = p_id and status <> 'cancelled' and packed_at is not null and arrived_at is null for update;
  if not found then
    raise exception 'trip has no open packing';
  end if;
  v_n := api.move_garments(v_ids, p_home, p_request_id, 'maleta deshecha');
  update core.trip
     set packed = '{}', packed_at = null, checklist = checklist - 'maleta', actor = core.actor()
   where id = p_id;
  perform core.audit('trip.unpack', 'core.trip', p_id::text, jsonb_build_object('moved', v_n));
  return v_n;
end
$$;

-- "He llegado": las prendas en tránsito entran en el armario de allí.
create function api.arrive_trip(p_id uuid, p_closet uuid, p_request_id uuid) returns integer
language plpgsql security definer set search_path = pg_catalog, core as
$$
declare
  v_ids uuid[];
  v_n integer;
begin
  perform core.require_owner(false);
  select packed into v_ids from core.trip where id = p_id and status <> 'cancelled' and packed_at is not null and arrived_at is null for update;
  if not found then
    raise exception 'trip has no open packing';
  end if;
  v_n := api.move_garments(v_ids, p_closet, p_request_id, 'llegada del viaje');
  update core.trip set arrived_at = now(), actor = core.actor() where id = p_id;
  perform core.audit('trip.arrive', 'core.trip', p_id::text, jsonb_build_object('moved', v_n));
  return v_n;
end
$$;

-- "He vuelto": lo que viajó regresa al armario de casa, salvo lo que se queda allí (p_keep).
create function api.return_trip(p_id uuid, p_home uuid, p_keep uuid[], p_request_id uuid) returns integer
language plpgsql security definer set search_path = pg_catalog, core as
$$
declare
  v_ids uuid[];
  v_n integer := 0;
begin
  perform core.require_owner(false);
  select array(select x from unnest(packed) x where x <> all (coalesce(p_keep, '{}'))) into v_ids
    from core.trip where id = p_id and arrived_at is not null and returned_at is null for update;
  if not found then
    raise exception 'trip has no garments to return';
  end if;
  if cardinality(v_ids) > 0 then
    v_n := api.move_garments(v_ids, p_home, p_request_id, 'vuelta del viaje');
  end if;
  update core.trip set returned_at = now(), actor = core.actor() where id = p_id;
  perform core.audit('trip.return', 'core.trip', p_id::text, jsonb_build_object('moved', v_n, 'kept', cardinality(coalesce(p_keep, '{}'))));
  return v_n;
end
$$;

revoke execute on function
  api.pack_trip(uuid, uuid[], uuid),
  api.unpack_trip(uuid, uuid, uuid),
  api.arrive_trip(uuid, uuid, uuid),
  api.return_trip(uuid, uuid, uuid[], uuid)
from public;
grant execute on function
  api.pack_trip(uuid, uuid[], uuid),
  api.unpack_trip(uuid, uuid, uuid),
  api.arrive_trip(uuid, uuid, uuid),
  api.return_trip(uuid, uuid, uuid[], uuid)
to authenticated;
