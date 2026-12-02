import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { chromium, expect, test, type Page } from '@playwright/test';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';

import { adminAuthFixture } from '../support/admin-auth-fixture';

test.describe.configure({ mode: 'serial' });

test('the native login without JavaScript sends an empty POST to a fixed URL', async ({
  browser,
  baseURL,
}) => {
  const context = await browser.newContext({
    baseURL,
    javaScriptEnabled: false,
  });
  try {
    const page = await context.newPage();
    await page.route('**/admin/login*', async (route) => {
      if (
        route.request().isNavigationRequest() &&
        route.request().method() === 'POST'
      ) {
        await route.fulfill({ status: 204 });
      } else {
        await route.continue();
      }
    });
    await page.goto('/admin/login?source=native-regression');
    await page.getByLabel('Correo electrónico').fill('synthetic@example.test');
    await page.getByLabel('Contraseña').fill('synthetic-form-value');
    const submission = page.waitForRequest((request) =>
      request.isNavigationRequest(),
    );
    await page.getByRole('button', { name: 'Ingresar' }).click();
    const request = await submission;
    expect(request.method()).toBe('POST');
    expect(new URL(request.url()).pathname).toBe('/admin/login');
    expect(new URL(request.url()).search).toBe('');
    expect(request.postData() ?? '').toBe('');
  } finally {
    await context.close();
  }
});

test('the protected Spanish admin login does not reveal whether an account exists', async ({
  page,
}) => {
  await page.goto('/admin/login');

  await page.getByLabel('Correo electrónico').fill('missing@example.test');
  await page.getByLabel('Contraseña').fill('incorrect-password');
  await page.getByRole('button', { name: 'Ingresar' }).click();

  await expect(
    page.getByText('Correo o contraseña incorrectos.', { exact: true }),
  ).toBeVisible();
});

