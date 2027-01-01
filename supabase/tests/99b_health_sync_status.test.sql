-- Estado de recepción del puente: solo el dueño lo ve; refleja lo recibido y las sesiones sin pulso.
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

select pg_temp.as_agent();
select pg_temp.assert_fails('authenticated', 'select api.health_sync_status(null)', '%agents cannot%');
select pg_temp.as_stranger();
select pg_temp.assert_fails('authenticated', 'select api.health_sync_status(null)', '%not authorized%');
select pg_temp.assert_fails('anon', 'select api.health_sync_status(null)', '%permission denied%');

select pg_temp.as_owner();
-- Una sesión pasada sin pulso sale como pendiente; con `p_from` posterior, no.
select set_config('t.sid', pg_temp.run_as('authenticated', 'api.session_window_save(''bbbbbbbb-0000-4000-8000-000000000001'', ''carrera'', ''carrera-1'', now() - interval ''3 days'', now() - interval ''3 days'' + interval ''34 minutes'', 0, ''[]''::jsonb)'), false);
select pg_temp.assert_eq('pending session listed',
  (pg_temp.run_as('authenticated', 'api.health_sync_status(null)')::jsonb -> 'pending_sessions') @> jsonb_build_array(jsonb_build_object('id', current_setting('t.sid'))), true);
select pg_temp.assert_eq('pending respects the start date',
  pg_temp.run_as('authenticated', 'api.health_sync_status(now())')::jsonb -> 'pending_sessions', '[]'::jsonb);

-- Con pulso entregado, deja de estar pendiente.
select health._record_session_hr(current_setting('t.sid')::uuid, 100, 130, 150, 90, '[[0,120]]'::jsonb, 'apple_health_zepp', null);
select pg_temp.assert_eq('pending cleared once hr is delivered',
  (pg_temp.run_as('authenticated', 'api.health_sync_status(null)')::jsonb -> 'pending_sessions') @> jsonb_build_array(jsonb_build_object('id', current_setting('t.sid'))), false);

-- Lo recibido aparece: una noche y un pulso en reposo (se registran con las funciones internas del puente).
select set_config('t.at', (now() - interval '2 hours')::text, false);
select health._record_daily('resting_hr', 52, current_setting('t.at')::timestamptz, 'apple_health_zepp', null);
select health._record_sleep(current_setting('t.at')::timestamptz - interval '8 hours', current_setting('t.at')::timestamptz, 420, 470, 50, 'apple_health_zepp', null);
select pg_temp.assert_eq('resting hr seen',
  (pg_temp.run_as('authenticated', 'api.health_sync_status(null)')::jsonb ->> 'resting_last')::timestamptz, current_setting('t.at')::timestamptz);
select pg_temp.assert_eq('sleep seen',
  (pg_temp.run_as('authenticated', 'api.health_sync_status(null)')::jsonb ->> 'sleep_last_end')::timestamptz, current_setting('t.at')::timestamptz);
-- Pasos: una cifra por día; reenviar el día la corrige y la tarjeta ve la vigente.
select health._record_daily('steps', 3000, date_trunc('day', now() - interval '3 hours'), 'apple_health_zepp', null);
select pg_temp.assert_eq('steps seen',
  (pg_temp.run_as('authenticated', 'api.health_sync_status(null)')::jsonb -> 'steps_last' ->> 'value')::numeric, 3000::numeric);
select pg_temp.assert_eq('steps resend returns corrected',
  health._record_daily('steps', 5200, date_trunc('day', now() - interval '3 hours'), 'apple_health_zepp', null), 'corrected');
select pg_temp.assert_eq('steps latest version wins',
  (pg_temp.run_as('authenticated', 'api.health_sync_status(null)')::jsonb -> 'steps_last' ->> 'value')::numeric, 5200::numeric);
select pg_temp.assert_eq('hrv key present', pg_temp.run_as('authenticated', 'api.health_sync_status(null)')::jsonb ? 'hrv_last', true);

-- Lectura del pulso por sesión: la lista trae las cifras y `get` trae la serie; extraños y anónimos, nada.
select pg_temp.as_stranger();
select pg_temp.assert_fails('authenticated', 'select api.session_hr_list(5)', '%not authorized%');
select pg_temp.assert_fails('authenticated', format('select api.session_hr_get(%L)', current_setting('t.sid')::uuid), '%not authorized%');
select pg_temp.assert_fails('anon', 'select api.session_hr_list(5)', '%permission denied%');
select pg_temp.as_owner();
select pg_temp.assert_eq('list carries hr figures',
  (pg_temp.run_as('authenticated', 'api.session_hr_list(60)')::jsonb) @> jsonb_build_array(jsonb_build_object('id', current_setting('t.sid'), 'hr', jsonb_build_object('avg', 130))), true);
select pg_temp.assert_eq('list has no series', (pg_temp.run_as('authenticated', 'api.session_hr_list(60)')::jsonb -> 0 -> 'hr') ? 'series', false);
select pg_temp.assert_eq('get carries the series',
  pg_temp.run_as('authenticated', format('api.session_hr_get(%L)', current_setting('t.sid')))::jsonb -> 'hr' -> 'series', '[[0,120]]'::jsonb);
select pg_temp.assert_eq('get carries the phases', jsonb_typeof(pg_temp.run_as('authenticated', format('api.session_hr_get(%L)', current_setting('t.sid')))::jsonb -> 'phases'), 'array');
-- Un agente (conector) puede leer: es solo lectura.
select pg_temp.as_agent();
select pg_temp.assert_eq('agent can read the list', jsonb_typeof(pg_temp.run_as('authenticated', 'api.session_hr_list(5)')::jsonb), 'array');
