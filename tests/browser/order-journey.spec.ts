import { expect, test, type Page } from '@playwright/test';
import { setDeliveryQuote } from '../support/delivery-quote-fixture';

const pretzelOriginalId = '00000000-0000-4000-8000-000000000001';
const savedOriginalPretzels = `[{"productId":"${pretzelOriginalId}","quantity":2}]`;

async function openOrderWithSavedCart(page: Page) {
  await page.addInitScript((cart) => {
    window.localStorage.setItem('guteli-cart-v2', cart);
  }, savedOriginalPretzels);
  await page.goto('/cart/');
}

async function completeRequiredOrderFields(page: Page) {
  await page.getByLabel('Nombre completo').fill('Ana López');
  await page.getByLabel('Teléfono').fill('5555 5555');
  await page
    .getByRole('radio', { name: 'Transferencia bancaria', exact: true })
    .check();

  await page.getByLabel('Ubicación o dirección').fill('Zona 10, Guatemala');

  const date = page.getByLabel('Fecha solicitada');
  await date.fill((await date.getAttribute('min')) ?? '');
}

test('creates a durable delivery order and renders only its public receipt', async ({
  page,
}) => {
  await openOrderWithSavedCart(page);
  await expect(
    page.getByTestId(`cart-line-${pretzelOriginalId}`).getByText('Q120'),
  ).toBeVisible();
  await expect(page.getByText('Subtotal estimado: Q120')).toBeVisible();
  await expect(
    page.getByText('El pago se coordina con la tienda.', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText(
      /Tu nombre, teléfono, ubicación de entrega y notas se usan para procesar, contactarte y coordinar el pedido/,
    ),
  ).toBeVisible();

  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  const errorSummary = page.getByRole('main').getByRole('alert');
  await expect(errorSummary).toContainText('Revisa los campos');
  await expect(errorSummary).toBeFocused();

  await completeRequiredOrderFields(page);
  await page.getByLabel('Teléfono').fill('+502 4300-1101');
  await page.getByLabel('Notas opcionales').fill('Tocar el timbre');
  await page.getByRole('button', { name: 'Enviar pedido' }).click();

  await expect(page).toHaveURL(/\/order\/confirmation\/[A-Za-z0-9_-]{43}\/$/, {
    timeout: 15_000,
  });
  const receiptToken = new URL(page.url()).pathname.split('/').at(-2) ?? '';
  await expect(
    page.getByRole('heading', { name: '¡Pedido recibido!' }),
  ).toBeVisible();
  await expect(page.getByText(/^GUT-\d{2}-[A-Z0-9]+$/)).toBeVisible();
  await expect(
    page.getByText('Pedido recibido', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('Pendiente de pago', { exact: true }),
  ).toBeVisible();
  await expect(page.getByText('Envío', { exact: true })).toBeVisible();
  await expect(page.getByText('Originales', { exact: true })).toBeVisible();
  await expect(page.getByText('Pretzels', { exact: true })).toBeVisible();
  await expect(page.getByText('Subtotal: Q120', { exact: true })).toBeVisible();
  await expect(
    page.getByText('Costo de envío por confirmar', { exact: true }),
  ).toBeVisible();
  await expect(
    page.getByText('Total por confirmar', { exact: true }),
  ).toBeVisible();

  const bodyText = await page.locator('body').innerText();
  for (const privateValue of [
    'Ana López',
    '+502 4300-1101',
    'Zona 10, Guatemala',
    'Tocar el timbre',
    receiptToken,
  ]) {
    expect(bodyText).not.toContain(privateValue);
  }
  await expect
    .poll(() =>
      page.evaluate(() => window.localStorage.getItem('guteli-cart-v2')),
    )
    .toBe('[]');
  await expect(
    page.getByRole('link', { name: 'Carrito, 0 productos' }),
  ).toBeVisible();
});

test('allows a second purchase after a confirmed order without a restart prompt', async ({
  page,
}) => {
  await openOrderWithSavedCart(page);
  await completeRequiredOrderFields(page);
  await page.getByLabel('Teléfono').fill('43001281');
  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(
    page.getByRole('heading', { name: '¡Pedido recibido!' }),
  ).toBeVisible({ timeout: 15_000 });
  const firstReceipt = page.url();
  // The cart fixture repopulates the same items on a new visit.
  await page.goto('/cart/');
  await expect(page.getByLabel('Nombre completo')).toBeVisible();
  await expect(page.getByText('Quiero crear otro pedido')).toHaveCount(0);
  await expect(page.getByText(/aviso de respaldo/)).toHaveCount(0);
  await page.getByText('Ver zonas de entrega').click();
  await expect(page.locator('.delivery-zones')).toContainText('Fraijanes');
  if (process.env.DELIVERY_MAPS_ENABLED === 'false') {
    await expect(page.getByLabel(/Quiero usar el mapa/)).toHaveCount(0);
  }
  await completeRequiredOrderFields(page);
  await page.getByLabel('Teléfono').fill('43001281');
  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(
    page.getByRole('heading', { name: '¡Pedido recibido!' }),
  ).toBeVisible({ timeout: 15_000 });
  expect(page.url()).not.toBe(firstReceipt);
});

test('offers a menu recovery path when the cart is empty', async ({ page }) => {
  await page.goto('/cart/');

  await expect(
    page.getByRole('heading', { name: 'Tu carrito está vacío' }),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Explorar el menú' }),
  ).toHaveAttribute('href', '/menu/');

  await page.goto('/order/');
  await expect(page).toHaveURL(/\/cart\/$/);
  await expect(
    page.getByRole('heading', { name: 'Tu carrito está vacío' }),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Explorar el menú' }),
  ).toHaveAttribute('href', '/menu/');
  await expect(page.getByLabel('Nombre completo')).toHaveCount(0);
});

test('persists cart changes across reload and removes a line on request', async ({
  page,
}) => {
  await page.goto('/menu/');
  await page.getByLabel('Cantidad de Originales, Pretzels').fill('3');
  await page
    .getByRole('button', { name: 'Agregar Originales de Pretzels' })
    .click();
  await page.goto('/cart/');

  await expect(
    page.getByLabel('Cantidad de Originales, Pretzels en el carrito'),
  ).toHaveValue('3');
  await page.reload();
  await expect(
    page.getByLabel('Cantidad de Originales, Pretzels en el carrito'),
  ).toHaveValue('3');
  await expect(page.getByText('Subtotal estimado: Q180')).toBeVisible();

  await page
    .getByRole('button', { name: 'Quitar Originales de Pretzels' })
    .click();
  await expect(
    page.getByRole('heading', { name: 'Tu carrito está vacío' }),
  ).toBeVisible();
  await expect(
    page.getByRole('link', { name: 'Carrito, 0 productos' }),
  ).toBeVisible();
});

test('recovers malformed saved cart data as an empty cart', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem('guteli-cart-v2', '{malformed');
  });

  await page.goto('/cart/');

  await expect(
    page.getByRole('heading', { name: 'Tu carrito está vacío' }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => window.localStorage.getItem('guteli-cart-v2')),
    )
    .toBe('[]');
});

