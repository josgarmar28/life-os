-- Puente con Apple Health: solo el dueño crea el token; solo la función (service_role) ingiere con él;
-- idempotente, con versiones, rangos y sin tocar lo original.
\set ON_ERROR_STOP on
\ir _helpers.sql

create function pg_temp.as_owner() returns void language sql as
$$ select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', false) $$;
create function pg_temp.as_agent() returns void language sql as
$$ select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated","client_id":"claude-test"}', false) $$;
create function pg_temp.as_stranger() returns void language sql as
$$ select set_config('request.jwt.claims', '{"sub":"22222222-2222-2222-2222-222222222222","role":"authenticated"}', false) $$;

delete from core.app_owner;
insert into core.app_owner (user_id) values ('11111111-1111-1111-1111-111111111111');

-- Sin token, nadie ingiere.
select pg_temp.assert_fails('service_role', $$select api.ingest_health('lifeos_nada', '{"observations":[]}'::jsonb)$$, '%invalid token%');

-- Claude y los desconocidos no crean tokens.
select pg_temp.as_agent();
select pg_temp.assert_fails('authenticated', $$select api.ingest_token_rotate()$$, '%agents cannot%');
select pg_temp.assert_fails('authenticated', $$select api.ingest_status()$$, '%agents cannot%');
select pg_temp.as_stranger();
select pg_temp.assert_fails('authenticated', $$select api.ingest_token_rotate()$$, '%not authorized%');
select pg_temp.assert_fails('anon', $$select api.ingest_token_rotate()$$, '%permission denied%');

-- El dueño crea el token; solo se guarda su hash.
select pg_temp.as_owner();
select set_config('t.token', pg_temp.run_as('authenticated', $$api.ingest_token_rotate()$$), false);
select pg_temp.assert_eq('token format', current_setting('t.token') ~ '^lifeos_[0-9a-f]{64}$', true);
select pg_temp.assert_eq('only hash stored', (select token_hash = core.sha256_hex(current_setting('t.token')) and token_hash <> current_setting('t.token') from core.ingest_config), true);
select pg_temp.assert_fails('authenticated', 'select token_hash from core.ingest_config', '%permission denied%');
select pg_temp.assert_fails('service_role', $$select api.ingest_health('lifeos_otro', '{"observations":[]}'::jsonb)$$, '%invalid token%');
select pg_temp.assert_fails('authenticated', format($$select api.ingest_health(%L, '{}'::jsonb)$$, current_setting('t.token')), '%permission denied%');

-- Primer envío: pulso en reposo, HRV, una noche y un entreno.
select set_config('t.p1', '{
  "observations": [
    {"metric":"resting_hr","value":52,"at":"2026-12-08T06:00:00+01:00"},
    {"metric":"hrv_sdnn","value":48.5,"at":"2026-12-08T03:10:00+01:00"},
    {"metric":"hrv_sdnn","value":900,"at":"2026-12-08T04:10:00+01:00"}
  ],
  "sleep": [{"start":"2026-12-07T20:35:00+01:00","end":"2026-12-08T05:02:00+01:00","asleep_min":452,"in_bed_min":507,"awake_min":31}],
  "workouts": [{"start":"2026-12-08T06:05:00+01:00","end":"2026-12-08T06:40:00+01:00","sport":"Walking","avg_hr":98,"max_hr":121,"distance_m":3100}]
}', false);
select pg_temp.assert_eq('first batch counts',
  pg_temp.run_as('service_role', format($$(api.ingest_health(%L, %L::jsonb)->'counts')::text$$, current_setting('t.token'), current_setting('t.p1')))::jsonb,
  '{"new": 4, "rejected": 1, "corrected": 0, "unchanged": 0}'::jsonb);
select pg_temp.assert_eq('observations measured', (select count(*) from health.observation where source = 'apple_health_zepp' and quality = 'measured'), 2::bigint);
select pg_temp.assert_eq('one sleep', (select asleep_min from health.sleep_session), 452);
select pg_temp.assert_eq('one workout', (select avg_hr from health.workout), 98.0::numeric);
select pg_temp.assert_eq('linked to raw', (select count(*) from health.workout w join raw.event e on e.id = w.raw_event_id where e.source = 'health_bridge'), 1::bigint);
select pg_temp.assert_eq('bad item in dead letter', (select count(*) from ops.dead_letter where source = 'health_bridge'), 1::bigint);

