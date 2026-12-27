import { expect, test } from '@playwright/test';

test('orders from the home page and carries the order to the cart', async ({
  page,
}) => {
  await page.goto('/');

  const order = page.getByRole('complementary', { name: 'Tu pedido' });
  await expect(order).toContainText('Agrega productos y aquí verás tu total.');

  await page
    .getByRole('button', { name: 'Agregar Pretzels originales' })
    .click();
  const addMore = page.getByRole('button', {
    name: 'Agregar uno más: Pretzels originales',
    exact: true,
  });
  await expect(addMore).toBeFocused();
  await page.keyboard.press('Enter');
  await page.getByRole('button', { name: 'Agregar Nuditos' }).click();

  await expect(order.getByRole('listitem')).toHaveCount(2);
  await expect(order.locator('.order-panel__subtotal')).toHaveText(
    'SubtotalQ180',
  );
  await expect(page.locator('main').getByRole('status')).toHaveText(
    'Nuditos: 1 en tu pedido.',
  );

  await order.getByRole('link', { name: 'Elegir fecha y entrega' }).click();
  await expect(page).toHaveURL(/\/cart\/$/);
  await expect(
    page.getByRole('link', { name: 'Carrito, 3 productos' }),
  ).toBeVisible();
});

test('removing the last unit brings back the add button with focus', async ({
  page,
}) => {
  await page.goto('/');

  await page.getByRole('button', { name: 'Agregar Nuditos' }).click();
  await page
    .getByRole('button', { name: 'Quitar uno: Nuditos', exact: true })
    .click();

  await expect(
    page.getByRole('button', { name: 'Agregar Nuditos' }),
  ).toBeFocused();
  await expect(
    page.getByRole('link', { name: 'Carrito, 0 productos' }),
  ).toBeVisible();
});

test('category tiles filter the catalog and bring it into view', async ({
  page,
}) => {
  await page.goto('/');

  await page
    .getByRole('group', { name: 'Categorías' })
    .getByRole('button', { name: /^Panes/ })
    .click();

  await expect(page.getByTestId('store-card')).toHaveCount(2);
  await expect(
    page
      .getByRole('group', { name: 'Filtrar productos' })
      .getByRole('button', { name: 'Panes' }),
  ).toHaveAttribute('aria-pressed', 'true');
  await expect(
    page.getByRole('heading', { name: 'Nuestros productos' }),
  ).toBeInViewport();
});

test('phones get a fixed order summary with 44 pixel controls', async ({
  page,
}) => {
  await page.setViewportSize({ width: 390, height: 844 });
  await page.goto('/');

  const summary = page.getByRole('region', { name: 'Resumen de tu pedido' });
  await expect(summary).toHaveCount(0);
  await page
    .getByRole('button', { name: 'Agregar Pretzels originales' })
    .click();
  await expect(summary).toBeInViewport();
  await expect(
    page.getByRole('complementary', { name: 'Tu pedido' }),
  ).toBeHidden();

  await summary.getByRole('button', { name: /Ver pedido/ }).click();
  await expect(summary.getByRole('listitem')).toHaveCount(1);

  for (const control of await summary.locator('a, button').all()) {
    const box = await control.boundingBox();
    expect(Math.min(box?.width ?? 0, box?.height ?? 0)).toBeGreaterThanOrEqual(
      44,
    );
  }
});

test('store photos fill their frame without inline styles', async ({
  page,
}) => {
  await page.goto('/');

  const photos = page.locator('.product-card__photo, .store-tile__photo');
  await expect(photos).toHaveCount(13);
  const misplaced = await photos.evaluateAll(
    (images) =>
      images.filter((image) => {
        image.removeAttribute('style');
        const photo = image.getBoundingClientRect();
        const frame = image.parentElement!.getBoundingClientRect();
        return (
          Math.abs(photo.width - frame.width) > 1 ||
          Math.abs(photo.height - frame.height) > 1
        );
      }).length,
  );
  expect(misplaced).toBe(0);
});
