-- Piel: el área viene de la semilla (y la migración la añade a una base ya sembrada, sin duplicar), y la pauta
-- de activos solo la cambia el dueño, con días válidos y sin retinol y salicílico la misma noche.
\set ON_ERROR_STOP on
\ir _helpers.sql

create function pg_temp.as_owner() returns void language sql as
$$ select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', false) $$;
create function pg_temp.as_agent() returns void language sql as
$$ select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated","client_id":"claude-test"}', false) $$;

-- Estructura: dos cuestionarios, la rutina libre (no sale como pendiente) y el seguimiento mensual.
select pg_temp.assert_eq('forms', (select string_agg(f.slug || ':' || f.cadence::text, ',' order by f.sort_order)
  from core.form f join core.area a on a.id = f.area_id where a.slug = 'piel'), 'rutina:free,seguimiento:monthly');
select pg_temp.assert_eq('rutina fields', (select string_agg(fd.key || ':' || fd.type::text, ',' order by fd.sort_order)
  from core.field fd join core.form f on f.id = fd.form_id join core.area a on a.id = f.area_id where a.slug = 'piel' and f.slug = 'rutina'),
  'manana:boolean,noche:boolean,activo:choice,reaccion:multi,notas:text');
select pg_temp.assert_eq('seguimiento required', (select string_agg(fd.key, ',' order by fd.sort_order)
  from core.field fd join core.form f on f.id = fd.form_id join core.area a on a.id = f.area_id
  where a.slug = 'piel' and f.slug = 'seguimiento' and fd.required), 'impresion');

-- La migración, sobre una base ya sembrada, no duplica; si falta el área, la crea igual que la semilla.
\ir ../migrations/20270101000006_skin.sql
select pg_temp.assert_eq('no duplicate area', (select count(*) from core.area where slug = 'piel'), 1::bigint);
select pg_temp.assert_eq('no duplicate fields', (select count(*) from core.field fd join core.form f on f.id = fd.form_id join core.area a on a.id = f.area_id where a.slug = 'piel'), 10::bigint);
delete from core.area where slug = 'piel';
\ir ../migrations/20270101000006_skin.sql
select pg_temp.assert_eq('recreated', (select count(*) from core.field fd join core.form f on f.id = fd.form_id join core.area a on a.id = f.area_id where a.slug = 'piel'), 10::bigint);

-- Pauta por defecto: sin fecha de inicio y completa desde el primer día (retinol lunes-miércoles-viernes, salicílico
-- domingo); el arranque gradual (fase 1, retinol lunes y jueves, salicílico sábado) existe pero con 0 días.
select pg_temp.as_owner();
select pg_temp.assert_eq('default routine', pg_temp.run_as('authenticated', $$api.whoami() -> 'skin_routine'$$),
  '{"start": null, "phase1": {"retinol": [1, 4], "salicilico": [6]}, "phase2": {"retinol": [1, 3, 5], "salicilico": [7]}, "phase1_days": 0}');

-- Solo el dueño la cambia.
select pg_temp.as_agent();
select pg_temp.assert_fails('authenticated', $$select api.save_skin_routine('{"start":null,"phase1_days":14,"phase1":{"retinol":[1],"salicilico":[]},"phase2":{"retinol":[1],"salicilico":[]}}'::jsonb)$$, '%agents cannot%');
select pg_temp.as_owner();