test('expires legacy slug carts without guessing product identity', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'guteli-cart-v1',
      '[{"productId":"pretzel-original","quantity":2}]',
    );
  });

  await page.goto('/cart/');

  await expect(
    page.getByRole('heading', { name: 'Tu carrito está vacío' }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => ({
        legacy: window.localStorage.getItem('guteli-cart-v1'),
        current: window.localStorage.getItem('guteli-cart-v2'),
      })),
    )
    .toEqual({ legacy: null, current: '[]' });
});

test('retains an unavailable selection until the customer explicitly removes it', async ({
  page,
}) => {
  await page.addInitScript(() => {
    window.localStorage.setItem(
      'guteli-cart-v2',
      '[{"productId":"00000000-0000-4000-8000-000000000099","quantity":2}]',
    );
  });

  await page.goto('/cart/');

  await expect(
    page.getByRole('button', { name: 'Quitar producto no disponible' }),
  ).toBeVisible();
  await expect(page.getByLabel('Nombre completo')).toBeVisible();
  await expect(
    page.getByRole('button', { name: 'Enviar pedido' }),
  ).toBeDisabled();
  await page
    .getByRole('button', { name: 'Quitar producto no disponible' })
    .click();
  await expect(
    page.getByRole('link', { name: 'Carrito, 0 productos' }),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => window.localStorage.getItem('guteli-cart-v2')),
    )
    .toBe('[]');
  await expect(page.getByText('Resumen de la solicitud')).toHaveCount(0);
});

