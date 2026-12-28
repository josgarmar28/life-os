-- Día en que empieza el registro: él decide el 28-dic-2026 registrar y seguir todo desde el lunes
-- 4-ene-2027. Antes de esa fecha el dashboard no marca nada como pendiente ni como hueco en la semana
-- (se puede registrar igual). Es un ajuste: cambiarlo o borrarlo no toca ningún registro.
insert into core.setting (key, value) values ('tracking_from', '"2027-01-04"') on conflict (key) do nothing;

create or replace function api.whoami() returns jsonb
language sql stable security definer set search_path = pg_catalog, core as
$$
  select jsonb_build_object('is_owner', core.is_owner(), 'actor', core.actor(), 'timezone', core.timezone(),
    'tracking_from', (select value #>> '{}' from core.setting where key = 'tracking_from'));
$$;
