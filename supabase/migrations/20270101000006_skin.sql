-- LIFE OS · Piel: área con su registro de rutina y su seguimiento mensual, y la pauta de activos.
--
-- Pide martagon el 1-ene-2027 (hilo "Añadir rutina de piel al dashboard"). Fuente: piel/01 §9 y piel/03 §2.
--  * Área «Piel» con dos cuestionarios: «Rutina de piel» (cadencia libre: cada toque de la tarjeta de Hoy es un
--    registro de mañana o de noche, con el activo y la reacción) y «Seguimiento mensual» (junto a las fotos, que
--    NO entran nunca aquí).
--  * La pauta de activos (qué noches retinol y qué noches ácido salicílico, y desde qué día) vive en core.setting
--    'skin_routine'. Es una PROPUESTA editable por el dueño, no una prescripción: lo clínico lo decide el dermatólogo.
-- En una base nueva el área la crea la semilla; aquí se añade a la ya sembrada (idempotente): si aún no hay
-- ninguna área sembrada, no hace nada (como la migración de agua y sal).

insert into core.area (slug, name, description, icon, sort_order)
select 'piel', 'Piel', 'Rutina de mañana y noche y seguimiento. Las fotos van solo a la carpeta privada, nunca aquí.', '🧴', 75
 where exists (select 1 from core.area where slug = 'sueno')
on conflict (slug) do nothing;

insert into core.form (area_id, slug, name, description, cadence, sort_order)
select a.id, v.slug, v.name, v.description, v.cadence::core.cadence, v.sort_order
  from core.area a
  cross join (values
    ('rutina', 'Rutina de piel', 'Se marca desde la tarjeta de Hoy: mañana y noche, con el activo y cualquier reacción.', 'free', 10),
    ('seguimiento', 'Seguimiento mensual', 'Junto con las fotos de cada 4 semanas (luz y distancia iguales, sin flash ni filtros).', 'monthly', 20)
  ) as v (slug, name, description, cadence, sort_order)
 where a.slug = 'piel'
on conflict (area_id, slug) do nothing;

insert into core.field (form_id, key, label, help, type, unit, min, max, options, required, on_overview, sort_order)
select f.id, v.key, v.label, v.help, v.type::core.field_type, '', v.min, v.max, v.options::jsonb, v.required, false, v.sort_order
  from core.form f
  join core.area a on a.id = f.area_id and a.slug = 'piel'
  join (values
    ('rutina', 'manana', 'Rutina de mañana hecha', '', 'boolean', null::numeric, null::numeric, '[]', false, 10),
    ('rutina', 'noche', 'Rutina de noche hecha', '', 'boolean', null, null, '[]', false, 20),
    ('rutina', 'activo', 'Activo de la noche', 'Retinol y ácido salicílico nunca la misma noche.', 'choice', null, null,
      '[{"value":"ninguno","label":"Ninguno"},{"value":"retinol","label":"Retinol"},{"value":"salicilico","label":"Ácido salicílico"}]', false, 30),
    ('rutina', 'reaccion', 'Reacción de la piel', 'Si dura más de 1-2 días, pausa el último activo que añadiste.', 'multi', null, null,
      '[{"value":"escozor","label":"Escozor"},{"value":"rojez","label":"Rojez"},{"value":"descamacion","label":"Descamación"},{"value":"sequedad","label":"Sequedad"},{"value":"granos","label":"Granos nuevos"}]', false, 40),
    ('rutina', 'notas', 'Notas', '', 'text', null, null, '[]', false, 50),
    ('seguimiento', 'impresion', 'Impresión general (5 = mucho mejor)', '', 'scale', 1, 5, '[]', true, 10),
    ('seguimiento', 'marcas', 'Marcas de granos pasados (5 = mucho menos visibles)', '', 'scale', 1, 5, '[]', false, 20),
    ('seguimiento', 'irritacion', 'Irritación del último mes (0 = ninguna)', '', 'scale', 0, 5, '[]', false, 30),
    ('seguimiento', 'fotos_hechas', 'Fotos de control hechas', 'Cara de frente y de ambos lados; se guardan en la carpeta privada, no aquí.', 'boolean', null, null, '[]', false, 40),
    ('seguimiento', 'notas', 'Notas', '', 'text', null, null, '[]', false, 50)
  ) as v (form_slug, key, label, help, type, min, max, options, required, sort_order) on v.form_slug = f.slug
on conflict (form_id, key) do nothing;

---------------------------------------------------------------------------
-- Pauta de activos (propuesta editable)
---------------------------------------------------------------------------