test('shows delivery-only guidance and sends the address in the API payload', async ({
  page,
}) => {
  let submittedBody: Record<string, unknown> | undefined;
  await page.route('**/api/orders', async (route) => {
    submittedBody = route.request().postDataJSON() as Record<string, unknown>;
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'private server detail',
          requestId: 'private-request-id',
        },
      }),
    });
  });
  await openOrderWithSavedCart(page);

  await expect(page.getByText(/Solo entregas/)).toBeVisible();
  await completeRequiredOrderFields(page);
  await page.getByRole('button', { name: 'Enviar pedido' }).click();

  await expect(page.locator('.order-submit-error')).toContainText(
    'No pudimos enviar tu pedido.',
  );
  expect(submittedBody).toMatchObject({
    fulfillment: 'delivery',
    deliveryLocation: 'Zona 10, Guatemala',
    paymentMethod: 'BANK_TRANSFER',
  });
});

test('does not offer pickup or cash on pickup to customers', async ({
  page,
}) => {
  await openOrderWithSavedCart(page);
  await expect(page.getByRole('radio', { name: 'Recogida' })).toHaveCount(0);
  await expect(
    page.getByLabel('Efectivo al recoger', { exact: true }),
  ).toHaveCount(0);
  await expect(page.getByLabel('Ubicación o dirección')).toBeVisible();
});

test('blocks rapid double submission synchronously and disables the action', async ({
  page,
}) => {
  let requestCount = 0;
  let releaseResponse: (() => void) | undefined;
  const responseGate = new Promise<void>((resolve) => {
    releaseResponse = resolve;
  });
  await page.route('**/api/orders', async (route) => {
    requestCount += 1;
    await responseGate;
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'private detail',
          requestId: 'private-request-id',
        },
      }),
    });
  });
  await openOrderWithSavedCart(page);
  await completeRequiredOrderFields(page);

  await page.locator('.order-form').evaluate((form) => {
    (form as HTMLFormElement).requestSubmit();
    (form as HTMLFormElement).requestSubmit();
  });

  await expect.poll(() => requestCount).toBe(1);
  await expect(
    page.getByRole('button', { name: 'Enviando pedido…' }),
  ).toBeDisabled();
  releaseResponse?.();
  await expect(page.locator('.order-submit-error')).toContainText(
    'No pudimos enviar tu pedido.',
  );
});

test('retains form and cart after a 500 and reuses the same key unchanged', async ({
  page,
}) => {
  const idempotencyKeys: string[] = [];
  await page.route('**/api/orders', async (route) => {
    idempotencyKeys.push(route.request().headers()['idempotency-key']);
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'raw private failure',
          requestId: 'private-request-id',
        },
      }),
    });
  });
  await openOrderWithSavedCart(page);
  await completeRequiredOrderFields(page);

  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  const failure = page.locator('.order-submit-error');
  await expect(failure).toContainText('No pudimos enviar tu pedido.');
  await expect(failure).not.toContainText('raw private failure');
  await expect(page.getByLabel('Nombre completo')).toHaveValue('Ana López');
  await expect(
    page.getByTestId(`cart-line-${pretzelOriginalId}`),
  ).toBeVisible();
  await expect
    .poll(() =>
      page.evaluate(() => window.localStorage.getItem('guteli-cart-v2')),
    )
    .toBe(savedOriginalPretzels);

  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect.poll(() => idempotencyKeys.length).toBe(2);
  expect(idempotencyKeys[0]).toMatch(
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i,
  );
  expect(idempotencyKeys[1]).toBe(idempotencyKeys[0]);
});

test('keeps the recovery key after a conflict instead of silently creating another order', async ({
  page,
}) => {
  const idempotencyKeys: string[] = [];
  await page.route('**/api/orders', async (route) => {
    idempotencyKeys.push(route.request().headers()['idempotency-key']);
    await route.fulfill({
      status: 409,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'IDEMPOTENCY_CONFLICT',
          message: 'private conflict detail',
          requestId: 'private-request-id',
        },
      }),
    });
  });
  await openOrderWithSavedCart(page);
  await completeRequiredOrderFields(page);

  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(page.locator('.order-submit-error')).toContainText(
    'Los datos del pedido cambiaron.',
  );
  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();

  await expect.poll(() => idempotencyKeys.length).toBe(2);
  expect(idempotencyKeys[1]).toBe(idempotencyKeys[0]);
});