test('the real admin lifecycle requires password change, TOTP, and explicit logout', async ({
  page,
  baseURL,
}) => {
  test.setTimeout(180_000);
  await page.goto('/admin/login');

  await expect(page.getByLabel('Mantener sesión iniciada')).not.toBeChecked();
  await page.getByLabel('Correo electrónico').fill(adminAuthFixture.email);
  await page.getByLabel('Contraseña').fill(adminAuthFixture.setupPassword);
  const setupSignIn = page.waitForResponse((response) =>
    response.url().endsWith('/api/auth/sign-in/email'),
  );
  await page.getByRole('button', { name: 'Ingresar' }).click();
  expect((await setupSignIn).status()).toBe(200);
  await expect
    .poll(async () =>
      (await page.context().cookies()).some((cookie) =>
        cookie.name.endsWith('.session_token'),
      ),
    )
    .toBe(true);

  await expect(
    page.getByRole('heading', { name: 'Cambia tu contraseña' }),
  ).toBeVisible();
  await page
    .getByLabel('Contraseña actual')
    .fill(adminAuthFixture.setupPassword);
  await page.getByLabel('Nueva contraseña').fill(adminAuthFixture.password);
  await page.getByRole('button', { name: 'Actualizar contraseña' }).click();

  await expect(
    page.getByRole('heading', { name: 'Configura tu autenticador' }),
  ).toBeVisible();
  await page.getByLabel('Contraseña actual').fill(adminAuthFixture.password);
  await page.getByRole('button', { name: 'Configurar autenticador' }).click();
  const totpUri = await page.locator('output').textContent();
  expect(totpUri).toBeTruthy();
  expect(page.url()).not.toContain('secret=');
  const encodedSecret = new URL(totpUri!).searchParams.get('secret');
  expect(encodedSecret).toBeTruthy();
  const secret = new TextDecoder().decode(base32.decode(encodedSecret!));
  const validCode = await createOTP(secret).totp();
  const invalidCode = `${validCode.slice(0, -1)}${(Number(validCode.at(-1)) + 1) % 10}`;

  await page.getByLabel('Código de verificación').fill(invalidCode);
  await page
    .getByLabel('Guardé los códigos de recuperación en un lugar seguro.')
    .check();
  await page.getByRole('button', { name: 'Verificar código' }).click();
  await expect(
    page.getByText('El código de verificación no es válido.', { exact: true }),
  ).toBeVisible();

  await page.getByLabel('Código de verificación').fill(validCode);
  await page.getByRole('button', { name: 'Verificar código' }).click();
  await expect(
    page.getByRole('heading', { name: 'Panel administrativo' }),
  ).toBeVisible();
  await page.getByText('Mi cuenta', { exact: true }).click();
  await expect(
    page.getByRole('button', { name: 'Cerrar esta sesión' }),
  ).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Cerrar todas las sesiones' }),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Cerrar esta sesión' }).click();
  await expect(
    page.getByRole('heading', { name: 'Acceso administrativo' }),
  ).toBeVisible();

  await page.getByLabel('Correo electrónico').fill(adminAuthFixture.email);
  await page.getByLabel('Contraseña').fill(adminAuthFixture.password);
  await page.getByRole('button', { name: 'Ingresar' }).click();
  await expect(
    page.getByRole('heading', { name: 'Verifica tu autenticador' }),
  ).toBeVisible();
  await expect
    .poll(() => createOTP(secret).totp(), { timeout: 31_000 })
    .not.toBe(validCode);
  const ordinaryCode = await createOTP(secret).totp();
  await page.getByLabel('Código de verificación').fill(ordinaryCode);
  await page.getByRole('button', { name: 'Verificar código' }).click();
  await expect(
    page.getByRole('heading', { name: 'Panel administrativo' }),
  ).toBeVisible();
  const normalSessionCookie = (await page.context().cookies()).find((cookie) =>
    cookie.name.endsWith('.session_token'),
  );
  expect(normalSessionCookie?.expires).toBe(-1);

  await test.step('restart Chromium, sign in on a remembered device and recover a lost device', async () => {
    // Only the browser's own profile persists between these two real Chromium processes.
    const profile = await mkdtemp(join(tmpdir(), 'guteli-browser-profile-'));
    const launch = () => chromium.launchPersistentContext(profile, { baseURL });
    async function login(personal: Page) {
      await personal.goto('/admin/login');
      await personal
        .getByLabel('Correo electrónico')
        .fill(adminAuthFixture.email);
      await personal.getByLabel('Contraseña').fill(adminAuthFixture.password);
      await personal.getByLabel('Mantener sesión iniciada').check();
      await personal.getByRole('button', { name: 'Ingresar' }).click();
    }
    let context = await launch();
    try {
      let personal = await context.newPage();
      await login(personal);
      const trust = personal.getByLabel(
        'Recordar este dispositivo durante 30 días',
      );
      await expect(trust).not.toBeChecked();
      await trust.check();
      await expect
        .poll(() => createOTP(secret).totp(), { timeout: 32_000 })
        .not.toBe(ordinaryCode);
      const rememberedCode = await createOTP(secret).totp();
      await personal.getByLabel('Código de verificación').fill(rememberedCode);
      await personal.getByRole('button', { name: 'Verificar código' }).click();
      await expect(
        personal.getByRole('heading', { name: 'Panel administrativo' }),
      ).toBeVisible();
      const cookie = (await context.cookies()).find((item) =>
        item.name.endsWith('.session_token'),
      );
      expect(cookie?.httpOnly).toBe(true);
      expect(cookie?.expires).toBeGreaterThan(Date.now() / 1000 + 29 * 86400);

      await context.close();
      context = await launch();
      personal = await context.newPage();
      await personal.goto('/admin');
      await personal.getByText('Mi cuenta', { exact: true }).click();
      await personal
        .getByRole('link', { name: 'Seguridad de mi cuenta' })
        .click();
      await expect(personal.getByText(/Esta sesión/)).toHaveCount(1);
      await expect(personal.getByText(/Este dispositivo/)).toHaveCount(1);
      await personal.goto('/admin');
      await personal.getByText('Mi cuenta', { exact: true }).click();
      await personal
        .getByRole('button', { name: 'Cerrar esta sesión' })
        .click();
      await expect(
        personal.getByRole('heading', { name: 'Acceso administrativo' }),
      ).toBeVisible();
      await login(personal);
      await expect(
        personal.getByRole('heading', { name: 'Panel administrativo' }),
      ).toBeVisible();
      await personal.goto('/admin/security');
      const recover = personal.getByRole('button', {
        name: 'Cerrar otras sesiones y olvidar todos los dispositivos',
      });
      await recover.click();
      await expect(personal.getByRole('status')).toContainText(
        'Confirma tu identidad',
      );
      await expect
        .poll(() => createOTP(secret).totp(), { timeout: 32_000 })
        .not.toBe(rememberedCode);
      await personal
        .getByLabel('Código del autenticador')
        .fill(await createOTP(secret).totp());
      await personal
        .getByRole('button', { name: 'Confirmar identidad' })
        .click();
      await expect(personal.getByText(/Identidad confirmada/)).toBeVisible();
      await recover.click();
      await expect(
        personal.getByText('No tienes dispositivos recordados.'),
      ).toBeVisible();
      await expect(
        personal
          .getByRole('region', { name: 'Sesiones activas' })
          .getByRole('listitem'),
      ).toHaveCount(1);
      await page.goto('/admin/security');
      await expect(
        page.getByRole('heading', { name: 'Acceso administrativo' }),
      ).toBeVisible();
      await personal.goto('/admin');
      await personal.getByText('Mi cuenta', { exact: true }).click();
      await personal
        .getByRole('button', { name: 'Cerrar todas las sesiones' })
        .click();
      await expect(
        personal.getByRole('heading', { name: 'Acceso administrativo' }),
      ).toBeVisible();
      await login(personal);
      await expect(
        personal.getByRole('heading', { name: 'Verifica tu autenticador' }),
      ).toBeVisible();
    } finally {
      await context.close();
      await rm(profile, { recursive: true, force: true });
    }
  });
  await expect(
    page.getByRole('heading', { name: 'Acceso administrativo' }),
  ).toBeVisible();
});

test('unauthenticated users cannot open MFA enrollment', async ({ page }) => {
  await page.goto('/admin/enroll-mfa');

  await expect(
    page.getByRole('heading', { name: 'Acceso administrativo' }),
  ).toBeVisible();
  await expect(page.getByLabel('Contraseña actual')).toHaveCount(0);
});

test('the MFA challenge is distinct from TOTP enrollment', async ({ page }) => {
  await page.goto('/admin/verify-mfa');

  await expect(
    page.getByRole('heading', { name: 'Verifica tu autenticador' }),
  ).toBeVisible();
  await expect(page.getByLabel('Código de verificación')).toBeVisible();
  await expect(page.getByLabel('Código de recuperación')).toBeVisible();
  await expect(page.getByLabel('Contraseña actual')).toHaveCount(0);
});