-- Reenviar lo mismo: no duplica nada.
select pg_temp.assert_eq('resend counts',
  pg_temp.run_as('service_role', format($$(api.ingest_health(%L, %L::jsonb)->'counts')::text$$, current_setting('t.token'), current_setting('t.p1')))::jsonb,
  '{"new": 0, "rejected": 1, "corrected": 0, "unchanged": 4}'::jsonb);
select pg_temp.assert_eq('no duplicate rows', (select (select count(*) from health.observation where source = 'apple_health_zepp') + (select count(*) from health.sleep_session) + (select count(*) from health.workout)), 4::bigint);
select pg_temp.assert_eq('raw deduplicated', (select count(*) from raw.event where source = 'health_bridge'), 1::bigint);

-- Salud corrige un valor: versión nueva que sustituye a la anterior; la original se conserva.
select pg_temp.assert_eq('correction counts',
  pg_temp.run_as('service_role', format($$(api.ingest_health(%L, %L::jsonb)->'counts')::text$$, current_setting('t.token'),
    '{"observations":[{"metric":"resting_hr","value":53,"at":"2026-12-08T06:00:00+01:00"}],"workouts":[{"start":"2026-12-08T06:05:00+01:00","end":"2026-12-08T06:40:00+01:00","sport":"Walking","avg_hr":99,"max_hr":121,"distance_m":3100,"hr_recovery_1min":22}]}'))::jsonb,
  '{"new": 0, "rejected": 0, "corrected": 2, "unchanged": 0}'::jsonb);
select pg_temp.assert_eq('original kept', (select value from health.observation where metric_id = 'resting_hr' and supersedes_id is null), 52::numeric);
select pg_temp.assert_eq('new version', (select value from health.observation o where metric_id = 'resting_hr' and supersedes_id is not null), 53::numeric);
select pg_temp.assert_eq('workout versions', (select count(*) from health.workout), 2::bigint);
select pg_temp.assert_eq('workout latest', (select hr_recovery_1min from health.workout w where not exists (select 1 from health.workout n where n.supersedes_id = w.id)), 22.0::numeric);

-- Rangos y coherencia: se rechazan sin tumbar el lote.
select pg_temp.assert_eq('invalid items',
  pg_temp.run_as('service_role', format($$(api.ingest_health(%L, %L::jsonb)->'counts')::text$$, current_setting('t.token'),
    '{"observations":[{"metric":"nope","value":1,"at":"2026-12-08T06:00:00+01:00"},{"metric":"resting_hr","value":52,"at":"2999-01-01T06:00:00+01:00"}],
      "sleep":[{"start":"2026-12-09T05:00:00+01:00","end":"2026-12-09T04:00:00+01:00"}],
      "workouts":[{"start":"2026-12-09T06:00:00+01:00","end":"2026-12-09T06:30:00+01:00","sport":"Running","avg_hr":150,"max_hr":120}]}'))::jsonb,
  '{"new": 0, "rejected": 4, "corrected": 0, "unchanged": 0}'::jsonb);

-- Estado para el dueño.
select pg_temp.assert_eq('status counts', pg_temp.run_as('authenticated', $$(api.ingest_status()->'totals'->>'workouts')$$), '2');
select pg_temp.assert_eq('status last used', pg_temp.run_as('authenticated', $$(api.ingest_status()->>'last_used_at') is not null$$), 'true');

-- Todo es de solo inserción.
do $$
begin
  update health.workout set avg_hr = 1;
  raise exception 'EXPECTED FAILURE: workout update succeeded';
exception when others then
  if sqlerrm not like '%append-only%' then raise; end if;
end
$$;
do $$
begin
  execute 'delete from health.sleep_session';
  raise exception 'EXPECTED FAILURE: sleep delete succeeded';
exception when others then
  if sqlerrm not like '%append-only%' then raise; end if;
end
$$;

-- Revocar: el token deja de valer y nunca queda en el registro de auditoría.
select pg_temp.run_as('authenticated', $$api.ingest_token_revoke()$$);
select pg_temp.assert_fails('service_role', format($$select api.ingest_health(%L, '{"observations":[]}'::jsonb)$$, current_setting('t.token')), '%invalid token%');
select pg_temp.assert_eq('token not in audit', (select count(*) from ops.audit_log where detail::text like '%' || current_setting('t.token') || '%'), 0::bigint);
select pg_temp.assert_eq('audited', (select count(*) >= 3 from ops.audit_log where action in ('ingest.token_create', 'ingest.health', 'ingest.token_revoke')), true);
\echo OK 98_health_bridge