test('keeps the recovery key after edits while a failed submission may still exist', async ({
  page,
}) => {
  const submissions: Array<{ key: string; body: Record<string, unknown> }> = [];
  await page.route('**/api/orders', async (route) => {
    submissions.push({
      key: route.request().headers()['idempotency-key'],
      body: route.request().postDataJSON() as Record<string, unknown>,
    });
    await route.fulfill({
      status: 500,
      contentType: 'application/json',
      body: JSON.stringify({
        error: {
          code: 'INTERNAL_ERROR',
          message: 'private detail',
          requestId: 'private-request-id',
        },
      }),
    });
  });
  await openOrderWithSavedCart(page);
  await completeRequiredOrderFields(page);

  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect.poll(() => submissions.length).toBe(1);
  await expect(page.locator('.order-submit-error')).toBeVisible();
  await page.getByLabel('Nombre completo').fill('Ana Pérez');
  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect.poll(() => submissions.length).toBe(2);
  await expect(page.locator('.order-submit-error')).toBeVisible();
  expect(submissions[1].key).toBe(submissions[0].key);

  await page
    .getByLabel('Cantidad de Originales, Pretzels en el carrito')
    .fill('3');
  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect.poll(() => submissions.length).toBe(3);
  expect(submissions[2].key).toBe(submissions[1].key);
  expect(submissions[2].body).toMatchObject({
    customerName: 'Ana Pérez',
    items: [{ productId: pretzelOriginalId, quantity: 3 }],
  });
});

test('requires delivery location and preserves active form progress on error', async ({
  page,
}) => {
  await openOrderWithSavedCart(page);
  await page.getByLabel('Nombre completo').fill('Ana López');
  await page.getByLabel('Teléfono').fill('5555 5555');
  await page
    .getByRole('radio', { name: 'Transferencia bancaria', exact: true })
    .check();
  await page.getByLabel('Notas opcionales').fill('Sin servilletas');
  const date = page.getByLabel('Fecha solicitada');
  await date.fill((await date.getAttribute('min')) ?? '');

  await page.getByRole('button', { name: 'Enviar pedido' }).click();

  const errorSummary = page.getByRole('main').getByRole('alert');
  await expect(errorSummary).toContainText('Ingresa la ubicación de entrega.');
  await expect(errorSummary).toBeFocused();
  await expect(page.getByLabel('Nombre completo')).toHaveValue('Ana López');
  await expect(page.getByLabel('Teléfono')).toHaveValue('5555 5555');
  await expect(page.getByLabel('Notas opcionales')).toHaveValue(
    'Sin servilletas',
  );
  await expect(date).not.toHaveValue('');
});

test('gives the focused error summary and recovery links visible target geometry', async ({
  page,
}) => {
  await openOrderWithSavedCart(page);
  await page.getByRole('button', { name: 'Enviar pedido' }).click();

  const errorSummary = page.getByRole('main').getByRole('alert');
  await expect(errorSummary).toBeFocused();
  const focusStyle = await errorSummary.evaluate((element) => {
    const style = window.getComputedStyle(element);

    return {
      outlineStyle: style.outlineStyle,
      outlineWidth: Number.parseFloat(style.outlineWidth),
    };
  });
  expect(focusStyle.outlineStyle).not.toBe('none');
  expect(focusStyle.outlineWidth).toBeGreaterThan(0);

  const recoveryLinks = await errorSummary.getByRole('link').all();
  expect(recoveryLinks).toHaveLength(4);

  for (const link of recoveryLinks) {
    const box = await link.boundingBox();

    expect(box).not.toBeNull();
    expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(
      44,
    );
  }
});

test('marks every custom-validated required order field in the markup', async ({
  page,
}) => {
  await openOrderWithSavedCart(page);

  await expect(page.getByLabel('Nombre completo')).toHaveAttribute(
    'required',
    '',
  );
  await expect(page.getByLabel('Teléfono')).toHaveAttribute('required', '');
  await expect(page.getByLabel('Fecha solicitada')).toHaveAttribute(
    'required',
    '',
  );
  await expect(
    page.getByRole('radio', { name: 'Transferencia bancaria', exact: true }),
  ).toHaveAttribute('required', '');
  await expect(
    page.getByRole('radio', { name: 'Efectivo contra entrega', exact: true }),
  ).toHaveAttribute('required', '');
  await expect(page.getByLabel('Ubicación o dirección')).toHaveAttribute(
    'required',
    '',
  );
});

