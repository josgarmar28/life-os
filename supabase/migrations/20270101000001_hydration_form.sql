-- LIFE OS · Cuestionario «Agua y sal» (nutricion/hidratacion) para registrar el agua y la sal.
--
-- Pide martagon el 1-ene-2027 (hilo "Controlar agua y sal con recordatorios"). Cadencia libre: no sale
-- como pendiente. Cada toque es un registro con agua_ml o sal_g; el total del día es la suma de los vigentes.
-- Los registros siguen siendo de solo inserción: deshacer = anular, corregir = versión nueva.
-- En una base nueva el cuestionario lo crea la semilla; aquí se añade a la ya sembrada (idempotente).

insert into core.form (area_id, slug, name, description, cadence, sort_order)
select a.id, 'hidratacion', 'Agua y sal', 'Cada toque suma al total del día. La sal es una estimación.', 'free', 20
  from core.area a
 where a.slug = 'nutricion'
on conflict (area_id, slug) do nothing;

insert into core.field (form_id, key, label, help, type, unit, min, max, step, sort_order)
select f.id, v.key, v.label, v.help, v.type::core.field_type, v.unit, v.min, v.max, v.step, v.sort_order
  from core.form f
  join core.area a on a.id = f.area_id and a.slug = 'nutricion'
  cross join (values
    ('agua_ml', 'Agua', 'Lo que acabas de beber, en ml (un vaso ≈ 250, una botella ≈ 500).', 'integer', 'ml', 1::numeric, 3000::numeric, null::numeric, 10),
    ('sal_g', 'Sal (estimada)', 'Gramos de sal, no de sodio (1 g de sal ≈ 0,4 g de sodio). Es una estimación.', 'number', 'g', 0.1::numeric, 30::numeric, 0.1::numeric, 20)
  ) as v (key, label, help, type, unit, min, max, step, sort_order)
 where f.slug = 'hidratacion'
on conflict (form_id, key) do nothing;
