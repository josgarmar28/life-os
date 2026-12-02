-- Pausa de los avisos hasta una fecha: hasta ese día no sale ningún aviso programado y ese día se
-- reanudan solos. Él la pide el 2-dic-2026: sin avisos hasta el 1 de enero de 2027.
alter table core.push_config add column paused_until date;
update core.push_config set paused_until = date '2027-01-01' where singleton;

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
        'days', days) order by key) from core.push_reminder));
end
$$;

-- Dueño (dashboard): poner o quitar la pausa (null = sin pausa).
create function api.save_push_pause(p_until date) returns void
language plpgsql security definer set search_path = pg_catalog, core as
$$
begin
  perform core.require_owner(false);
  update core.push_config set paused_until = p_until where singleton;
  perform core.audit('push.pause', 'core.push_config', 'singleton', jsonb_build_object('until', p_until));
end
$$;

revoke execute on function api.save_push_pause(date) from public;
grant execute on function api.save_push_pause(date) to authenticated;

create or replace function api.push_claim(p_now timestamptz default now()) returns jsonb
language plpgsql security definer set search_path = pg_catalog, core as
$$
declare
  v_local  timestamp := p_now at time zone core.timezone();
  v_date   date := v_local::date;
  v_out    jsonb := '[]'::jsonb;
  v_missing text;
  r        record;
begin
  -- En pausa: no sale nada (ni se anota) antes del día indicado; ese día se reanudan solos.
  if exists (select 1 from core.push_config where paused_until is not null and v_date < paused_until) then
    return v_out;
  end if;
  for r in
    select * from core.push_reminder
     where enabled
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
  delete from core.push_log where local_date < v_date - 30;
  return v_out;
end
$$;
