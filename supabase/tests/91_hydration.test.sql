-- Agua y sal: el cuestionario viene de la semilla (y la migración lo añade a una base ya sembrada, sin duplicar),
-- los objetivos los cambia solo el dueño y el aviso de beber sale solo dentro de la ventana, tras el tiempo
-- elegido sin registrar agua, una vez por tramo y hasta llegar al objetivo; respeta la pausa.
\set ON_ERROR_STOP on
\ir _helpers.sql

create function pg_temp.as_owner() returns void language sql as
$$ select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated"}', false) $$;
create function pg_temp.as_agent() returns void language sql as
$$ select set_config('request.jwt.claims', '{"sub":"11111111-1111-1111-1111-111111111111","role":"authenticated","client_id":"claude-test"}', false) $$;

create function pg_temp.drink(p_at timestamptz, p_ml integer) returns uuid language sql as
$$
  insert into core.entry (form_id, occurred_at, local_date, data, source, quality, actor, request_id)
  select f.id, p_at, (p_at at time zone 'Europe/Zurich')::date, jsonb_build_object('agua_ml', p_ml), 'dashboard', 'manual', 'owner', gen_random_uuid()
    from core.form f join core.area a on a.id = f.area_id where a.slug = 'nutricion' and f.slug = 'hidratacion'
  returning id
$$;

create function pg_temp.water(p_at timestamptz) returns text language sql as
$$ select (select string_agg(x ->> 'title' || ': ' || (x ->> 'body'), ' | ') from jsonb_array_elements(api.push_claim(p_at)) x where x ->> 'key' = 'agua') $$;

-- El cuestionario existe, es libre (no sale como pendiente) y tiene sus dos campos.
select pg_temp.assert_eq('form exists', (select f.cadence::text || ' ' || f.status::text from core.form f join core.area a on a.id = f.area_id
  where a.slug = 'nutricion' and f.slug = 'hidratacion'), 'free active');
select pg_temp.assert_eq('fields', (select string_agg(fd.key || ':' || fd.type::text, ',' order by fd.sort_order) from core.field fd join core.form f on f.id = fd.form_id
  where f.slug = 'hidratacion'), 'agua_ml:integer,sal_g:number');

-- La migración, sobre una base ya sembrada, no duplica; si falta el cuestionario, lo crea igual que la semilla.
\ir ../migrations/20270101000002_hydration_form.sql
select pg_temp.assert_eq('no duplicates', (select count(*) from core.field fd join core.form f on f.id = fd.form_id where f.slug = 'hidratacion'), 2::bigint);
delete from core.form f using core.area a where a.id = f.area_id and a.slug = 'nutricion' and f.slug = 'hidratacion';
\ir ../migrations/20270101000002_hydration_form.sql
select pg_temp.assert_eq('recreated', (select string_agg(fd.key || ':' || fd.unit, ',' order by fd.sort_order) from core.field fd join core.form f on f.id = fd.form_id
  where f.slug = 'hidratacion'), 'agua_ml:ml,sal_g:g');

-- Objetivos: por defecto 2,5 L y 6 g (la migración 4 sube la sal de 5 a 6 g solo si seguía en 5); solo el dueño los cambia, dentro de un rango razonable.
select pg_temp.as_owner();
select pg_temp.assert_eq('default goals', pg_temp.run_as('authenticated', $$(api.whoami()->>'water_goal_ml') || ' ' || (api.whoami()->>'salt_ref_g')$$), '2500 6');
select pg_temp.assert_fails('authenticated', $$select api.save_hydration_goals(100, 5)$$, '%between 500 and 8000%');
select pg_temp.assert_fails('authenticated', $$select api.save_hydration_goals(2500, 0)$$, '%between 1 and 30%');
select pg_temp.as_agent();
select pg_temp.assert_fails('authenticated', $$select api.save_hydration_goals(3000, 6)$$, '%agents cannot%');
select pg_temp.as_owner();
select pg_temp.run_as('authenticated', $$api.save_hydration_goals(3000, 5.5)$$);
select pg_temp.assert_eq('goals saved', pg_temp.run_as('authenticated', $$(api.whoami()->>'water_goal_ml') || ' ' || (api.whoami()->>'salt_ref_g')$$), '3000 5.5');
select pg_temp.run_as('authenticated', $$api.save_hydration_goals(2500, 6)$$);

-- (90_push lo apagó para probar los otros dos avisos: aquí se enciende y se prueba el de agua.)
update core.push_reminder set enabled = true where key = 'agua';

-- El aviso: por defecto de 06:00 a 19:00, cada 2 h, todos los días. Hay que poder verlo y cambiarlo.
select pg_temp.assert_eq('default reminder', pg_temp.run_as('authenticated', $$(select (x->>'at') || '-' || (x->>'until') || ' cada ' || (x->>'every_min') || ' ' || (x->>'enabled')
  from jsonb_array_elements(api.push_settings()->'reminders') x where x->>'key' = 'agua')$$), '06:00-19:00 cada 120 true');
