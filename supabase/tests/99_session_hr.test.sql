-- Pulso por sesión: solo el dueño anota la sesión; el puente (con token) pregunta qué sesiones faltan y entrega
-- el pulso; idempotente, con versiones, con corte de fecha y de solo inserción.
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

select set_config('t.save', $$select api.session_window_save('aaaaaaaa-0000-4000-8000-000000000001', 'airbike', 'airbike-a',
  '2999-01-06 06:00:00+01', '2999-01-06 06:29:00+01', 0, '[{"kind":"fuerte","label":"Fuerte","seconds":40},{"kind":"suave","label":"Suave","seconds":20}]'::jsonb)$$, false);

-- Claude y los desconocidos no anotan sesiones.
select pg_temp.as_agent();
select pg_temp.assert_fails('authenticated', current_setting('t.save'), '%agents cannot%');
select pg_temp.as_stranger();
select pg_temp.assert_fails('authenticated', current_setting('t.save'), '%not authorized%');
select pg_temp.assert_fails('anon', current_setting('t.save'), '%permission denied%');

-- El dueño la anota; repetirlo (cola sin conexión) no duplica.
select pg_temp.as_owner();
select set_config('t.sid', pg_temp.run_as('authenticated', 'api.session_window_save(''aaaaaaaa-0000-4000-8000-000000000001'', ''airbike'', ''airbike-a'', ''2999-01-06 06:00:00+01'', ''2999-01-06 06:29:00+01'', 0, ''[]''::jsonb)'), false);
select pg_temp.assert_eq('session saved once',
  pg_temp.run_as('authenticated', 'api.session_window_save(''aaaaaaaa-0000-4000-8000-000000000001'', ''airbike'', ''airbike-a'', ''2999-01-06 06:00:00+01'', ''2999-01-06 06:29:00+01'', 0, ''[]''::jsonb)'),
  current_setting('t.sid'));
select pg_temp.assert_eq('same start, other request, no duplicate',
  pg_temp.run_as('authenticated', 'api.session_window_save(''aaaaaaaa-0000-4000-8000-000000000002'', ''airbike'', ''airbike-a'', ''2999-01-06 06:00:00+01'', ''2999-01-06 06:29:00+01'', 0, ''[]''::jsonb)'),
  current_setting('t.sid'));
select pg_temp.assert_eq('one session', (select count(*) from health.training_session), 1::bigint);
select pg_temp.assert_eq('manual quality', (select quality::text from health.training_session), 'manual');
select pg_temp.assert_fails('authenticated', 'select api.session_window_save(''aaaaaaaa-0000-4000-8000-000000000003'', ''yoga'', ''x'', ''2999-01-07 06:00+01'', ''2999-01-07 06:30+01'', 0, ''[]''::jsonb)', '%violates check constraint%');
select pg_temp.assert_fails('authenticated', 'select api.session_window_save(''aaaaaaaa-0000-4000-8000-000000000004'', ''airbike'', ''airbike-b'', ''2999-01-07 06:30+01'', ''2999-01-07 06:00+01'', 0, ''[]''::jsonb)', '%violates check constraint%');

-- Sin token, el puente no ve nada ni entrega nada.
select pg_temp.assert_fails('service_role', $$select api.ingest_pending_sessions('lifeos_nada', null)$$, '%invalid token%');
select pg_temp.assert_fails('service_role', $$select api.ingest_session_hr('lifeos_nada', '{"session_hr":[]}'::jsonb, null)$$, '%invalid token%');
select pg_temp.assert_fails('authenticated', $$select api.ingest_pending_sessions('x', null)$$, '%permission denied%');
select pg_temp.assert_fails('authenticated', $$select api.ingest_session_hr('x', '{}'::jsonb, null)$$, '%permission denied%');

select set_config('t.token', pg_temp.run_as('authenticated', $$api.ingest_token_rotate()$$), false);

-- Pendiente: la sesión de enero (ya terminó hace tiempo? 2027 aún no ha pasado: no sale hasta que acabe).
select pg_temp.assert_eq('future session not pending',
  pg_temp.run_as('service_role', format($$api.ingest_pending_sessions(%L, null)$$, current_setting('t.token'))), '[]');

-- Para probar el resto, una sesión ya pasada (una sesión de prueba anterior al corte oficial).
select set_config('t.sid2', pg_temp.run_as('authenticated', 'api.session_window_save(''aaaaaaaa-0000-4000-8000-000000000005'', ''carrera'', ''carrera-1'', now() - interval ''2 days'', now() - interval ''2 days'' + interval ''34 minutes'', 0, ''[]''::jsonb)'), false);
select pg_temp.assert_eq('past session pending',
  (pg_temp.run_as('service_role', format($$api.ingest_pending_sessions(%L, null)$$, current_setting('t.token'))))::jsonb -> 0 ->> 'id',
  current_setting('t.sid2'));
