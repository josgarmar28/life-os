import { expect, test } from '@playwright/test';
import { card, ensureOwner, login, setOwnerPassword, sql } from './helpers';

// Revisión semanal: una pantalla con la semana de todas las áreas y lo que choca en la siguiente.
test.beforeAll(async () => {
  await ensureOwner();
  await setOwnerPassword();
});

test('revisión semanal: cifras de la semana, enlaces y semana que viene', async ({ page }) => {
  await login(page);
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Zurich' });

  // Un peso de hoy, por el formulario de siempre.
  await page.goto('/a/cuerpo/peso/nuevo');
  await page.getByLabel('Peso').fill('71,8');
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('heading', { name: 'Cuerpo' })).toBeVisible();

  // Desde Cuerpo → Revisión; la semana que contiene hoy.
  await page.locator('nav.tabs').getByRole('link', { name: 'Cuerpo' }).click();
  await page.getByRole('navigation', { name: 'Cuerpo' }).getByRole('link', { name: 'Revisión' }).click();
  await expect(page.getByRole('heading', { name: 'Revisión semanal' })).toBeVisible();
  await page.goto(`/revision/${today}`);
  const cuerpo = page.getByRole('region', { name: 'Cuerpo' });
  await expect(cuerpo).toContainText('Peso');
  await expect(cuerpo).toContainText('71,8 kg');
  await expect(page.getByRole('region', { name: 'Semana que viene' })).toBeVisible();

  // Tu revisión: lleva al formulario de Planificación.
  await expect(card(page, 'Tu revisión')).toContainText('Aún no has guardado');
  await card(page, 'Tu revisión').getByRole('link', { name: 'Hacer mi revisión' }).click();
  await expect(page).toHaveURL(/\/a\/planificacion\/revision\/nuevo$/);

  // Navegación entre semanas y enlace desde Semana.
  await page.goto(`/revision/${today}`);
  await page.getByRole('link', { name: 'Semana anterior' }).click();
  await expect(page).toHaveURL(/\/revision\/\d{4}-\d{2}-\d{2}$/);
  await page.goto('/semana');
  await page.getByRole('link', { name: 'Abrir la revisión semanal' }).click();
  await expect(page.getByRole('heading', { name: 'Revisión semanal' })).toBeVisible();
});

test('revisión semanal: filtro de nutrición antes de tocar las kcal', async ({ page }) => {
  // El campo nuevo lo crea él al aprobar la propuesta; aquí se añade directamente.
  sql(`insert into core.field (form_id, key, label, type, min, max, sort_order)
       select f.id, 'comidas_plan', 'Almuerzo y cena según el plan', 'integer', 0, 2, 15
       from core.form f join core.area a on a.id = f.area_id where a.slug = 'nutricion' and f.slug = 'dia'
       on conflict (form_id, key) do nothing`);
  await login(page);
  const today = new Date().toLocaleDateString('sv-SE', { timeZone: 'Europe/Zurich' });
  await page.goto('/a/nutricion/dia/nuevo');
  await page.getByRole('radiogroup', { name: '¿Seguiste el menú?' }).getByRole('radio').first().click();
  await page.getByRole('radiogroup', { name: 'Almuerzo y cena según el plan' }).getByRole('radio', { name: '2' }).click();
  await page.getByRole('button', { name: 'Guardar' }).click();
  await expect(page.getByRole('heading', { name: 'Nutrición' })).toBeVisible();

  await page.goto(`/revision/${today}`);
  const kcal = page.getByRole('region', { name: 'Ajuste de kcal' });
  await expect(kcal).toContainText('2 de 2 almuerzos y cenas (100 %)');
  await expect(kcal).toContainText('Semanas limpias seguidas: 0');
});