select pg_temp.assert_fails('authenticated', $$select api.save_push_reminder('agua', true, '10:00', array[1]::smallint[], '09:00')$$, '%until must be after%');
select pg_temp.assert_fails('authenticated', $$select api.save_push_reminder('agua', true, '06:00', array[1]::smallint[], '19:00', 10)$$, '%check%');
select pg_temp.as_agent();
select pg_temp.assert_fails('authenticated', $$select api.save_push_reminder('agua', false, '06:00', array[1]::smallint[])$$, '%agents cannot%');
select pg_temp.as_owner();
-- Guardar los otros avisos (sin ventana) no toca la del agua.
select pg_temp.run_as('authenticated', $$api.save_push_reminder('dia', true, '05:30', array[1,2,3,4,5,6,7]::smallint[])$$);
select pg_temp.assert_eq('agua untouched', (select until_time::text || ' ' || every_min from core.push_reminder where key = 'agua'), '19:00:00 120');

-- Martes 12-ene-2027, Zúrich (+01). Sin nada registrado: el primer aviso, 2 h después de abrir la ventana.
delete from core.push_nudge where key = 'agua';
select pg_temp.assert_eq('before window', pg_temp.water('2027-01-12 05:59+01'), null::text);
select pg_temp.assert_eq('too early', pg_temp.water('2027-01-12 07:59+01'), null::text);
select pg_temp.assert_eq('first nudge', pg_temp.water('2027-01-12 08:00+01'), 'Bebe agua: Aún no has registrado agua hoy. Hoy: 0,0 de 2,5 L.');
select pg_temp.assert_eq('once per stretch', pg_temp.water('2027-01-12 08:05+01'), null::text);
select pg_temp.assert_eq('and again after 2 h', pg_temp.water('2027-01-12 10:00+01'), 'Bebe agua: Aún no has registrado agua hoy. Hoy: 0,0 de 2,5 L.');

-- Registrar agua reinicia la cuenta: el siguiente aviso, 2 h después de la última bebida.
select pg_temp.drink('2027-01-12 10:30+01', 500);
select pg_temp.assert_eq('counts from the drink', pg_temp.water('2027-01-12 12:29+01'), null::text);
select pg_temp.assert_eq('nudge with total', pg_temp.water('2027-01-12 12:30+01'), 'Bebe agua: Llevas 2 h 00 min sin registrar agua. Hoy: 0,5 de 2,5 L.');

-- Un registro anulado o corregido no cuenta: solo la versión vigente.
select pg_temp.drink('2027-01-12 13:00+01', 300) as mistaken \gset
insert into core.entry (form_id, occurred_at, local_date, data, source, quality, actor, request_id, supersedes_id, is_void)
select form_id, '2027-01-12 13:01+01', local_date, data, 'dashboard', 'manual', 'owner', gen_random_uuid(), id, true
  from core.entry where id = :'mistaken';
select pg_temp.assert_eq('voided drink ignored', pg_temp.water('2027-01-12 14:30+01'), 'Bebe agua: Llevas 4 h 00 min sin registrar agua. Hoy: 0,5 de 2,5 L.');

-- Objetivo alcanzado: no más avisos ese día.
select pg_temp.drink('2027-01-12 14:35+01', 2000);
select pg_temp.assert_eq('goal reached', pg_temp.water('2027-01-12 18:00+01'), null::text);
-- El día siguiente empieza de cero, aunque ayer hubiera aviso.
select pg_temp.assert_eq('next day', pg_temp.water('2027-01-13 08:00+01'), 'Bebe agua: Aún no has registrado agua hoy. Hoy: 0,0 de 2,5 L.');
-- Fuera de la ventana (19:00) no avisa.
select pg_temp.assert_eq('after window', pg_temp.water('2027-01-13 19:05+01'), null::text);

-- Menos de una hora sin beber (ventana y cadencia cortas) y días elegidos.
select pg_temp.run_as('authenticated', $$api.save_push_reminder('agua', true, '08:00', array[1,2,3,4,5]::smallint[], '12:00', 45)$$);
select pg_temp.assert_eq('custom interval', pg_temp.water('2027-01-14 08:45+01'), 'Bebe agua: Aún no has registrado agua hoy. Hoy: 0,0 de 2,5 L.');
select pg_temp.drink('2027-01-14 09:00+01', 250);
select pg_temp.assert_eq('minutes wording', pg_temp.water('2027-01-14 09:45+01'), 'Bebe agua: Llevas 45 min sin registrar agua. Hoy: 0,3 de 2,5 L.');
select pg_temp.assert_eq('not on chosen days off (Saturday)', pg_temp.water('2027-01-16 09:45+01'), null::text);

-- Desactivado, sin cuestionario o en pausa: nada.
update core.push_reminder set enabled = false where key = 'agua';
select pg_temp.assert_eq('disabled', pg_temp.water('2027-01-15 11:00+01'), null::text);
update core.push_reminder set enabled = true where key = 'agua';
update core.form f set status = 'archived' from core.area a where a.id = f.area_id and a.slug = 'nutricion' and f.slug = 'hidratacion';
select pg_temp.assert_eq('form archived', pg_temp.water('2027-01-15 11:00+01'), null::text);
update core.form f set status = 'active' from core.area a where a.id = f.area_id and a.slug = 'nutricion' and f.slug = 'hidratacion';
select pg_temp.assert_eq('active again', pg_temp.water('2027-01-15 11:00+01'), 'Bebe agua: Aún no has registrado agua hoy. Hoy: 0,0 de 2,5 L.');
update core.push_config set paused_until = date '2027-01-20' where singleton;
select pg_temp.assert_eq('paused', pg_temp.water('2027-01-18 15:00+01'), null::text);
update core.push_config set paused_until = null where singleton;

-- Nadie más toca la tabla del último aviso.
select pg_temp.assert_fails('authenticated', 'select count(*) from core.push_nudge', '%permission denied%');
