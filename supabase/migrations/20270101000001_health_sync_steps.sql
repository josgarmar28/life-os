-- «Sincronizar con Salud»: la tarjeta también enseña los pasos del día. Se añade `steps_last` (última cifra de pasos
-- vigente: día y total) al estado de recepción; el resto queda igual. Solo lectura, solo el dueño. Ver ADR 0005 (D-69).

create or replace function api.health_sync_status(p_from timestamptz) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, core, health as
$$
begin
  perform core.require_owner(false);
  return jsonb_build_object(
    'sleep_last_end', (select max(s.ended_at) from health.sleep_session s where s.source = 'apple_health_zepp'),
    'resting_last',   (select max(o.measured_at) from health.observation o where o.metric_id = 'resting_hr' and o.source = 'apple_health_zepp'),
    'hrv_last',       (select max(o.measured_at) from health.observation o where o.metric_id = 'hrv_sdnn' and o.source = 'apple_health_zepp'),
    -- Los pasos se guardan una vez por día (en el inicio del día local); reenviar el día corrige la cifra con una versión nueva.
    'steps_last',     (select jsonb_build_object('at', o.measured_at, 'value', o.value)
                         from health.observation o
                        where o.metric_id = 'steps' and o.source = 'apple_health_zepp'
                          and not exists (select 1 from health.observation n where n.supersedes_id = o.id)
                        order by o.measured_at desc limit 1),
    'last_used_at',   (select c.last_used_at from core.ingest_config c),
    -- Mismas reglas que api.ingest_pending_sessions: terminadas hace más de 3 min, de los últimos 14 días, desde `p_from`.
    'pending_sessions', coalesce((
      select jsonb_agg(jsonb_build_object('id', s.id, 'kind', s.kind, 'protocol', s.protocol, 'started_at', s.started_at) order by s.started_at)
        from health.training_session s
       where s.ended_at < now() - interval '3 minutes'
         and s.started_at >= greatest(coalesce(p_from, '-infinity'::timestamptz), now() - interval '14 days')
         and not exists (select 1 from health.session_hr h where h.session_id = s.id)
    ), '[]'::jsonb));
end
$$;
