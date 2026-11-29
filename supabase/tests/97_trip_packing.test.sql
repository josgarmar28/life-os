-- Maleta del viaje: preparar, deshacer, llegar y volver mueven las prendas entre armarios en una sola llamada,
-- con traslados registrados; solo el dueño (Claude no mueve la ropa de la maleta).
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
delete from core.trip;
delete from core.gym_period;
delete from core.week_plan;

select pg_temp.as_owner();
select pg_temp.run_as('authenticated', $$api.save_garment(jsonb_build_object('name', 'Camiseta gris', 'category', 'camiseta', 'closet_id', (select id from api.closets where slug = 'suiza')), null, '99999999-0000-0000-0000-0000000000a1')$$);
select pg_temp.run_as('authenticated', $$api.save_garment(jsonb_build_object('name', 'Camiseta negra', 'category', 'camiseta', 'closet_id', (select id from api.closets where slug = 'suiza')), null, '99999999-0000-0000-0000-0000000000a2')$$);
select pg_temp.run_as('authenticated', $$api.save_garment(jsonb_build_object('name', 'Short', 'category', 'short', 'closet_id', (select id from api.closets where slug = 'suiza')), null, '99999999-0000-0000-0000-0000000000a3')$$);
select set_config('t.g1', (select id::text from core.garment where name = 'Camiseta gris'), false);
select set_config('t.g2', (select id::text from core.garment where name = 'Camiseta negra'), false);
select set_config('t.g3', (select id::text from core.garment where name = 'Short'), false);
select set_config('t.ch', (select id::text from core.closet where slug = 'suiza'), false);
select set_config('t.es', (select id::text from core.closet where slug = 'espana'), false);

select pg_temp.run_as('authenticated', $$api.save_trip('{"kind":"espana","date_from":"2027-01-22","date_to":"2027-01-24","leave_time":"16:00","return_home_time":"17:30"}'::jsonb, '33333333-3333-3333-3333-333333333391')$$);
select set_config('t.trip', (select id::text from core.trip), false);

-- Preparar la maleta: pasan a tránsito, quedan apuntadas y el checklist marca la maleta.
select pg_temp.assert_eq('pack moves', pg_temp.run_as('authenticated', format($$api.pack_trip('%s', array['%s','%s','%s']::uuid[], '44444444-0000-0000-0000-000000000001')$$, current_setting('t.trip'), current_setting('t.g1'), current_setting('t.g2'), current_setting('t.g3'))), '3');
select pg_temp.assert_eq('in transit', (select count(*) from core.garment where closet_id is null and name in ('Camiseta gris', 'Camiseta negra', 'Short')), 3::bigint);
select pg_temp.assert_eq('packed recorded', (select cardinality(packed) from core.trip), 3);
select pg_temp.assert_eq('checklist maleta', (select checklist ->> 'maleta' from core.trip), 'true');
select pg_temp.assert_eq('visible in view', (select cardinality(packed) from api.trips), 3);
select pg_temp.assert_eq('pack moves logged', (select count(*) from core.garment_move where note = 'maleta del viaje'), 3::bigint);

-- No se puede preparar dos veces ni con prendas que no existen.
select pg_temp.assert_fails('authenticated', format($$select api.pack_trip('%s', array['%s']::uuid[], '44444444-0000-0000-0000-000000000002')$$, current_setting('t.trip'), current_setting('t.g1')), '%trip cannot be packed%');

-- Deshacer: vuelven a casa y se puede preparar otra vez.
select pg_temp.run_as('authenticated', format($$api.unpack_trip('%s', '%s', '44444444-0000-0000-0000-000000000003')$$, current_setting('t.trip'), current_setting('t.ch')));
select pg_temp.assert_eq('home again', (select count(*) from core.garment where closet_id = current_setting('t.ch')::uuid and name in ('Camiseta gris', 'Camiseta negra', 'Short')), 3::bigint);
select pg_temp.assert_eq('maleta cleared', (select (checklist ? 'maleta')::text || cardinality(packed)::text || (packed_at is null)::text from core.trip), 'false0true');
select pg_temp.assert_fails('authenticated', format($$select api.pack_trip('%s', array['%s']::uuid[], '44444444-0000-0000-0000-000000000004')$$, current_setting('t.trip'), gen_random_uuid()), '%garment not found%');
select pg_temp.assert_fails('authenticated', format($$select api.pack_trip('%s', array[]::uuid[], '44444444-0000-0000-0000-000000000005')$$, current_setting('t.trip')), '%pack between 1 and 200%');

select pg_temp.run_as('authenticated', format($$api.pack_trip('%s', array['%s','%s','%s']::uuid[], '44444444-0000-0000-0000-000000000006')$$, current_setting('t.trip'), current_setting('t.g1'), current_setting('t.g2'), current_setting('t.g3')));

-- Llegar: entran en el armario de España. No se puede volver sin haber llegado.
select pg_temp.assert_fails('authenticated', format($$select api.return_trip('%s', '%s', array[]::uuid[], '44444444-0000-0000-0000-000000000007')$$, current_setting('t.trip'), current_setting('t.ch')), '%no garments to return%');
select pg_temp.run_as('authenticated', format($$api.arrive_trip('%s', '%s', '44444444-0000-0000-0000-000000000008')$$, current_setting('t.trip'), current_setting('t.es')));
select pg_temp.assert_eq('in spain', (select count(*) from core.garment where closet_id = current_setting('t.es')::uuid and name in ('Camiseta gris', 'Camiseta negra', 'Short')), 3::bigint);
select pg_temp.assert_eq('arrived', (select (arrived_at is not null)::text from core.trip), 'true');
select pg_temp.assert_fails('authenticated', format($$select api.arrive_trip('%s', '%s', '44444444-0000-0000-0000-000000000009')$$, current_setting('t.trip'), current_setting('t.es')), '%no open packing%');

-- Volver: regresa lo que viajó salvo lo que se queda allí.
select pg_temp.assert_eq('return moves', pg_temp.run_as('authenticated', format($$api.return_trip('%s', '%s', array['%s']::uuid[], '44444444-0000-0000-0000-00000000000a')$$, current_setting('t.trip'), current_setting('t.ch'), current_setting('t.g3'))), '2');
select pg_temp.assert_eq('kept in spain', (select name from core.garment where closet_id = current_setting('t.es')::uuid and name in ('Camiseta gris', 'Camiseta negra', 'Short')), 'Short');
select pg_temp.assert_eq('home has two', (select count(*) from core.garment where closet_id = current_setting('t.ch')::uuid and name in ('Camiseta gris', 'Camiseta negra', 'Short')), 2::bigint);
select pg_temp.assert_eq('returned', (select (returned_at is not null)::text from core.trip), 'true');

-- Permisos: Claude y los desconocidos no mueven la maleta.
select pg_temp.as_agent();
select pg_temp.assert_fails('authenticated', format($$select api.pack_trip('%s', array['%s']::uuid[], '44444444-0000-0000-0000-00000000000b')$$, current_setting('t.trip'), current_setting('t.g1')), '%agents cannot do this directly%');
select pg_temp.as_stranger();
select pg_temp.assert_fails('authenticated', format($$select api.arrive_trip('%s', '%s', '44444444-0000-0000-0000-00000000000c')$$, current_setting('t.trip'), current_setting('t.es')), '%not authorized%');
select pg_temp.as_owner();

select pg_temp.assert_eq('audited', (select count(*) >= 5 from ops.audit_log where action in ('trip.pack', 'trip.unpack', 'trip.arrive', 'trip.return')), true);
\echo OK 97_trip_packing