test('order fields follow a logical keyboard sequence', async ({ page }) => {
  await openOrderWithSavedCart(page);

  const orderControls = page.locator(
    '.order-form :is(input, textarea, button)',
  );
  await expect(orderControls).toHaveCount(11);

  const name = page.getByLabel('Nombre completo');
  await name.focus();
  await expect(name).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Teléfono')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByText('Ver zonas de entrega')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Ubicación o dirección')).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(
    page.getByRole('checkbox', { name: /Quiero usar el mapa/ }),
  ).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(
    page.getByRole('button', { name: 'Continuar con cotización manual' }),
  ).toBeFocused();
  await page.keyboard.press('Tab');
  await expect(page.getByLabel('Fecha solicitada')).toBeFocused();

  const controls = await orderControls.evaluateAll((elements) =>
    elements.map((element) => {
      const control = element as HTMLInputElement | HTMLTextAreaElement;

      return control.id || control.value || control.textContent?.trim();
    }),
  );

  expect(controls).toEqual([
    'order-name',
    'order-phone',
    'order-location',
    'on',
    'Buscar dirección en el mapa',
    'Continuar con cotización manual',
    'order-requestedDate',
    'order-notes',
    'BANK_TRANSFER',
    'CASH_DELIVERY',
    'Enviar pedido',
  ]);

  await page.getByLabel('Notas opcionales').focus();
  await page.keyboard.press('Tab');
  const transfer = page.getByRole('radio', {
    name: 'Transferencia bancaria',
    exact: true,
  });
  const cash = page.getByRole('radio', {
    name: 'Efectivo contra entrega',
    exact: true,
  });
  await expect(transfer).toBeFocused();
  await expect(transfer).not.toBeChecked();
  await page.keyboard.press('Space');
  await expect(transfer).toBeChecked();
  await page.keyboard.press('ArrowRight');
  await expect(cash).toBeFocused();
  await expect(cash).toBeChecked();
  await expect(transfer).not.toBeChecked();
  await page.keyboard.press('Tab');
  await expect(
    page.getByRole('button', { name: 'Enviar pedido', exact: true }),
  ).toBeFocused();

  const positiveTabIndexes = await orderControls.evaluateAll((elements) =>
    elements.filter((element) => (element as HTMLElement).tabIndex > 0),
  );
  expect(positiveTabIndexes).toEqual([]);
});

test('rejects a requested date earlier than the Guatemala minimum', async ({
  page,
}) => {
  await openOrderWithSavedCart(page);
  await page.getByLabel('Nombre completo').fill('Ana López');
  await page.getByLabel('Teléfono').fill('5555 5555');
  await page
    .getByRole('radio', { name: 'Transferencia bancaria', exact: true })
    .check();
  const date = page.getByLabel('Fecha solicitada');
  const minimumDate = (await date.getAttribute('min')) ?? '';
  const priorDate = await page.evaluate((minimum) => {
    const value = new Date(`${minimum}T12:00:00Z`);
    value.setUTCDate(value.getUTCDate() - 1);
    return value.toISOString().slice(0, 10);
  }, minimumDate);
  await date.fill(priorDate);
  await expect(date).toHaveValue(priorDate);

  await page.getByRole('button', { name: 'Enviar pedido' }).click();

  await expect(page.getByRole('main').getByRole('alert')).toContainText(
    `Selecciona una fecha a partir del ${minimumDate}.`,
  );
});

test('refreshes the two-day minimum after Guatemala midnight', async ({
  page,
}) => {
  await page.clock.install({ time: new Date('2026-07-21T05:30:00.000Z') });
  await openOrderWithSavedCart(page);

  const date = page.getByLabel('Fecha solicitada');
  await expect(date).toHaveAttribute('min', '2026-07-22');
  await page.getByLabel('Nombre completo').fill('Ana López');
  await page.getByLabel('Teléfono').fill('5555 5555');
  await page
    .getByRole('radio', { name: 'Transferencia bancaria', exact: true })
    .check();
  await date.fill('2026-07-22');

  await page.clock.setFixedTime(new Date('2026-07-21T06:30:00.000Z'));
  await page.getByRole('button', { name: 'Enviar pedido' }).click();

  await expect(date).toHaveAttribute('min', '2026-07-23');
  await expect(page.getByRole('main').getByRole('alert')).toContainText(
    'Selecciona una fecha a partir del 2026-07-23.',
  );
});

test('uses one generic experience for malformed and unknown receipt tokens', async ({
  page,
}) => {
  for (const token of ['not-a-token', 'a'.repeat(43)]) {
    await page.goto(`/order/confirmation/${token}/`);
    await expect(
      page.getByRole('heading', { name: 'No encontramos este pedido' }),
    ).toBeVisible();
    await expect(page.getByText(token, { exact: true })).toHaveCount(0);
  }
});