-- Pauta completa desde el primer día (decisión de martagon, 1-ene-2027: «solo la versión completa directamente»):
-- retinol lunes, miércoles y viernes, salicílico domingo. Días ISO (1 = lunes … 7 = domingo).
-- Arranque gradual OPCIONAL: con phase1_days > 0, los primeros días desde start rige la fase 1 (por defecto retinol
-- lunes y jueves y salicílico sábado). Con 0 no se usa.
-- start = null hasta que él diga «empiezo hoy» (tras las fotos de base).
insert into core.setting (key, value) values ('skin_routine', jsonb_build_object(
  'start', null, 'phase1_days', 0,
  'phase1', jsonb_build_object('retinol', jsonb_build_array(1, 4), 'salicilico', jsonb_build_array(6)),
  'phase2', jsonb_build_object('retinol', jsonb_build_array(1, 3, 5), 'salicilico', jsonb_build_array(7))
)) on conflict (key) do nothing;

create or replace function api.whoami() returns jsonb
language sql stable security definer set search_path = pg_catalog, core as
$$
  select jsonb_build_object('is_owner', core.is_owner(), 'actor', core.actor(), 'timezone', core.timezone(),
    'tracking_from', (select value #>> '{}' from core.setting where key = 'tracking_from'),
    'water_goal_ml', (select (value #>> '{}')::integer from core.setting where key = 'water_goal_ml'),
    'salt_ref_g', (select (value #>> '{}')::numeric from core.setting where key = 'salt_ref_g'),
    'skin_routine', (select value from core.setting where key = 'skin_routine'));
$$;

-- Comprueba un conjunto de días de una fase: lista de enteros 1-7, sin repetir.
create or replace function core.skin_days_ok(p_days jsonb) returns boolean
language sql immutable set search_path = pg_catalog as
$$
  select p_days is not null and jsonb_typeof(p_days) = 'array'
     and not exists (select 1 from jsonb_array_elements(p_days) d
                      where jsonb_typeof(d) <> 'number' or (d #>> '{}') !~ '^[1-7]$')
     and (select count(*) = count(distinct d) from jsonb_array_elements(p_days) d)
$$;

create or replace function api.save_skin_routine(p_routine jsonb) returns void
language plpgsql security definer set search_path = pg_catalog, core as
$$
declare
  v_start   text := nullif(p_routine ->> 'start', '');
  v_phase1  integer;
  v_phase   text;
begin
  perform core.require_owner(false);
  if p_routine is null or jsonb_typeof(p_routine) <> 'object' then
    raise exception 'routine must be an object';
  end if;
  if v_start is not null then
    if v_start !~ '^\d{4}-\d{2}-\d{2}$' then
      raise exception 'start must be a date (YYYY-MM-DD) or null';
    end if;
    perform v_start::date;
  end if;
  if jsonb_typeof(p_routine -> 'phase1_days') is distinct from 'number' or (p_routine ->> 'phase1_days') !~ '^\d+$' then
    raise exception 'phase1_days must be a whole number between 0 and 90';
  end if;
  v_phase1 := (p_routine ->> 'phase1_days')::integer;
  if v_phase1 not between 0 and 90 then
    raise exception 'phase1_days must be a whole number between 0 and 90';
  end if;
  foreach v_phase in array array['phase1', 'phase2'] loop
    if not core.skin_days_ok(p_routine -> v_phase -> 'retinol') or not core.skin_days_ok(p_routine -> v_phase -> 'salicilico') then
      raise exception '% needs retinol and salicilico as lists of weekdays 1-7 without repeats', v_phase;
    end if;
    -- Nunca los dos activos la misma noche.
    if exists (select 1 from jsonb_array_elements(p_routine -> v_phase -> 'retinol') r
                join jsonb_array_elements(p_routine -> v_phase -> 'salicilico') s on r = s) then
      raise exception '% cannot have retinol and salicilico the same night', v_phase;
    end if;
  end loop;

  -- Solo se guardan las claves conocidas.
  insert into core.setting (key, value, updated_at) values ('skin_routine', jsonb_build_object(
    'start', to_jsonb(v_start), 'phase1_days', v_phase1,
    'phase1', jsonb_build_object('retinol', p_routine -> 'phase1' -> 'retinol', 'salicilico', p_routine -> 'phase1' -> 'salicilico'),
    'phase2', jsonb_build_object('retinol', p_routine -> 'phase2' -> 'retinol', 'salicilico', p_routine -> 'phase2' -> 'salicilico')
  ), now())
  on conflict (key) do update set value = excluded.value, updated_at = now();
  perform core.audit('skin.routine', 'core.setting', 'skin_routine', p_routine);
end
$$;

revoke execute on function core.skin_days_ok(jsonb) from public;
revoke execute on function api.save_skin_routine(jsonb) from public;
grant execute on function api.save_skin_routine(jsonb) to authenticated;
