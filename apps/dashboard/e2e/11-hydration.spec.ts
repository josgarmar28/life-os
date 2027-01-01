import { expect, test } from '@playwright/test';
import { ensureOwner, login, setOwnerPassword, sql } from './helpers';

test.beforeAll(async () => {
  await ensureOwner();
  await setOwnerPassword();
});

/** Suma de lo registrado hoy (versiones vigentes) en el cuestionario de agua y sal. */
const today = (key: string) => Number(sql(`
  select coalesce(sum((e.data ->> '${key}')::numeric), 0) from core.entry e
    join core.form f on f.id = e.form_id and f.slug = 'hidratacion'
   where e.local_date = (now() at time zone core.timezone())::date and not e.is_void
     and not exists (select 1 from core.entry n where n.supersedes_id = e.id)`));

test('agua y sal: un toque suma, deshacer anula y se ve el aviso para beber en Ajustes', async ({ page }) => {
  sql(`delete from core.entry where form_id in (select id from core.form where slug = 'hidratacion')`);
  await login(page);
  const card = page.locator('.hydro');
  await expect(card.getByRole('heading', { name: 'Agua y sal' })).toBeVisible();
  await expect(card.getByText('Aún no has registrado agua hoy')).toBeVisible();

  // Agua: dos toques rápidos y una cantidad propia.
  await card.getByRole('button', { name: '+250 ml' }).click();
  await expect(card.getByText('0,25 L', { exact: true })).toBeVisible();
  await card.getByRole('button', { name: '+500 ml' }).click();
  await expect(card.getByText('0,75 L', { exact: true })).toBeVisible();
  expect(today('agua_ml')).toBe(750);
  await card.getByRole('button', { name: 'Otra…' }).first().click();
  await card.getByLabel('Otra cantidad de agua, en ml').fill('330');
  await card.getByRole('button', { name: 'Añadir' }).click();
  await expect(card.getByText('1,08 L', { exact: true })).toBeVisible();
  expect(today('agua_ml')).toBe(1080);
  await expect(card.getByText(/Última bebida: /)).toBeVisible();

  // Deshacer el último toque anula ese registro (queda en el historial) y el total baja.
  await card.getByRole('button', { name: '+250 ml' }).click();
  await expect(card.getByText('1,33 L', { exact: true })).toBeVisible();
  await page.getByRole('button', { name: 'Deshacer' }).click();
  await expect(card.getByText('1,08 L', { exact: true })).toBeVisible();
  expect(today('agua_ml')).toBe(1080);
  expect(sql(`select count(*) from core.entry where is_void`)).not.toBe('0');

  // Sal: estimación, y pasa de 7,5 g (25 % sobre la referencia de 6 g).
  await card.getByRole('button', { name: '+2', exact: true }).click();
  await card.getByRole('button', { name: '+2', exact: true }).click();
  await expect(card.locator('.hydro-salt-fig strong')).toHaveText('4 g');
  expect(sql(`select quality from core.entry e join core.form f on f.id = e.form_id and f.slug = 'hidratacion' where e.data ? 'sal_g' and not e.is_void limit 1`)).toBe('estimated');
  await card.getByRole('button', { name: '+2', exact: true }).click();
  await card.getByRole('button', { name: '+2', exact: true }).click();
  await expect(card.getByText(/por encima de 7,5 g/)).toBeVisible();

  // Objetivos editables.
  await card.getByText('Objetivos, cuánta sal añadir y cómo se cuenta').click();
  await card.getByLabel('Agua al día (L)').fill('3');
  await card.getByLabel('Sal de referencia (g)').fill('7');
  await card.getByRole('button', { name: 'Guardar' }).click();
  await expect(card.getByText('Objetivos guardados.')).toBeVisible();
  await expect(card.locator('.hydro-figs')).toContainText('/ 3 L');
  expect(sql(`select value::text from core.setting where key = 'water_goal_ml'`)).toBe('3000');
  expect(sql(`select value::text from core.setting where key = 'salt_ref_g'`)).toBe('7');

  // Lo que hay en el historial de Nutrición y su gráfica por día.
  await page.goto('/a/nutricion/registros');
  await expect(page.locator('.hydro')).toBeVisible();
  await expect(page.getByText('Agua por día')).toBeVisible();
});

test('agua y sal: el aviso para beber se ajusta en Ajustes › Avisos', async ({ page }) => {
  await login(page);
  await page.goto('/ajustes');
  const card = page.locator('.push-card');
  await expect(card.getByRole('checkbox', { name: /Beber agua/ })).toBeChecked();
  await card.getByLabel('Inicio de la franja de Beber agua').fill('07:00');
  await expect.poll(() => sql(`select to_char(at_time, 'HH24:MI') from core.push_reminder where key = 'agua'`)).toBe('07:00');
  await card.getByLabel('Hasta', { exact: true }).fill('18:30');
  await expect.poll(() => sql(`select to_char(until_time, 'HH24:MI') from core.push_reminder where key = 'agua'`)).toBe('18:30');
  await card.getByLabel('Avisar si llevas sin registrar').selectOption('180');
  await expect.poll(() => sql(`select every_min::text from core.push_reminder where key = 'agua'`)).toBe('180');
  await card.getByRole('checkbox', { name: /Beber agua/ }).uncheck();
  await expect.poll(() => sql(`select enabled::text from core.push_reminder where key = 'agua'`)).toBe('false');
});
