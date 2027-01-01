import { expect, test } from '@playwright/test';
import { ensureOwner, login, setOwnerPassword, sql } from './helpers';

test.describe.configure({ mode: 'serial' });

const PLAN_NAME = 'Menú e2e nutrición';

test.beforeAll(async () => {
  await ensureOwner();
  await setOwnerPassword();
  // Un menú que rige desde ayer, con kcal en las comidas principales y ninguna en el batido.
  const days = [1, 2, 3, 4, 5, 6, 7].map((weekday) => ({
    weekday, kind: 'pesas',
    meals: [{ slot: 'batido', recipe: 'e2e_batido' }, { slot: 'comida', recipe: weekday % 2 ? 'e2e_r1' : 'e2e_r2' }, { slot: 'cena', recipe: 'e2e_r2' }],
  }));
  const content = {
    products: [{ key: 'e2e_arroz', name: 'Arroz e2e', package: 1000, unit: 'g', storage: 'despensa' }],
    recipes: [
      { key: 'e2e_r1', name: 'R1 Lentejas e2e', kcal: 600, protein: 30, ingredients: [{ product: 'e2e_arroz', amount: 80 }] },
      { key: 'e2e_r2', name: 'R2 Curry e2e', kcal: 700, protein: 35, ingredients: [{ product: 'e2e_arroz', amount: 90 }] },
      { key: 'e2e_batido', name: 'Batido e2e', ingredients: [{ product: 'e2e_arroz', amount: 10 }] },
    ],
    days,
  };
  sql(`insert into core.plan (kind, version, name, valid_from, content, source, actor)
       select 'meals', coalesce(max(version), 0) + 1, '${PLAN_NAME}', current_date - 1, '${JSON.stringify(content)}'::jsonb, 'import', 'e2e' from core.plan where kind = 'meals'`);
  const entry = (form: string, offsetDays: number, data: Record<string, unknown>) => sql(`
    insert into core.entry (form_id, occurred_at, local_date, data, source, quality, request_id, actor)
    select f.id, now() - interval '${offsetDays} days' - interval '1 second', (now() at time zone core.timezone())::date - ${offsetDays}, '${JSON.stringify(data)}'::jsonb, 'dashboard', 'manual', gen_random_uuid(), 'owner'
      from core.form f where f.slug = '${form}'`);
  // Peso de las dos últimas semanas (bajando) y medidas de hace una semana y de hoy.
  for (let i = 13; i >= 0; i--) entry('peso', i, { peso: Math.round((72.4 + i * 0.05) * 10) / 10 });
  entry('dia', 0, { menu: 'si', kcal: 2100, proteina: 108 });
  entry('cinta', 7, { cintura_ombligo: 81.2 });
  entry('cinta', 0, { cintura_ombligo: 80.5 });
});

test.afterAll(() => {
  sql(`update core.plan set status = 'archived' where name = '${PLAN_NAME}'`);
});

test('nutrición: el menú de la semana con el día, las recetas y lo registrado', async ({ page }) => {
  await login(page);
  await page.goto('/a/nutricion');
  const nav = page.getByRole('navigation', { name: 'Nutrición' });
  await expect(nav.getByRole('link', { name: 'Menú' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('heading', { name: 'Nutrición', level: 1 })).toBeVisible();
  await expect(page.getByText(PLAN_NAME)).toBeVisible();

  // El día de hoy: comidas con kcal, ingredientes al abrir, lo que el plan no trae sin sumar y lo registrado.
  const day = page.getByRole('region').filter({ has: page.locator('#nut-day-h') });
  await expect(day).toContainText('Batido');
  await expect(day).toContainText('Curry e2e');
  await day.locator('summary', { hasText: 'Batido e2e' }).click();
  await expect(day).toContainText('Arroz e2e');
  await expect(day).toContainText(/Sin kcal o proteína en el plan \(no suman\): batido/);
  await expect(day).toContainText('2100 kcal');
  await expect(day).toContainText('menú: si');

  // Toda la semana: una fila por día, las recetas con su código y el aviso de que la suma es parcial.
  const table = page.getByRole('region', { name: 'Toda la semana' }).getByRole('table');
  await expect(table.getByRole('row')).toHaveCount(8);
  await expect(table).toContainText('R1');
  await expect(table.getByRole('columnheader', { name: 'kcal*' })).toBeVisible();

  // Otra semana y otro día.
  await page.getByRole('link', { name: 'Semana siguiente' }).click();
  await expect(page).toHaveURL(/\/a\/nutricion\/menu\/\d{4}-\d{2}-\d{2}$/);
  await expect(page.getByText('Esta semana')).toHaveCount(0);
  await expect(page.getByRole('region', { name: 'Toda la semana' })).toBeVisible();
});

test('nutrición: peso, semana a semana y medidas', async ({ page }) => {
  await login(page);
  await page.goto('/a/nutricion');
  await page.getByRole('navigation', { name: 'Nutrición' }).getByRole('link', { name: 'Peso y medidas' }).click();
  await expect(page).toHaveURL(/\/a\/nutricion\/peso$/);
  const peso = page.getByRole('region', { name: 'Peso', exact: true });
  await expect(peso.getByText('Último peso')).toBeVisible();
  await expect(peso).toContainText('72,4 kg');
  await expect(peso).toContainText('Media 7 días');
  await expect(peso).toContainText('Ritmo (4 semanas)');
  await expect(peso.getByRole('img', { name: /Peso:/ })).toBeVisible();

  const weeks = page.getByRole('region', { name: 'Semana a semana' });
  await expect(weeks.getByRole('row').nth(1)).toContainText('(en curso)');
  await expect(weeks).toContainText('2100'); // kcal anotadas hoy

  const med = page.getByRole('region', { name: 'Medidas con cinta' });
  const row = med.getByRole('row', { name: /Cintura \(ombligo\)/ });
  await expect(row).toContainText('80,5');
  await expect(row).toContainText('−0,7');
  await med.getByText(/Cintura \(ombligo\): evolución/).click();
  await expect(med.getByRole('img', { name: /Cintura/ })).toBeVisible();
  await expect(med.getByRole('link', { name: 'Registrar' })).toHaveAttribute('href', '/a/cuerpo/cinta/nuevo');

  // Los registros (historial y gráficas de cada cuestionario) siguen en su pestaña.
  await page.getByRole('navigation', { name: 'Nutrición' }).getByRole('link', { name: 'Registros' }).click();
  await expect(page).toHaveURL(/\/a\/nutricion\/registros$/);
  await expect(page.getByRole('heading', { name: 'Día de comida' })).toBeVisible();
});
