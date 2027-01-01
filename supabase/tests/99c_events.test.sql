-- Planes puntuales (calendario mensual): crear, editar, cancelar, idempotencia, validaciones y permisos.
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
delete from core.event;

select pg_temp.as_owner();
select pg_temp.run_as('authenticated', $$api.save_event(
  '{"title":"Cena con Pablo","kind":"comida","date_from":"2027-01-15","date_to":"2027-01-15","start_time":"20:00","end_time":"22:00","place":"Lausana","note":""}'::jsonb,
  '44444444-4444-4444-4444-444444444401')$$);
select pg_temp.assert_eq('saved', (select count(*) from api.events where status = 'planned'), 1::bigint);
select pg_temp.assert_eq('time stored', (select start_time::text from api.events), '20:00:00');
select pg_temp.assert_eq('actor owner', (select actor from core.event), 'owner');

-- Idempotente: el mismo request_id no duplica.
select pg_temp.run_as('authenticated', $$api.save_event('{"title":"Cena con Pablo","date_from":"2027-01-15"}'::jsonb, '44444444-4444-4444-4444-444444444401')$$);
select pg_temp.assert_eq('idempotent', (select count(*) from core.event), 1::bigint);

-- Varios días sin hora; fecha de fin por defecto = inicio.
select pg_temp.run_as('authenticated', $$api.save_event('{"title":"Boda","kind":"social","date_from":"2027-02-05","date_to":"2027-02-07"}'::jsonb, '44444444-4444-4444-4444-444444444402')$$);
select pg_temp.run_as('authenticated', $$api.save_event('{"title":"Dentista","kind":"cita","date_from":"2027-02-10"}'::jsonb, '44444444-4444-4444-4444-444444444403')$$);
select pg_temp.assert_eq('single day default', (select date_to::text from core.event where title = 'Dentista'), '2027-02-10');

-- Editar.
select pg_temp.run_as('authenticated', $$api.save_event(
  '{"title":"Cena con Pablo","kind":"comida","date_from":"2027-01-15","date_to":"2027-01-15","start_time":"20:30"}'::jsonb,
  '44444444-4444-4444-4444-444444444404', (select id from core.event where title = 'Cena con Pablo'))$$);
select pg_temp.assert_eq('edited', (select start_time::text || coalesce(end_time::text, '-') from core.event where title = 'Cena con Pablo'), '20:30:00-');

-- Validaciones de la base de datos.
select pg_temp.assert_fails('authenticated', $$select api.save_event('{"title":"  ","date_from":"2027-03-01"}'::jsonb, '44444444-4444-4444-4444-444444444405')$$, '%needs title%');
select pg_temp.assert_fails('authenticated', $$select api.save_event('{"title":"X","date_from":"2027-03-05","date_to":"2027-03-01"}'::jsonb, '44444444-4444-4444-4444-444444444406')$$, '%event_check%');
select pg_temp.assert_fails('authenticated', $$select api.save_event('{"title":"X","date_from":"2027-03-01","date_to":"2027-03-02","start_time":"10:00"}'::jsonb, '44444444-4444-4444-4444-444444444407')$$, '%event_check%');
select pg_temp.assert_fails('authenticated', $$select api.save_event('{"title":"X","date_from":"2027-03-01","start_time":"10:00","end_time":"09:00"}'::jsonb, '44444444-4444-4444-4444-444444444408')$$, '%event_check%');
select pg_temp.assert_fails('authenticated', $$select api.save_event('{"title":"X","kind":"raro","date_from":"2027-03-01"}'::jsonb, '44444444-4444-4444-4444-444444444409')$$, '%event_kind_check%');
select pg_temp.assert_fails('authenticated', $$select api.save_event('{"title":"X","date_from":"2027-03-01"}'::jsonb, '44444444-4444-4444-4444-444444444410', gen_random_uuid())$$, '%event not found%');

-- Claude puede crear y cancelar (nivel 2), y queda su huella.
select pg_temp.as_agent();
select pg_temp.run_as('authenticated', $$api.save_event('{"title":"Comida con Ana","kind":"comida","date_from":"2027-03-01"}'::jsonb, '44444444-4444-4444-4444-444444444411')$$);
select pg_temp.assert_eq('agent actor', (select actor from core.event where title = 'Comida con Ana'), 'agent:claude-test');
select pg_temp.run_as('authenticated', $$api.cancel_event((select id from core.event where title = 'Comida con Ana'))$$);
select pg_temp.assert_eq('cancelled', (select status from core.event where title = 'Comida con Ana'), 'cancelled');
-- Cancelar dos veces no hace nada raro; uno cancelado no se edita.
select pg_temp.run_as('authenticated', $$api.cancel_event((select id from core.event where title = 'Comida con Ana'))$$);
select pg_temp.assert_fails('authenticated', $$select api.save_event('{"title":"Otra","date_from":"2027-03-02"}'::jsonb, '44444444-4444-4444-4444-444444444412', (select id from core.event where title = 'Comida con Ana'))$$, '%only a planned event%');
select pg_temp.assert_fails('authenticated', $$select api.cancel_event(gen_random_uuid())$$, '%event not found%');

-- Un desconocido ni lee ni escribe; anon nada; nada de DML directo.
select pg_temp.as_stranger();
select pg_temp.assert_eq('stranger reads nothing', pg_temp.run_as('authenticated', 'select count(*) from api.events'), '0');
select pg_temp.assert_fails('authenticated', $$select api.save_event('{"title":"X","date_from":"2027-06-01"}'::jsonb, '44444444-4444-4444-4444-444444444413')$$, '%not authorized%');
select pg_temp.assert_fails('authenticated', $$select api.cancel_event(gen_random_uuid())$$, '%not authorized%');
select pg_temp.assert_fails('anon', 'select count(*) from api.events', '%permission denied%');
select pg_temp.as_owner();
select pg_temp.assert_fails('authenticated', $$update core.event set note = 'x' where true$$, '%permission denied%');
select pg_temp.assert_eq('audited', (select count(*) >= 5 from ops.audit_log where action like 'event.%'), true);
