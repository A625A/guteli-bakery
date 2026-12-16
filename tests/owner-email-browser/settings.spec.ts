import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { expect, test, type Page } from '@playwright/test';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { Pool } from 'pg';

import {
  adminAuthFixture,
  adminShellAuthFixture,
} from '../support/admin-auth-fixture';

async function enroll(
  page: Page,
  fixture: typeof adminAuthFixture | typeof adminShellAuthFixture,
) {
  await page.goto('/admin/login');
  await page.getByLabel('Correo electrónico').fill(fixture.email);
  await page.getByLabel('Contraseña').fill(fixture.setupPassword);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(
    page.getByRole('heading', { name: 'Cambia tu contraseña' }),
  ).toBeVisible();
  await page.getByLabel('Contraseña actual').fill(fixture.setupPassword);
  await page.getByLabel('Nueva contraseña').fill(fixture.password);
  await page.getByRole('button', { name: 'Actualizar contraseña' }).click();
  await expect(
    page.getByRole('heading', { name: 'Configura tu autenticador' }),
  ).toBeVisible();
  await page.getByLabel('Contraseña actual').fill(fixture.password);
  await page.getByRole('button', { name: 'Configurar autenticador' }).click();
  const uri = await page.locator('output').textContent();
  const secret = new TextDecoder().decode(
    base32.decode(new URL(uri!).searchParams.get('secret')!),
  );
  await page
    .getByLabel('Código de verificación')
    .fill(await createOTP(secret).totp());
  await page
    .getByLabel('Guardé los códigos de recuperación en un lugar seguro.')
    .check();
  const verified = page.waitForResponse(
    (response) =>
      new URL(response.url()).pathname === '/api/auth/two-factor/verify-totp',
  );
  await page.getByRole('button', { name: 'Verificar código' }).click();
  expect((await verified).status()).toBe(200);
  await expect(
    page.getByRole('heading', { name: 'Panel administrativo' }),
  ).toBeVisible();
  return secret;
}

async function readMailbox(
  file: string,
): Promise<{ to: string[]; text: string }[]> {
  const contents = await readFile(file, 'utf8').catch((error) => {
    if (error.code === 'ENOENT') return '';
    throw error;
  });
  return contents
    .trim()
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
}

test('blocks anonymous and administrative callers from store settings', async ({
  page,
  request,
  baseURL,
}) => {
  await page.goto('/admin/settings');
  await expect(page).toHaveURL(/\/admin\/login/);
  const mutation = {
    headers: { origin: baseURL! },
    data: {
      action: 'disable',
      revision: '00000000-0000-4000-8000-000000000001',
    },
  };
  expect(
    (await request.post('/api/admin/settings/email', mutation)).status(),
  ).toBe(401);
  await enroll(page, adminShellAuthFixture);
  expect(
    await page
      .getByRole('link', { name: 'Configuración', exact: true })
      .count(),
  ).toBe(0);
  await page.goto('/admin/settings');
  await expect(
    page.getByRole('heading', { name: 'Configuración de la tienda' }),
  ).toHaveCount(0);
  expect(
    (await page.request.post('/api/admin/settings/email', mutation)).status(),
  ).toBe(403);
});

