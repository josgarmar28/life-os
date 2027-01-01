import { expect, test } from '@playwright/test';
import { fileURLToPath } from 'node:url';
import { card, ensureOwner, login, setOwnerPassword, sql } from './helpers';

// Calendario mensual: los planes puntuales se crean aquí, salen en el mes, en la agenda del día y en Hoy,
// y al cancelarlos desaparecen de todo. La rutina diaria no aparece en el calendario.
const PLANS = fileURLToPath(new URL('./fixtures/planes-prueba.json', import.meta.url));

test.describe.configure({ mode: 'serial' });

test.beforeAll(async () => {
  await ensureOwner();
  await setOwnerPassword();
  // Las pruebas anteriores comparten base: partimos sin viajes ni semanas elegidas (dejarían marcas en el mes).
  sql(`delete from core.event; delete from core.trip; delete from core.gym_period; delete from core.week_plan`);
});

test('planes puntuales: crear, verlos en el mes, en la agenda y en Hoy, editar y cancelar', async ({ page }) => {
  // Reloj fijo: el lunes 11 de enero de 2027.
  await page.clock.install({ time: new Date('2027-01-11T08:00:00+01:00') });
  await login(page);
  if (sql(`select count(*) from core.plan`) === '0') {
    await page.goto('/ajustes');
    const planes = card(page, 'Planes');
    await planes.getByLabel('Importar archivo de planes (.json)').setInputFiles(PLANS);
    await planes.getByRole('button', { name: 'Guardar 3 planes' }).click();
    await expect(planes.getByText(/^Guardado:/)).toBeVisible();
  }

  // Plan → Calendario, vacío.
  await page.locator('nav.tabs').getByRole('link', { name: 'Plan' }).click();
  await page.getByRole('navigation', { name: 'Plan' }).getByRole('link', { name: 'Calendario' }).click();
  await expect(page.getByRole('heading', { name: 'Calendario' })).toBeVisible();
  await expect(page.getByText('Sin planes este mes.')).toBeVisible();
  // La rutina diaria no sale: ninguna marca en un mes sin planes.
  await expect(page.locator('.cal-marks i')).toHaveCount(0);

  // Una cena con hora el viernes 15.
  await page.getByRole('link', { name: /Añadir plan/ }).click();
  await page.getByLabel('Qué es').fill('Cena con Pablo');
  await page.getByLabel('Día', { exact: true }).fill('2027-01-15');
  await page.getByLabel('Hora de inicio').fill('20:00');
  await page.getByLabel('Lugar (opcional)').fill('Lausana');
  await page.getByRole('button', { name: 'Guardar plan' }).click();

  // Vuelve al mes, con el día seleccionado y su plan a la vista.
  await expect(page).toHaveURL(/\/calendario\/2027-01\?d=2027-01-15/);
  await expect(page.getByRole('button', { name: /viernes.*15 de enero.*Cena con Pablo/i })).toHaveAttribute('aria-pressed', 'true');
  await expect(card(page, 'Planes del día').or(page.getByRole('region', { name: 'Planes del día' }))).toContainText('20:00');
  expect(sql(`select title || ':' || kind || ':' || date_from || ':' || start_time from core.event`)).toBe('Cena con Pablo:comida:2027-01-15:20:00:00');

  // Un plan de varios días (sin hora) aparece cada día.
  await page.getByRole('link', { name: /Añadir plan/ }).click();
  await page.getByLabel('Qué es').fill('Boda de Marta');
  await page.getByRole('button', { name: 'Quedada' }).click();
  await page.getByLabel('Día', { exact: true }).fill('2027-01-22');
  await page.getByLabel('Hasta (si dura varios días)').fill('2027-01-24');
  await expect(page.getByLabel('Hora de inicio')).toHaveCount(0);
  await page.getByRole('button', { name: 'Guardar plan' }).click();
  await page.getByRole('button', { name: /sábado.*23 de enero.*Boda de Marta/i }).click();
  await expect(page.getByRole('region', { name: 'Planes del día' })).toContainText('Boda de Marta');

  // En la agenda del día sale con su hora; en Hoy, en la tarjeta de planes.
  await page.goto('/horario/2027-01-15');
  await expect(page.locator('ol.agenda')).toContainText('Cena con Pablo');
  await page.goto('/horario/2027-01-23');
  await expect(page.locator('.plan-banners')).toContainText('Boda de Marta');
  await page.goto('/');
  await expect(page.getByRole('region', { name: 'Planes' })).toContainText('Cena con Pablo');

  // Editar y cancelar.
  await page.goto('/calendario/2027-01?d=2027-01-15');
  await page.getByRole('link', { name: 'Editar Cena con Pablo' }).click();
  await page.getByLabel('Hora de inicio').fill('20:30');
  await page.getByRole('button', { name: 'Guardar cambios' }).click();
  await expect(page).toHaveURL(/\/calendario\/2027-01\?d=2027-01-15/);
  expect(sql(`select start_time from core.event where title = 'Cena con Pablo'`)).toBe('20:30:00');
  await page.getByRole('link', { name: 'Editar Cena con Pablo' }).click();
  await page.getByRole('button', { name: 'Cancelar este plan' }).click();
  await page.getByRole('button', { name: 'Sí, cancelar el plan' }).click();
  await expect(page.getByRole('button', { name: /viernes.*15 de enero/i })).not.toContainText('Cena');
  await expect.poll(() => sql(`select status from core.event where title = 'Cena con Pablo'`)).toBe('cancelled');
  await page.goto('/horario/2027-01-15');
  await expect(page.locator('ol.agenda')).not.toContainText('Cena con Pablo');
});
