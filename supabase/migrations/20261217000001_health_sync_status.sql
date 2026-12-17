-- Estado de recepción del puente con Salud para la tarjeta «Sincronizar con Salud» de Hoy: qué ha llegado ya
-- (última noche, último pulso en reposo y HRV) y qué sesiones de cardio siguen sin pulso. Solo lectura, solo el dueño.
-- Ver docs/adr/0005 (D-67).

create function api.health_sync_status(p_from timestamptz) returns jsonb
language plpgsql stable security definer set search_path = pg_catalog, core, health as
$$
begin
  perform core.require_owner(false);
  return jsonb_build_object(
    'sleep_last_end', (select max(s.ended_at) from health.sleep_session s where s.source = 'apple_health_zepp'),
    'resting_last',   (select max(o.measured_at) from health.observation o where o.metric_id = 'resting_hr' and o.source = 'apple_health_zepp'),
    'hrv_last',       (select max(o.measured_at) from health.observation o where o.metric_id = 'hrv_sdnn' and o.source = 'apple_health_zepp'),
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

revoke execute on function api.health_sync_status(timestamptz) from public;
grant execute on function api.health_sync_status(timestamptz) to authenticated;