test('owner sees the environment state and manages the address with a real step-up and simulated mail', async ({
  page,
}, testInfo) => {
  const preview = process.env.OWNER_EMAIL_PREVIEW === 'true';
  const mailbox = join(
    String(testInfo.config.metadata.guteliUploadsRoot),
    'fake-email.jsonl',
  );
  const secret = await enroll(page, adminAuthFixture);
  if (!preview)
    await page.getByRole('button', { name: 'Menú administrativo' }).click();
  await page.getByRole('link', { name: 'Configuración', exact: true }).click();
  await expect(
    page.getByRole('heading', { name: 'Configuración de la tienda' }),
  ).toBeVisible();
  const panel = page.getByRole('region', {
    name: 'Correo de respaldo para pedidos',
  });
  await expect(
    panel.getByText(/Solo se usa si el proveedor rechaza/),
  ).toBeVisible();
  const email = panel.getByRole('textbox', { name: 'Correo de respaldo' });
  const send = panel.getByRole('button', { name: 'Enviar código al correo' });
  const testEmail = panel.getByRole('button', {
    name: 'Enviar correo de prueba',
  });
  const activate = panel.getByRole('button', { name: 'Activar avisos' });
  await expect(email).toBeVisible();
  await expect(activate).toBeDisabled();
  await expect(testEmail).toBeDisabled();
  if (preview) {
    await expect(
      page.getByText(/Falta configurar la aplicación de Google/),
    ).toBeVisible();
    await expect(
      page.getByRole('button', { name: 'Conectar Gmail' }),
    ).toHaveCount(0);
    await expect(
      panel.getByText('No disponible en este entorno'),
    ).toBeVisible();
    await expect(send).toBeDisabled();
    const primary = page.getByRole('region', {
      name: 'Correo principal para pedidos',
    });
    await primary
      .getByLabel('Correo principal', { exact: true })
      .fill('shop@example.test');
    await primary.getByRole('button', { name: 'Guardar correo' }).click();
    await expect(primary.getByRole('status')).toHaveText('Dirección guardada.');
    await email.fill('backup@example.test');
    await panel.getByRole('button', { name: 'Guardar correo' }).click();
    await expect(panel.getByRole('status')).toHaveText('Dirección guardada.');
    await page.reload();
    await expect(primary.getByText('shop@example.test')).toBeVisible();
    await expect(panel.getByText('backup@example.test')).toBeVisible();
    expect(await readMailbox(mailbox)).toEqual([]);
    return;
  }

  expect(
    await page.evaluate(() => document.documentElement.scrollWidth),
  ).toBeLessThanOrEqual(page.viewportSize()!.width);
  await panel
    .getByText('Configurar correo de respaldo', { exact: true })
    .focus();
  await page.keyboard.press('Tab');
  await expect(email).toBeFocused();
  await expect(panel.getByText('Disponible', { exact: true })).toBeVisible();
  const db = new Pool({ connectionString: process.env.DATABASE_URL_TEST });
  try {
    await db.query(
      'update session set mfa_verified_at = now() - interval \'11 minutes\' where user_id = (select id from "user" where email = $1)',
      [adminAuthFixture.email],
    );
  } finally {
    await db.end();
  }
  await email.fill('owner-backup@example.test');
  await send.click();
  await expect(panel.getByRole('alert')).toHaveText(/Confirma tu identidad/);
  expect(await readMailbox(mailbox)).toEqual([]);
  await page.getByRole('link', { name: 'Ir a confirmar mi identidad' }).click();
  await page
    .getByLabel('Código del autenticador')
    .fill(await createOTP(secret).totp());
  await page.getByRole('button', { name: 'Confirmar identidad' }).click();
  await expect(page.getByText(/Identidad confirmada/)).toBeVisible();
  await send.click();
  await expect(panel.getByRole('status')).toHaveText(
    /Solicitamos el envío del código/,
  );
  const [verification] = await readMailbox(mailbox);
  expect(verification.to).toEqual(['owner-backup@example.test']);
  const code = /: ([\w-]{22})\n/.exec(verification.text)![1];
  const codeField = panel.getByRole('textbox', { name: 'Código del correo' });
  await expect(codeField).toHaveAccessibleDescription(/Vence en 15 minutos/);
  await codeField.fill(code);
  await panel.getByRole('button', { name: 'Verificar correo' }).click();
  await expect(panel.getByRole('status')).toHaveText(/Correo verificado/);
  await testEmail.click();
  await expect(panel.getByRole('status')).toHaveText(
    /El servicio aceptó el correo de prueba/,
  );
  await activate.click();
  await expect(panel.getByText('En pausa', { exact: true })).toBeVisible();
  expect((await readMailbox(mailbox)).map((message) => message.to)).toEqual([
    ['owner-backup@example.test'],
    ['owner-backup@example.test'],
  ]);

  await page.goto('/admin');
  await page.getByText('Mi cuenta', { exact: true }).click();
  await page.getByRole('button', { name: 'Cerrar esta sesión' }).click();
  await expect(page).toHaveURL(/\/admin\/login/);
  await page.getByLabel('Correo electrónico').fill(adminAuthFixture.email);
  await page.getByLabel('Contraseña').fill(adminAuthFixture.password);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(
    page.getByRole('heading', { name: 'Verifica tu autenticador' }),
  ).toBeVisible();
  await page
    .getByLabel('Código de verificación')
    .fill(await createOTP(secret).totp());
  await page
    .getByRole('button', { name: 'Verificar código', exact: true })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Panel administrativo' }),
  ).toBeVisible();
  await page.setViewportSize({ width: 1280, height: 900 });
  await page.goto('/admin/settings');
  await expect(
    panel.getByText('owner-backup@example.test', { exact: true }),
  ).toBeVisible();
  await expect(panel.getByText('Verificado', { exact: true })).toBeVisible();
  await panel.getByRole('button', { name: 'Desactivar avisos' }).click();
  await expect(panel.getByText('Desactivados', { exact: true })).toBeVisible();

  await panel.getByText('Modificar correo o pedir otro código').click();
  await email.fill('unavailable@example.test');
  await send.click();
  await expect(panel.getByRole('alert')).toHaveText(
    /El servicio no confirmó el envío/,
  );
  await expect(testEmail).toBeDisabled();
  await expect(activate).toBeDisabled();

  await email.fill('replacement@example.test');
  await send.click();
  await expect(panel.getByRole('status')).toHaveText(
    /Solicitamos el envío del código/,
  );
  const replacement = (await readMailbox(mailbox)).at(-1)!;
  expect(replacement.to).toEqual(['replacement@example.test']);
  await codeField.fill(/: ([\w-]{22})\n/.exec(replacement.text)![1]);
  await panel.getByRole('button', { name: 'Verificar correo' }).click();
  await expect(panel.getByRole('status')).toHaveText(/Correo verificado/);
  await expect(panel.getByText('Verificado', { exact: true })).toBeVisible();
  await testEmail.click();
  await expect(panel.getByRole('status')).toHaveText(
    /El servicio aceptó el correo de prueba/,
  );
  expect((await readMailbox(mailbox)).at(-1)?.to).toEqual([
    'replacement@example.test',
  ]);
  await expect(panel.getByText('Desactivados', { exact: true })).toBeVisible();
});
