import { expect, test } from '@playwright/test';
import { ensureOwner, login, setOwnerPassword, sql } from './helpers';

// Domingos pasados (la base rechaza registros futuros): uno distinto por repetición.
// El formulario «Carrera» no está en la semilla (en el real lo aprobó el dueño desde Propuestas): se crea igual aquí.
const CARRERA = `
  insert into core.form (area_id, slug, name, cadence, sort_order)
  select a.id, 'carrera', 'Carrera', 'per_session', 40 from core.area a where a.slug = 'entreno'
  on conflict (area_id, slug) do nothing;
  insert into core.field (form_id, key, label, type, min, max, options, required, sort_order)
  select f.id, v.key, v.label, v.type::core.field_type, v.min, v.max, v.options::jsonb, v.required, v.sort
  from core.form f join core.area a on a.id = f.area_id and a.slug = 'entreno' and f.slug = 'carrera',
  (values
    ('estado', 'La hiciste', 'choice', null::numeric, null::numeric, '[{"value":"hecha","label":"Hecha"},{"value":"saltada","label":"Saltada"}]', true, 10),
    ('nivel', 'Nivel', 'integer', 1, 9, '[]', false, 20),
    ('trote_min', 'Minutos de trote', 'integer', 0, 90, '[]', false, 30),
    ('esfuerzo', 'Esfuerzo', 'scale', 0, 10, '[]', false, 40),
    ('molestia', 'Molestia', 'scale', 0, 10, '[]', false, 50),
    ('molestia_zona', 'Zona de la molestia', 'multi', null, null, '[{"value":"espinilla","label":"Espinilla"},{"value":"aquiles","label":"Aquiles"},{"value":"rodilla","label":"Rodilla"},{"value":"pie","label":"Pie"},{"value":"cadera","label":"Cadera"},{"value":"otra","label":"Otra"}]', false, 60),
    ('distancia', 'Distancia', 'number', 0, 50, '[]', false, 70),
    ('fc_media', 'FC media', 'integer', 40, 220, '[]', false, 80),
    ('notas', 'Notas', 'text', null, null, '[]', false, 90)
  ) as v(key, label, type, min, max, options, required, sort)
  on conflict (form_id, key) do nothing;`;

test.beforeAll(async () => {
  await ensureOwner();
  await setOwnerPassword();
  sql(CARRERA);
});

const rows = (slug: string, day: string) => sql(`select e.data::text from api.entries e join core.form f on f.id = e.form_id where f.slug = '${slug}' and e.local_date = '${day}'`);

test('carrera: temporizador por fases, pausa que no cuenta y registro', async ({ page }, info) => {
  const DAY = `2026-10-${String(4 + 7 * info.repeatEachIndex).padStart(2, '0')}`;
  await page.clock.install({ time: new Date(`${DAY}T07:45:00+01:00`) });
  await login(page);
  await page.goto(`/cardio/${DAY}/carrera`);
  await expect(page.getByRole('heading', { name: 'Carrera' })).toBeVisible();
  await expect(page.getByText(/La carrera empieza el domingo/)).toBeVisible();

  await page.getByRole('radio', { name: '1', exact: true }).click();
  await page.getByRole('button', { name: 'Empezar' }).click();
  await expect(page.getByRole('timer')).toHaveText('5:00');
  await expect(page.getByText('Andar (calentar)')).toBeVisible();

  // Tras 5 min de calentamiento empieza el primer trote de 1 min.
  await page.clock.runFor('05:01');
  await expect(page.locator('.cardio-kind')).toHaveText('Trotar');
  await expect(page.getByText('1 de 8')).toBeVisible();
  await expect(page.getByRole('timer')).toHaveText('0:59');

  // En pausa el reloj no avanza.
  await page.getByRole('button', { name: 'Pausa' }).click();
  await expect(page.getByText('En pausa')).toBeVisible();
  await page.clock.runFor('02:00');
  await expect(page.getByRole('timer')).toHaveText('0:59');
  await page.getByRole('button', { name: 'Seguir' }).click();
  await page.clock.runFor('01:00');
    await expect(page.getByText('Siguiente:')).toBeVisible();

  // Terminar antes: se guarda lo hecho como «hecha», sin inventar los minutos de trote.
  page.once('dialog', (d) => void d.accept());
  await page.getByRole('button', { name: 'Terminar ya' }).click();
  await expect(page.getByRole('heading', { name: 'Terminado antes' })).toBeVisible();
  await page.getByLabel(/^Esfuerzo/).fill('3');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText('Sesión terminada')).toBeVisible();

  const saved = JSON.parse(rows('carrera', DAY).split('\n')[0]) as Record<string, unknown>;
  expect(saved).toMatchObject({ estado: 'hecha', nivel: 1, esfuerzo: 3, molestia: 0 });
  expect(saved.trote_min).toBeUndefined();
  expect(String(saved.notas)).toContain('terminada antes');
});

test('airbike: protocolo A de 28 min y registro de los minutos', async ({ page }, info) => {
  // Miércoles pasado: 2026-10-07 y siguientes.
  const DAY = `2026-10-${String(7 + 7 * info.repeatEachIndex).padStart(2, '0')}`;
  await page.clock.install({ time: new Date(`${DAY}T06:00:00+01:00`) });
  await login(page);
  await page.goto(`/cardio/${DAY}/airbike`);
  await expect(page.getByRole('radio', { name: /^A/ })).toHaveAttribute('aria-checked', 'true');
  await expect(page.getByText('28 min en total')).toBeVisible();
  await page.getByRole('button', { name: 'Empezar' }).click();
  await page.clock.runFor('05:01');
  await expect(page.locator('.cardio-kind')).toHaveText('Fuerte');
  await expect(page.getByText('1 de 8')).toBeVisible();
  await page.clock.runFor('00:40');
  await expect(page.locator('.cardio-kind')).toHaveText('Suave');

  // Se completa el protocolo y se pasa solo al cierre.
  await page.clock.runFor('23:00');
  await expect(page.getByRole('heading', { name: '¡Terminado!' })).toBeVisible();
  await expect(page.getByLabel('Minutos')).toHaveValue('28');
  await page.getByLabel(/^Esfuerzo/).fill('7');
  await page.getByRole('button', { name: 'Guardar', exact: true }).click();
  await expect(page.getByText('Sesión terminada')).toBeVisible();

  const saved = JSON.parse(rows('cardio', DAY).split('\n')[0]) as Record<string, unknown>;
  expect(saved).toMatchObject({ tipo: 'airbike', duracion: 28, esfuerzo: 7 });
  expect(String(saved.notas)).toContain('Protocolo A');
});