select pg_temp.assert_eq('pending respects the start date',
  pg_temp.run_as('service_role', format($$api.ingest_pending_sessions(%L, now())$$, current_setting('t.token'))), '[]');

-- Entrega del pulso.
select set_config('t.hr', format('{"session_hr":[{"session_id":"%s","n_raw":1650,"avg_hr":137,"max_hr":170,"min_hr":88,"series":[[1788500000,95],[1788500005,101],[1788500010,120]]}]}', current_setting('t.sid2')), false);
select pg_temp.assert_eq('hr new',
  pg_temp.run_as('service_role', format($$(api.ingest_session_hr(%L, %L::jsonb, null)->'counts')::text$$, current_setting('t.token'), current_setting('t.hr')))::jsonb,
  '{"new": 1, "rejected": 0, "corrected": 0, "unchanged": 0}'::jsonb);
select pg_temp.assert_eq('hr measured and linked', (select count(*) from health.session_hr h join raw.event e on e.id = h.raw_event_id where h.quality = 'measured' and e.source = 'health_bridge'), 1::bigint);
select pg_temp.assert_eq('no longer pending',
  pg_temp.run_as('service_role', format($$api.ingest_pending_sessions(%L, null)$$, current_setting('t.token'))), '[]');
select pg_temp.assert_eq('hr resend unchanged',
  pg_temp.run_as('service_role', format($$(api.ingest_session_hr(%L, %L::jsonb, null)->'counts'->>'unchanged')$$, current_setting('t.token'), current_setting('t.hr'))), '1');

-- Salud corrige el pulso: versión nueva; la original se conserva.
select pg_temp.assert_eq('hr corrected',
  pg_temp.run_as('service_role', format($$(api.ingest_session_hr(%L, %L::jsonb, null)->'counts'->>'corrected')$$, current_setting('t.token'),
    format('{"session_hr":[{"session_id":"%s","n_raw":1700,"avg_hr":138,"max_hr":171,"min_hr":88,"series":[[1788500000,95]]}]}', current_setting('t.sid2')))), '1');
select pg_temp.assert_eq('hr versions', (select count(*) from health.session_hr), 2::bigint);

-- Rechazos sin tumbar el lote y sin copiar la serie al registro de errores.
select pg_temp.assert_eq('hr rejected',
  pg_temp.run_as('service_role', format($$(api.ingest_session_hr(%L, %L::jsonb, null)->'counts')::text$$, current_setting('t.token'),
    '{"session_hr":[{"session_id":"aaaaaaaa-0000-4000-8000-0000000000ff","n_raw":10,"avg_hr":100,"max_hr":120,"min_hr":90,"series":[[1,100]]},
                    {"session_id":"bbbbbbbb-0000-4000-8000-000000000000","n_raw":10,"avg_hr":100,"max_hr":90,"min_hr":95,"series":[[1,100]]}]}'))::jsonb,
  '{"new": 0, "rejected": 2, "corrected": 0, "unchanged": 0}'::jsonb);
select pg_temp.assert_eq('series not in dead letter', (select count(*) from ops.dead_letter where source = 'health_bridge' and payload::text like '%series%'), 0::bigint);

-- Corte de fecha: la sesión de enero (2999-01-06) pasa, una anterior no.
select pg_temp.assert_eq('before the start date rejected',
  pg_temp.run_as('service_role', format($$(api.ingest_session_hr(%L, %L::jsonb, now() + interval '1 day')->'counts'->>'rejected')$$, current_setting('t.token'), current_setting('t.hr'))), '1');

-- Solo inserción.
do $$
begin
  update health.training_session set protocol = 'x' where true;
  raise exception 'EXPECTED FAILURE: session update succeeded';
exception when others then
  if sqlerrm not like '%append-only%' then raise; end if;
end
$$;
do $$
begin
  execute 'delete from health.session_hr where true';
  raise exception 'EXPECTED FAILURE: hr delete succeeded';
exception when others then
  if sqlerrm not like '%append-only%' then raise; end if;
end
$$;
select pg_temp.assert_eq('token not in audit', (select count(*) from ops.audit_log where detail::text like '%' || current_setting('t.token') || '%'), 0::bigint);
\echo OK 99_session_hr