test('describes the 99 cap as applying to each menu option', async ({
  page,
}) => {
  await page.addInitScript((productId) => {
    window.localStorage.setItem(
      'guteli-cart-v2',
      `[{"productId":"${productId}","quantity":99}]`,
    );
  }, pretzelOriginalId);
  await page.goto('/menu/');

  await expect(
    page.getByText('Máximo de 99 unidades para esta opción del menú.', {
      exact: true,
    }),
  ).toBeVisible();
});

test('recovers a saved order after a lost response and reload without resubmitting', async ({
  page,
}) => {
  let submissions = 0;
  let savedPublicId = '';
  await page.route('**/api/orders', async (route) => {
    submissions += 1;
    const response = await route.fetch();
    const body = await response.json();
    savedPublicId = body.order.publicId;
    await route.abort('failed');
  });
  await openOrderWithSavedCart(page);
  await completeRequiredOrderFields(page);
  await page.getByLabel('Teléfono').fill('43001199');
  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(page.locator('.order-submit-error')).toBeVisible();
  await page.reload();
  const recovery = page.getByRole('region', { name: 'Pedido guardado' });
  await expect(recovery).toContainText(savedPublicId);
  await recovery.getByRole('link', { name: 'Ver mi pedido guardado' }).click();
  await expect(page.getByText(savedPublicId, { exact: true })).toBeVisible();
  expect(submissions).toBe(1);
  const storage = await page.evaluate(() =>
    JSON.stringify({
      local: { ...localStorage },
      session: { ...sessionStorage },
    }),
  );
  expect(storage).not.toContain('Ana López');
  expect(storage).not.toContain('43001199');
  const cookies = await page.context().cookies();
  expect(cookies.find(({ name }) => name === 'guteli-checkout')).toMatchObject({
    httpOnly: true,
    sameSite: 'Lax',
  });
});

test('does not submit customer data when the browser cannot retain its recovery credential', async ({
  page,
}) => {
  let submissions = 0;
  await page.route('**/api/checkout-session', async (route) => {
    const response = await route.fetch();
    const headers = { ...response.headers() };
    delete headers['set-cookie'];
    await page.context().clearCookies();
    await route.fulfill({ response, headers });
  });
  await page.route('**/api/orders', async (route) => {
    submissions += 1;
    await route.abort();
  });
  await openOrderWithSavedCart(page);
  await completeRequiredOrderFields(page);
  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(page.locator('.order-submit-error')).toContainText(
    'No pudimos comprobar tu pedido guardado',
  );
  expect(submissions).toBe(0);
});

