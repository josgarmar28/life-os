import { expect, test } from '@playwright/test';
import { ensureOwner, login, setOwnerPassword, sql } from './helpers';

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  await ensureOwner();
  await setOwnerPassword();
});

test('cuerpo: fichas con tendencia, cambios de la semana y cobertura', async ({ page }) => {
  // Diez días de peso, de 74,0 a 73,1 (bajando), insertados como lo haría el formulario.
  sql(`insert into core.entry (form_id, occurred_at, local_date, data, source, quality, request_id, actor)
       select f.id, now() - (n || ' days')::interval, (current_date - n), jsonb_build_object('peso', 73.1 + n * 0.1), 'dashboard', 'manual', gen_random_uuid(), 'owner'
       from generate_series(0, 9) n join core.form f on f.slug = 'peso'`);
  await login(page);
  await page.locator('nav.tabs').getByRole('link', { name: 'Cuerpo' }).click();
  await expect(page.locator('h1', { hasText: 'Cuerpo' })).toBeVisible();
  await expect(page.getByRole('navigation', { name: 'Cuerpo' }).getByRole('link', { name: 'Resumen' })).toHaveAttribute('aria-current', 'page');
  const peso = page.locator('.metric-tile', { hasText: 'Peso' });
  await expect(peso).toContainText('73,1 kg');
  await expect(peso).toContainText('vs. semana anterior');
  await expect(page.getByRole('list', { name: 'Cambios de la semana' })).toContainText('Peso');
  await page.getByRole('radio', { name: '90 días' }).click();
  await expect(page.getByText('Últimos 90 días')).toBeVisible();
  await expect(card(page, 'Cobertura de registros')).toContainText(/Peso\d{2}\/90/); // ≥10 días (otras pruebas también pesan)
  // Las áreas sin datos no ocupan fichas vacías.
  await expect(page.getByRole('heading', { name: 'Áreas sin datos todavía' })).toBeVisible();
});

const card = (page: import('@playwright/test').Page, heading: string) =>
  page.locator('section.card').filter({ has: page.getByRole('heading', { name: heading }) });

test('tema: elegir Noche, que persista y volver a Automático', async ({ page }) => {
  await login(page);
  const html = page.locator('html');
  await expect(html).toHaveAttribute('data-theme', /calm|glass/);
  await page.locator('nav.tabs').getByRole('link', { name: 'Más' }).click();
  await page.getByRole('link', { name: /^Ajustes/ }).click();
  const tema = page.getByRole('radiogroup', { name: 'Tema' });
  await tema.getByRole('radio', { name: /Noche/ }).click();
  await expect(html).toHaveAttribute('data-theme', 'night');
  await expect(html).toHaveAttribute('data-scheme', 'dark');
  await page.reload();
  await expect(html).toHaveAttribute('data-theme', 'night'); // lo pone theme-init.js antes de pintar
  await tema.getByRole('radio', { name: /Calm/ }).click();
  await expect(html).toHaveAttribute('data-scheme', 'light');
  await tema.getByRole('radio', { name: /Automático/ }).click();
  expect(await page.evaluate(() => localStorage.getItem('lifeos.theme'))).toBeNull();
});
