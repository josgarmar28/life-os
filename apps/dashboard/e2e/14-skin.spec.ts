import { expect, test } from '@playwright/test';
import { ensureOwner, login, setOwnerPassword, sql } from './helpers';

const FORM = `(select f.id from core.form f join core.area a on a.id = f.area_id where a.slug = 'piel' and f.slug = 'rutina')`;
const DEFAULT = `{"start":null,"phase1_days":0,"phase1":{"retinol":[1,4],"salicilico":[6]},"phase2":{"retinol":[1,3,5],"salicilico":[7]}}`;

test.beforeAll(async () => {
  await ensureOwner();
  await setOwnerPassword();
});

// Los registros son de solo inserción (no se borran): la base de pruebas es desechable.
test.afterAll(() => {
  sql(`update core.setting set value = '${DEFAULT}'::jsonb where key = 'skin_routine'`);
});

/** Activo que toca esta noche según la pauta por defecto (retinol lun-mié-vie, salicílico dom). */
const expectedActive = () => {
  const dow = Number(sql(`select extract(isodow from (now() at time zone core.timezone())::date)`));
  return [1, 3, 5].includes(dow) ? 'retinol' : dow === 7 ? 'salicilico' : 'ninguno';
};

test('piel: empezar, marcar mañana y noche, anotar reacción, aviso de parada y pauta', async ({ page }) => {
  sql(`delete from core.entry where form_id = ${FORM}`);
  sql(`update core.setting set value = '${DEFAULT}'::jsonb where key = 'skin_routine'`);
  await login(page);
  const card = page.locator('.skin');
  await expect(card.getByRole('heading', { name: 'Piel' })).toBeVisible();

  // Sin fecha de inicio: pide las fotos de base y se empieza con un toque.
  await expect(card.getByText(/Aún no has empezado/)).toBeVisible();
  await card.getByRole('button', { name: 'Empiezo hoy' }).click();
  await expect(card.getByText('Día 1')).toBeVisible();
  expect(sql(`select value ->> 'start' from core.setting where key = 'skin_routine'`)).toBe(sql(`select (now() at time zone core.timezone())::date`));

  // Mañana: pasos y un toque.
  await expect(card.getByText('Protector Eucerin en cara y cuello')).toBeVisible();
  await card.getByRole('button', { name: 'Mañana hecha' }).click();
  await expect(card.getByText('Hecha ✓')).toHaveCount(1);
  expect(sql(`select count(*) from core.entry where form_id = ${FORM} and data @> '{"manana": true}'`)).toBe('1');

  // Noche: el activo sale de la pauta y se guarda con el registro.
  const active = expectedActive();
  if (active === 'retinol') await expect(card.getByText('Retinol 0,3 %').first()).toBeVisible();
  await card.getByRole('button', { name: 'Noche hecha' }).click();
  await expect(card.getByText('Hecha ✓')).toHaveCount(2);
  expect(sql(`select data ->> 'activo' from core.entry where form_id = ${FORM} and data @> '{"noche": true}'`)).toBe(active);

  // Reacción: un día no avisa; con la de ayer, dos seguidos activan el criterio de parada.
  await card.getByText(/¿Alguna reacción hoy\?/).click();
  await card.getByRole('button', { name: 'Escozor' }).click();
  await card.getByRole('button', { name: 'Anotar reacción' }).click();
  await expect(card.getByText(/Anotado: escozor/)).toBeVisible();
  await expect(card.getByRole('alert')).toHaveCount(0);
  sql(`insert into core.entry (form_id, occurred_at, local_date, data, source, quality, actor, request_id)
       select ${FORM}, now() - interval '1 day', (now() at time zone core.timezone())::date - 1, '{"reaccion":["rojez"]}'::jsonb, 'dashboard', 'manual', 'owner', gen_random_uuid()`);
  await page.reload();
  await expect(page.locator('.skin').getByRole('alert')).toContainText('2 días seguidos con reacción');

  // Pauta: retinol y salicílico la misma noche no se guardan; el dueño puede cambiarla.
  const plan = page.locator('.skin');
  await plan.getByText('Pauta de activos y ajustes').click();
  await plan.getByRole('group', { name: 'Salicílico, pauta completa' }).getByRole('button', { name: 'lunes' }).click();
  await plan.getByRole('button', { name: 'Guardar pauta' }).click();
  await expect(plan.getByText(/no van la misma noche/)).toBeVisible();
  expect(sql(`select value -> 'phase2' -> 'salicilico' from core.setting where key = 'skin_routine'`)).toBe('[7]');
  await plan.getByRole('group', { name: 'Salicílico, pauta completa' }).getByRole('button', { name: 'lunes' }).click(); // la quita otra vez
  await plan.getByRole('group', { name: 'Retinol, pauta completa' }).getByRole('button', { name: 'viernes' }).click(); // quita el viernes
  await plan.getByRole('button', { name: 'Guardar pauta' }).click();
  await expect(plan.getByText('Pauta guardada.')).toBeVisible();
  expect(sql(`select value -> 'phase2' -> 'retinol' from core.setting where key = 'skin_routine'`)).toBe('[1, 3]');
});

test('piel: el seguimiento mensual está en el área Piel y pide la impresión', async ({ page }) => {
  await login(page);
  await page.goto('/a/piel');
  await expect(page.getByRole('heading', { name: 'Piel' }).first()).toBeVisible();
  await expect(page.getByText('Seguimiento mensual').first()).toBeVisible();
});