test('concurrent tabs share one recoverable checkout instead of creating two orders', async ({
  context,
  playwright,
}) => {
  const first = await context.newPage();
  const second = await context.newPage();
  const keys: string[] = [];
  const orderIds: string[] = [];
  let preparations = 0;
  await context.route('**/api/checkout-session', async (route) => {
    if (route.request().method() !== 'POST') return route.continue();
    const number = ++preparations;
    // Keep each in-flight request's cookie snapshot; delay installation of
    // the first response cookie to reproduce two initially empty tabs.
    const api = await playwright.request.newContext();
    try {
      const response = await api.post(route.request().url(), {
        headers: {
          ...route.request().headers(),
          cookie: route.request().headers().cookie ?? '',
        },
      });
      if (number === 1)
        await new Promise((resolve) => setTimeout(resolve, 750));
      await route.fulfill({ response });
    } finally {
      await api.dispose();
    }
  });
  await context.route('**/api/orders', async (route) => {
    keys.push(route.request().headers()['idempotency-key']);
    const response = await route.fetch();
    orderIds.push((await response.json()).order.publicId);
    await route.fulfill({ response });
  });
  await Promise.all(
    [first, second].map(async (tab) => {
      await openOrderWithSavedCart(tab);
      await completeRequiredOrderFields(tab);
      await tab.getByLabel('Teléfono').fill('43001200');
    }),
  );
  await Promise.all(
    [first, second].map((tab) =>
      tab
        .locator('.order-form')
        .evaluate((form) => (form as HTMLFormElement).requestSubmit()),
    ),
  );
  await Promise.all(
    [first, second].map((tab) =>
      expect(tab).toHaveURL(/\/order\/confirmation\//),
    ),
  );
  expect(new Set(keys).size).toBe(1);
  expect(new Set(orderIds).size).toBe(1);
});

test('rejects edited details when retrying an order whose response was lost', async ({
  page,
}) => {
  let submissions = 0;
  await page.route('**/api/orders', async (route) => {
    submissions += 1;
    const response = await route.fetch();
    if (submissions === 1) await route.abort('failed');
    else await route.fulfill({ response });
  });
  await openOrderWithSavedCart(page);
  await completeRequiredOrderFields(page);
  await page.getByLabel('Teléfono').fill('43001201');
  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(page.locator('.order-submit-error')).toBeVisible();
  await page
    .getByLabel('Notas opcionales')
    .fill('These edits were not accepted');
  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(page.locator('.order-submit-error')).toContainText(
    'Los datos del pedido cambiaron',
  );
  expect(submissions).toBe(2);
  await expect(page).toHaveURL(/\/cart\//);
});

test('does not retry an older form as a new order after another tab starts over', async ({
  page,
  context,
}) => {
  let submissions = 0;
  await page.route('**/api/orders', async (route) => {
    submissions += 1;
    await route.fetch();
    await route.abort('failed');
  });
  await openOrderWithSavedCart(page);
  await completeRequiredOrderFields(page);
  await page.getByLabel('Teléfono').fill('43001202');
  await page.getByRole('button', { name: 'Enviar pedido' }).click();
  await expect(page.locator('.order-submit-error')).toBeVisible();
  const other = await context.newPage();
  await other.goto('/cart/');
  await other.getByRole('button', { name: 'Quiero crear otro pedido' }).click();
  await expect(other.getByLabel('Nombre completo')).toBeVisible();
  await page.getByRole('button', { name: 'Intentar de nuevo' }).click();
  await expect(page.locator('.order-submit-error')).toContainText(
    'comprobar tu pedido guardado',
  );
  expect(submissions).toBe(1);
});

test('refreshes an open cart when its promotion expires and keeps form data during a failed refresh', async ({
  page,
}) => {
  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL_TEST });
  const original = await pool.query(
    'SELECT price_minor FROM products WHERE id = $1',
    [pretzelOriginalId],
  );
  const promo = await pool.query(
    `INSERT INTO promotions (name, scope, discount_bps, starts_at, ends_at) VALUES ('Oferta temporal', 'SELECTED', 7000, now() - interval '1 minute', now() + interval '6 seconds') RETURNING id`,
  );
  await pool.query(
    'INSERT INTO promotion_products (promotion_id, product_id) VALUES ($1, $2)',
    [promo.rows[0].id, pretzelOriginalId],
  );
  await pool.query('UPDATE products SET price_minor = 10000 WHERE id = $1', [
    pretzelOriginalId,
  ]);
  try {
    await page.addInitScript(
      (id) =>
        localStorage.setItem(
          'guteli-cart-v2',
          JSON.stringify([{ productId: id, quantity: 5 }]),
        ),
      pretzelOriginalId,
    );
    await page.goto('/cart/');
    await expect(
      page.getByText('Subtotal estimado: Q150', { exact: true }),
    ).toBeVisible();
    await page.getByLabel('Nombre completo').fill('Nombre conservado');
    await expect(
      page.getByText('Subtotal estimado: Q500', { exact: true }),
    ).toBeVisible({ timeout: 12000 });
    await expect(page.getByLabel('Nombre completo')).toHaveValue(
      'Nombre conservado',
    );
    await page.route('**/api/products', (route) => route.abort());
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(
      page.getByRole('button', { name: 'Enviar pedido' }),
    ).toBeDisabled();
    await expect(page.getByLabel('Nombre completo')).toHaveValue(
      'Nombre conservado',
    );
    await page.unroute('**/api/products');
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(
      page.getByRole('button', { name: 'Enviar pedido' }),
    ).toBeEnabled();
    await pool.query('UPDATE products SET active = false WHERE id = $1', [
      pretzelOriginalId,
    ]);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(
      page.getByRole('button', { name: 'Quitar producto no disponible' }),
    ).toBeVisible();
    await expect(page.getByLabel('Nombre completo')).toHaveValue(
      'Nombre conservado',
    );
    await expect(
      page.getByRole('button', { name: 'Enviar pedido' }),
    ).toBeDisabled();
    await pool.query('UPDATE products SET active = true WHERE id = $1', [
      pretzelOriginalId,
    ]);
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    await expect(
      page.getByRole('button', { name: 'Enviar pedido' }),
    ).toBeEnabled();
    await page.reload();
    await expect(
      page.getByText('Subtotal estimado: Q500', { exact: true }),
    ).toBeVisible();
    await page.goto('/menu/');
    await page.route('**/api/products', (route) => route.abort());
    await page.evaluate(() => window.dispatchEvent(new Event('focus')));
    const card = page.getByTestId('product-card').first();
    await expect(
      card.getByText('Precio actual no disponible. Actualizando…'),
    ).toBeVisible();
    await expect(card.getByRole('button')).toBeDisabled();
  } finally {
    await pool.query(
      'UPDATE products SET price_minor = $1, active = true WHERE id = $2',
      [original.rows[0].price_minor, pretzelOriginalId],
    );
    await pool.query('UPDATE promotions SET enabled = false WHERE id = $1', [
      promo.rows[0].id,
    ]);
    await pool.end();
  }
});

