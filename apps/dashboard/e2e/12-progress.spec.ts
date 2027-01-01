import { expect, test } from '@playwright/test';
import { card, ensureOwner, login, setOwnerPassword, sql } from './helpers';

// Entreno > Progreso con sesiones sinteticas (texto sin tildes: la base local es SQL_ASCII).
test.beforeAll(async () => {
  await ensureOwner();
  await setOwnerPassword();
  const form = sql(`select id from core.form where slug = 'sesion'`);
  const session = (date: string, kg: number, reps: number[], machine: string) => {
    const rows = reps.map((r) => ({ linea: 'press_prog', ejercicio: 'Press de progreso', maquina: machine, carga_kg: kg, reps: r, rir: 2, molestia: 0 }));
    sql(`insert into core.entry (form_id, occurred_at, local_date, data, note, source, quality, request_id, actor)
         values ('${form}', '${date}T06:30:00Z', '${date}', '${JSON.stringify({ gimnasio: 'elevate', series: rows })}', 'Torso prog', 'dashboard', 'manual', gen_random_uuid(), 'e2e')`);
  };
  session('2027-02-01', 60, [10, 9, 8], 'Maquina A');
  session('2027-02-08', 62.5, [10, 9, 9], 'Maquina A');
  session('2027-02-15', 62.5, [10, 10, 9], 'Maquina B');
});

test('progreso: resumen, ejercicio en el tiempo y comparar dos entrenos', async ({ page }) => {
  await page.clock.install({ time: new Date('2027-02-16T09:00:00+01:00') });
  await login(page);
  await page.locator('nav.tabs').getByRole('link', { name: 'Entreno' }).click();
  await page.getByRole('navigation', { name: 'Entreno' }).getByRole('link', { name: 'Progreso' }).click();
  await expect(page).toHaveURL(/\/entreno\/progreso$/);
  await expect(page.getByRole('navigation', { name: 'Entreno' }).getByRole('link', { name: 'Progreso' })).toHaveAttribute('aria-current', 'page');
  await expect(page.getByRole('navigation', { name: 'Entreno' }).getByRole('link', { name: 'Sesión' })).not.toHaveAttribute('aria-current', 'page');

  await expect(card(page, 'Resumen del periodo')).toContainText('Sesiones');

  const one = card(page, 'Un ejercicio en el tiempo');
  await one.getByLabel('Ejercicio').selectOption({ label: 'Press de progreso' });
  await expect(one.getByRole('img', { name: /Press de progreso: 1RM estimado/ })).toBeVisible();
  await expect(one).toContainText('Cambiaste de máquina');
  await one.getByRole('radio', { name: 'Carga máxima' }).click();
  await expect(one.getByRole('img', { name: /Carga máxima/ })).toBeVisible();

  // Las dos últimas sesiones del ejercicio usaron máquinas distintas: no son comparables.
  const cmp = card(page, 'Comparar dos entrenos');
  await cmp.getByLabel('Antes').selectOption({ label: '8 feb · Torso prog' });
  await cmp.getByLabel('Después').selectOption({ label: '15 feb · Torso prog' });
  await expect(cmp).toContainText('Press de progreso');
  await expect(cmp).toContainText('Máquina distinta');
});
