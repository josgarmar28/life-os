-- Lectura del pulso por sesión para la pantalla de la sesión (y, más adelante, para el conector): solo lectura.
-- `session_hr_list` da las últimas sesiones con sus cifras (sin la serie) y `session_hr_get` una sesión con su serie.
-- Las métricas (media por fase, picos, recuperación) se calculan al leer, en _shared/session-hr.ts. Ver ADR 0005 (D-68).

create function api.session_hr_list(p_limit integer default 20) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, core, health as
$$
begin
  perform core.require_owner(true);
  return coalesce((
    select jsonb_agg(jsonb_build_object(
        'id', s.id, 'kind', s.kind, 'protocol', s.protocol, 'started_at', s.started_at, 'ended_at', s.ended_at,
        'paused_sec', s.paused_sec,
        'hr', case when h.id is null then null
              else jsonb_build_object('avg', h.avg_hr, 'max', h.max_hr, 'min', h.min_hr, 'n_raw', h.n_raw) end)
      order by s.started_at desc)
    from (select * from health.training_session order by started_at desc limit greatest(1, least(coalesce(p_limit, 20), 60))) s
    left join lateral (
      select x.* from health.session_hr x
       where x.session_id = s.id and not exists (select 1 from health.session_hr n where n.supersedes_id = x.id)
       limit 1) h on true
  ), '[]'::jsonb);
end
$$;

create function api.session_hr_get(p_id uuid) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, core, health as
$$
begin
  perform core.require_owner(true);
  return (
    select jsonb_build_object(
        'id', s.id, 'kind', s.kind, 'protocol', s.protocol, 'started_at', s.started_at, 'ended_at', s.ended_at,
        'paused_sec', s.paused_sec, 'phases', s.phases,
        'hr', case when h.id is null then null
              else jsonb_build_object('avg', h.avg_hr, 'max', h.max_hr, 'min', h.min_hr, 'n_raw', h.n_raw, 'series', h.series) end)
      from health.training_session s
      left join lateral (
        select x.* from health.session_hr x
         where x.session_id = s.id and not exists (select 1 from health.session_hr n where n.supersedes_id = x.id)
         limit 1) h on true
     where s.id = p_id);
end
$$;

revoke execute on function api.session_hr_list(integer), api.session_hr_get(uuid) from public;
grant execute on function api.session_hr_list(integer), api.session_hr_get(uuid) to authenticated;