test('requires explicit acceptance again when a saved unpaid promotional total expires', async ({
  page,
  browser,
  baseURL,
}) => {
  const { Pool } = await import('pg');
  const pool = new Pool({ connectionString: process.env.DATABASE_URL_TEST });
  const original = await pool.query(
    'SELECT price_minor FROM products WHERE id = $1',
    [pretzelOriginalId],
  );
  const promo = await pool.query(
    `INSERT INTO promotions (name, scope, discount_bps, starts_at, ends_at) VALUES ('Oferta checkout', 'SELECTED', 7000, now() - interval '1 minute', now() + interval '9 seconds') RETURNING id`,
  );
  await pool.query(
    'INSERT INTO promotion_products (promotion_id, product_id) VALUES ($1, $2)',
    [promo.rows[0].id, pretzelOriginalId],
  );
  await pool.query('UPDATE products SET price_minor = 10000 WHERE id = $1', [
    pretzelOriginalId,
  ]);
  const visitorContext = await browser.newContext();
  const visitor = await visitorContext.newPage();
  try {
    const prepared = await page.request.post('/api/checkout-session', {
      headers: { origin: baseURL! },
    });
    const { idempotencyKey } = await prepared.json();
    const submitted = await page.request.post('/api/orders', {
      headers: {
        'idempotency-key': idempotencyKey,
        'x-forwarded-for': '198.51.100.89',
      },
      data: {
        customerName: 'Cliente promoción',
        phone: '55551329',
        fulfillment: 'delivery',
        deliveryLocation: 'Zona 10, Guatemala',
        paymentMethod: 'BANK_TRANSFER' as const,
        requestedDate: '2099-12-31',
        items: [{ productId: pretzelOriginalId, quantity: 5 }],
      },
    });
    expect(submitted.status()).toBe(201);
    const { order } = await submitted.json();
    await setDeliveryQuote(order.publicId, 0);
    await page.goto(`/order/confirmation/${order.receiptToken}/`);
    await page
      .getByRole('button', {
        name: 'Acepto el total de Q150 y el método de pago indicado',
        exact: true,
      })
      .click();
    await expect(page.getByText(/Total aceptado: Q150/)).toBeVisible();
    await visitor.goto(page.url());
    await expect(
      visitor.getByRole('main').getByText('Total: Q150', { exact: true }),
    ).toBeVisible();
    await expect(
      visitor.getByRole('button', { name: /Acepto el total/ }),
    ).toBeDisabled();
    await expect(
      page.getByRole('main').getByText('Total: Q500', { exact: true }),
    ).toBeVisible({
      timeout: 15000,
    });
    await expect(
      visitor.getByRole('main').getByText('Total: Q500', { exact: true }),
    ).toBeVisible({ timeout: 5000 });
    await expect(
      visitor.getByRole('button', { name: /Acepto el total/ }),
    ).toBeEnabled();
    await expect(
      visitor.getByRole('button', { name: 'Marcar pago como recibido' }),
    ).toHaveCount(0);
    await expect(page.getByText(/Total aceptado: Q150/)).toHaveCount(0);
    await page
      .getByRole('button', {
        name: 'Acepto el total de Q500 y el método de pago indicado',
        exact: true,
      })
      .click();
    await expect(page.getByText(/Total aceptado: Q500/)).toBeVisible();
    await page.reload();
    await expect(page.getByText(/Total aceptado: Q500/)).toBeVisible();
    await expect(
      page.getByRole('region', { name: 'Revisión del total' }),
    ).toContainText('Los pagos en línea siguen deshabilitados.');
    await expect(
      page.getByRole('button', { name: /Pagar en línea/ }),
    ).toHaveCount(0);
  } finally {
    await visitorContext.close();
    await pool.query('UPDATE products SET price_minor = $1 WHERE id = $2', [
      original.rows[0].price_minor,
      pretzelOriginalId,
    ]);
    await pool.query('UPDATE promotions SET enabled = false WHERE id = $1', [
      promo.rows[0].id,
    ]);
    await pool.end();
  }
});
