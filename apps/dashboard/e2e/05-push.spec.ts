import { expect, test } from '@playwright/test';
import { ensureOwner, login, setOwnerPassword, sql } from './helpers';

test.beforeAll(async () => {
  await ensureOwner();
  await setOwnerPassword();
});

test('avisos: activar desde Ajustes y elegir horas y días', async ({ page }) => {
  await login(page);
  await page.goto('/ajustes');
  const card = page.locator('.push-card');
  await expect(card.getByRole('heading', { name: 'Avisos' })).toBeVisible();
  await expect(card.getByRole('button', { name: /Activar avisos en este/ })).toBeVisible();

  // Revisión semanal: domingo 17:00 por defecto; pasa a las 18:00 y también el sábado.
  await card.getByLabel('Hora de Revisión semanal').fill('18:00');
  await expect.poll(() => sql(`select to_char(at_time, 'HH24:MI') from core.push_reminder where key = 'semana'`)).toBe('18:00');
  await card.getByRole('group', { name: 'Días de Revisión semanal' }).getByRole('button', { name: 'S', exact: true }).click();
  await expect.poll(() => sql(`select days::text from core.push_reminder where key = 'semana'`)).toBe('{6,7}');
  await expect(card.getByRole('group', { name: 'Días de Revisión semanal' }).getByRole('button', { name: 'S', exact: true })).toHaveAttribute('aria-pressed', 'true');

  // Desactivar "Empezar el día".
  await card.getByRole('checkbox', { name: /Empezar el día/ }).uncheck();
  await expect.poll(() => sql(`select enabled::text from core.push_reminder where key = 'dia'`)).toBe('false');
  await expect(card.getByLabel('Hora de Empezar el día')).toBeDisabled();
});

test('avisos: pausar hasta una fecha y quitar la pausa', async ({ page }) => {
  sql(`update core.push_config set paused_until = null where singleton`);
  await login(page);
  await page.goto('/ajustes');
  const card = page.locator('.push-card');
  const until = new Date(Date.now() + 10 * 86400000).toISOString().slice(0, 10);
  await card.getByLabel('Pausar hasta').fill(until);
  await card.getByRole('button', { name: 'Pausar', exact: true }).click();
  await expect(card.getByText(/En pausa hasta el/)).toBeVisible();
  expect(sql(`select paused_until::text from core.push_config`)).toBe(until);
  await card.getByRole('button', { name: 'Quitar la pausa' }).click();
  await expect(card.getByLabel('Pausar hasta')).toBeVisible();
  expect(sql(`select coalesce(paused_until::text, 'none') from core.push_config`)).toBe('none');
});