-- Validaciones: retinol y salicílico la misma noche, días fuera de rango, repetidos, fase 1 absurda o fecha mala.
select pg_temp.assert_fails('authenticated', $$select api.save_skin_routine('{"start":null,"phase1_days":14,"phase1":{"retinol":[1,4],"salicilico":[4]},"phase2":{"retinol":[1],"salicilico":[]}}'::jsonb)$$, '%same night%');
select pg_temp.assert_fails('authenticated', $$select api.save_skin_routine('{"start":null,"phase1_days":14,"phase1":{"retinol":[1],"salicilico":[]},"phase2":{"retinol":[2],"salicilico":[2]}}'::jsonb)$$, '%same night%');
select pg_temp.assert_fails('authenticated', $$select api.save_skin_routine('{"start":null,"phase1_days":14,"phase1":{"retinol":[0],"salicilico":[]},"phase2":{"retinol":[1],"salicilico":[]}}'::jsonb)$$, '%weekdays 1-7%');
select pg_temp.assert_fails('authenticated', $$select api.save_skin_routine('{"start":null,"phase1_days":14,"phase1":{"retinol":[8],"salicilico":[]},"phase2":{"retinol":[1],"salicilico":[]}}'::jsonb)$$, '%weekdays 1-7%');
select pg_temp.assert_fails('authenticated', $$select api.save_skin_routine('{"start":null,"phase1_days":14,"phase1":{"retinol":[1,1],"salicilico":[]},"phase2":{"retinol":[1],"salicilico":[]}}'::jsonb)$$, '%weekdays 1-7%');
select pg_temp.assert_fails('authenticated', $$select api.save_skin_routine('{"start":null,"phase1_days":14,"phase1":{"retinol":["lunes"],"salicilico":[]},"phase2":{"retinol":[1],"salicilico":[]}}'::jsonb)$$, '%weekdays 1-7%');
select pg_temp.assert_fails('authenticated', $$select api.save_skin_routine('{"start":null,"phase1_days":14,"phase1":{"retinol":[1]},"phase2":{"retinol":[1],"salicilico":[]}}'::jsonb)$$, '%weekdays 1-7%');
select pg_temp.assert_fails('authenticated', $$select api.save_skin_routine('{"start":null,"phase1_days":120,"phase1":{"retinol":[1],"salicilico":[]},"phase2":{"retinol":[1],"salicilico":[]}}'::jsonb)$$, '%phase1_days%');
select pg_temp.assert_fails('authenticated', $$select api.save_skin_routine('{"start":null,"phase1_days":"dos","phase1":{"retinol":[1],"salicilico":[]},"phase2":{"retinol":[1],"salicilico":[]}}'::jsonb)$$, '%phase1_days%');
select pg_temp.assert_fails('authenticated', $$select api.save_skin_routine('{"start":"mañana","phase1_days":14,"phase1":{"retinol":[1],"salicilico":[]},"phase2":{"retinol":[1],"salicilico":[]}}'::jsonb)$$, '%start must be a date%');
select pg_temp.assert_fails('authenticated', $$select api.save_skin_routine('{"start":"2027-02-30","phase1_days":14,"phase1":{"retinol":[1],"salicilico":[]},"phase2":{"retinol":[1],"salicilico":[]}}'::jsonb)$$, '%out of range%');
select pg_temp.assert_fails('authenticated', $$select api.save_skin_routine('[1,2]'::jsonb)$$, '%must be an object%');
-- Nada de lo anterior cambió la pauta.
select pg_temp.assert_eq('unchanged', pg_temp.run_as('authenticated', $$api.whoami() -> 'skin_routine' ->> 'start'$$), null::text);

-- Guardar: empieza un día y solo se guardan las claves conocidas.
select pg_temp.run_as('authenticated', $$api.save_skin_routine('{"start":"2027-01-11","phase1_days":14,"phase1":{"retinol":[1,4],"salicilico":[6]},"phase2":{"retinol":[1,3,5],"salicilico":[7]},"otra":1}'::jsonb)$$);
select pg_temp.assert_eq('saved', pg_temp.run_as('authenticated', $$api.whoami() -> 'skin_routine'$$),
  '{"start": "2027-01-11", "phase1": {"retinol": [1, 4], "salicilico": [6]}, "phase2": {"retinol": [1, 3, 5], "salicilico": [7]}, "phase1_days": 14}');
-- Sin salicílico en una fase es válido (lista vacía) y se puede volver a quitar la fecha.
select pg_temp.run_as('authenticated', $$api.save_skin_routine('{"start":null,"phase1_days":0,"phase1":{"retinol":[],"salicilico":[]},"phase2":{"retinol":[2,5],"salicilico":[]}}'::jsonb)$$);
select pg_temp.assert_eq('cleared', pg_temp.run_as('authenticated', $$(api.whoami() -> 'skin_routine' ->> 'start') is null$$), 'true');
select pg_temp.assert_eq('audited', (select count(*) from ops.audit_log where action = 'skin.routine'), 2::bigint);
