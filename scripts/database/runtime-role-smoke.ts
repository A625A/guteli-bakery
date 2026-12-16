import { OWNER_EMAIL_SETTINGS_ID } from '../../src/server/notifications/email-destination';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { base32 } from '@better-auth/utils/base32';
import type { Pool } from 'pg';

/** Run only after the caller has bound the process to an assigned disposable LOGIN. */
export async function runtimeRoleSmoke(pool: Pool, expectedRole: string) {
  assert.deepEqual(
    (await pool.query('SELECT session_user, current_user')).rows[0],
    {
      session_user: expectedRole,
      current_user: expectedRole,
    },
  );
  for (const statement of [
    'CREATE TABLE public.forbidden(id int)',
    'ALTER TABLE public.orders ADD COLUMN forbidden int',
    'TRUNCATE public."user"',
    'CREATE TEMP TABLE forbidden(id int)',
    'CREATE ROLE forbidden',
    'DELETE FROM drizzle.__drizzle_migrations',
    'ALTER TABLE order_payment_events DISABLE TRIGGER order_payment_events_immutable',
  ])
    await assert.rejects(pool.query(statement), { code: '42501' });
  for (const table of [
    'audit_logs',
    'order_items',
    'order_pricing_revisions',
    'order_payment_events',
  ]) {
    await assert.rejects(
      pool.query(`UPDATE public.${table} SET id=id WHERE false`),
      { code: '42501' },
    );
    await assert.rejects(
      pool.query(`DELETE FROM public.${table} WHERE false`),
      { code: '42501' },
    );
  }
  assert.equal(
    (
      await pool.query(
        'SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user)',
      )
    ).rowCount,
    0,
  );

  // Dynamic imports ensure the application creates its pool only after DATABASE_URL is limited.
  const { provisionOwner } =
    await import('../../src/server/auth/provision-owner');
  const { auth } = await import('../../src/server/auth/auth');
  const { POST } = await import('../../src/app/api/auth/[...all]/route');
  const { createAdminUser } = await import('../../src/server/auth/admin-users');
  const { db, pool: appPool } = await import('../../src/server/db/client');
  try {
    assert.equal(
      (await appPool.query('SELECT session_user')).rows[0].session_user,
      expectedRole,
    );
    const cookies = new Map<string, string>();
    const origin = 'https://bakery.example';
    const headers = () =>
      new Headers({
        origin,
        'content-type': 'application/json',
        'x-forwarded-for': '198.51.100.25',
        cookie: [...cookies]
          .map(([key, value]) => `${key}=${value}`)
          .join('; '),
      });
    const post = async (path: string, body: Record<string, unknown>) => {
      const response = await POST(
        new Request(`${origin}/api/auth/${path}`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify(body),
        }),
      );
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(';');
        const separator = pair.indexOf('=');
        const name = pair.slice(0, separator);
        const value = pair.slice(separator + 1);
        if (!value || /Max-Age=0/i.test(cookie)) cookies.delete(name);
        else cookies.set(name, value);
      }
      return response;
    };
    const email = 'restricted-owner@example.test';
    const initial = 'synthetic-initial-password-at-least14';
    const password = 'synthetic-changed-password-at-least14';
    assert.equal(
      await provisionOwner({
        email,
        name: 'Synthetic owner',
        password: initial,
      }),
      'created',
    );
    assert.equal(
      (await post('sign-in/email', { email, password: initial })).status,
      200,
    );
    assert.equal(
      (
        await post('change-password', {
          currentPassword: initial,
          newPassword: password,
          revokeOtherSessions: true,
        })
      ).status,
      200,
    );
    const enrollment = await post('two-factor/enable', {
      method: 'totp',
      password,
    });
    assert.equal(enrollment.status, 200);
    const data = (await enrollment.json()) as { totpURI: string };
    const secret = new TextDecoder().decode(
      base32.decode(new URL(data.totpURI).searchParams.get('secret')!),
    );
    assert.equal(
      (
        await post(
          'two-factor/verify-totp',
          await auth.api.generateTOTP({ body: { secret } }),
        )
      ).status,
      200,
    );
    assert.equal((await post('sign-out', {})).status, 200);
    const signIn = (await (
      await post('sign-in/email', { email, password })
    ).json()) as { twoFactorRedirect: boolean };
    assert.equal(signIn.twoFactorRedirect, true);
    assert.equal(
      (
        await post(
          'two-factor/verify-totp',
          await auth.api.generateTOTP({ body: { secret } }),
        )
      ).status,
      200,
    );
    assert.equal((await post('revoke-other-sessions', {})).status, 200);
    const ownerHeaders = headers();
    await createAdminUser(
      {
        kind: 'CREATE',
        role: 'ADMIN',
        email: 'restricted-admin@example.test',
        name: 'Synthetic administrator',
      },
      ownerHeaders,
      randomUUID(),
    );

    const { eq } = await import('drizzle-orm');
    const { categories, products, orders, orderPaymentEvents, auditLogs } =
      await import('../../src/server/db/schema');
    const { findPublicProducts } =
      await import('../../src/server/products/repository');
    const { LocalObjectStorage } =
      await import('../../src/server/storage/local-storage');
    const { createOrder } =
      await import('../../src/server/orders/create-order');
    const { reviewOrderPricing } =
      await import('../../src/server/orders/review-pricing');
    const { recordManualPayment } =
      await import('../../src/server/orders/verify-payment');
    const [category] = await db
      .insert(categories)
      .values({ name: 'Synthetic bread', slug: 'runtime-bread' })
      .returning();
    const [product] = await db
      .insert(products)
      .values({
        categoryId: category.id,
        name: 'Synthetic bread',
        slug: 'runtime-bread',
        priceMinor: 1000,
      })
      .returning();
    assert.equal(
      (
        await findPublicProducts(
          db,
          new LocalObjectStorage('/private/tmp/runtime-role'),
        )
      )[0].priceMinor,
      1000,
    );
    const now = new Date();
    const created = await createOrder({
      database: db,
      now,
      requestId: randomUUID(),
      idempotencyKey: randomUUID(),
      idempotencySubject: 'runtime-role-test',
      receiptTokenSecret: process.env.RECEIPT_TOKEN_SECRET!,
      request: {
        customerName: 'Synthetic customer',
        phone: '55551234',
        fulfillment: 'pickup',
        paymentMethod: 'BANK_TRANSFER',
        requestedDate: '2099-12-31',
        items: [{ productId: product.id, quantity: 2 }],
      },
    });
    const [order] = await db
      .select()
      .from(orders)
      .where(eq(orders.publicId, created.order.publicId));
    const review = await reviewOrderPricing(order.id, db);
    await reviewOrderPricing(order.id, db, undefined, review!.revisionId!);
    await db
      .update(orders)
      .set({ orderStatus: 'CONFIRMED' })
      .where(eq(orders.id, order.id));
    const [current] = await db
      .select()
      .from(orders)
      .where(eq(orders.id, order.id));
    const input = {
      kind: 'VERIFIED' as const,
      amountMinor: 2000,
      currency: 'GTQ' as const,
      paymentMethod: 'BANK_TRANSFER' as const,
      expectedVersion: current.version,
      revisionId: review!.revisionId!,
      idempotencyKey: randomUUID(),
      confirmation: true as const,
      evidence: 'BANK_FUNDS_RECEIVED' as const,
      note: '',
    };
    const paid = await recordManualPayment(
      order.publicId,
      input,
      ownerHeaders,
      randomUUID(),
    );
    assert.equal(paid.paymentStatus, 'PAID');
    assert.equal(
      (
        await recordManualPayment(
          order.publicId,
          input,
          ownerHeaders,
          randomUUID(),
        )
      ).version,
      paid.version,
    );
    await assert.rejects(
      pool.query('UPDATE order_payment_events SET amount_minor=0'),
      { code: '42501' },
    );
    assert.equal(
      (await db.select().from(orderPaymentEvents))[0].amountMinor,
      2000,
    );
    const { updateOrderStatus } =
      await import('../../src/server/orders/update-order');
    const cancelled = await updateOrderStatus(
      {
        orderId: order.publicId,
        status: 'CANCELLED',
        expectedVersion: paid.version,
      },
      ownerHeaders,
      randomUUID(),
    );
    const refunded = await recordManualPayment(
      order.publicId,
      {
        ...input,
        kind: 'REFUNDED',
        expectedVersion: cancelled.order.version,
        idempotencyKey: randomUUID(),
        evidence: 'REFUND_RETURNED',
      },
      ownerHeaders,
      randomUUID(),
    );
    assert.equal(refunded.paymentStatus, 'REFUNDED');
    assert.equal((await db.select().from(orderPaymentEvents)).length, 2);
    assert.ok((await db.select().from(auditLogs)).length > 0);

    const { enqueueOwnerOrderEmail } =
      await import('../../src/server/notifications/email-outbox');
    const { processNextOwnerEmail } =
      await import('../../src/server/notifications/email-worker');
    const { readEmailSettings } =
      await import('../../src/server/notifications/email-settings');
    const { updateOwnerEmail } =
      await import('../../src/server/notifications/manage-owner-email');
    const { ownerEmailSettings } = await import('../../src/server/db/schema');
    const env = {
      GUTELI_DEPLOY_CONTEXT: 'production',
      DEPLOYMENT_PLATFORM: 'netlify',
      COMMERCIAL_ORDERS_ENABLED: 'true',
      EMAIL_NOTIFICATIONS_ENABLED: 'true',
      EMAIL_PROVIDER_READY: 'true',
      EMAIL_SETTINGS_TEST_ENABLED: 'true',
      EMAIL_TEST_CONFIRMED: 'true',
      EMAIL_PROVIDER: 'resend',
      RESEND_API_KEY: 're_synthetic-role-test-no-real-network',
      EMAIL_FROM: 'orders@bakery.example',
      EMAIL_ADMIN_ORIGIN: origin,
      EMAIL_SEND_AFTER: '2026-11-01T00:00:00-06:00',
    };
    const settings = readEmailSettings(env);
    assert.ok(settings);
    let code = '';
    const options = {
      env,
      fetchImpl: (async (_, init) => {
        const message = JSON.parse(String(init?.body));
        code = /: ([\w-]{22})\n/.exec(message.text)![1];
        return Response.json({ id: 'synthetic-verification-email' });
      }) satisfies typeof fetch,
    };
    const [initialEmailSettings] = await db
      .select()
      .from(ownerEmailSettings)
      .where(eq(ownerEmailSettings.id, OWNER_EMAIL_SETTINGS_ID));
    const issue = await updateOwnerEmail(
      ownerHeaders,
      {
        action: 'request-verification',
        revision: initialEmailSettings.revision,
        email: 'owner@example.test',
      },
      randomUUID(),
      options,
    );
    assert.equal(issue.code, 'VERIFICATION_REQUESTED');
    const [pending] = await db
      .select()
      .from(ownerEmailSettings)
      .where(eq(ownerEmailSettings.id, OWNER_EMAIL_SETTINGS_ID));
    const verification = await updateOwnerEmail(
      ownerHeaders,
      {
        action: 'verify',
        revision: pending.revision,
        code,
      },
      randomUUID(),
      options,
    );
    assert.equal(verification.code, 'VERIFIED');
    const [verified] = await db
      .select()
      .from(ownerEmailSettings)
      .where(eq(ownerEmailSettings.id, OWNER_EMAIL_SETTINGS_ID));
    const enabled = await updateOwnerEmail(
      ownerHeaders,
      {
        action: 'enable',
        revision: verified.revision,
      },
      randomUUID(),
      options,
    );
    assert.equal(enabled.code, 'ENABLED');
    await db.transaction((tx) =>
      enqueueOwnerOrderEmail(
        tx,
        { orderId: order.id, requestId: randomUUID() },
        now,
        settings,
      ),
    );
    let simulatedSends = 0;
    const outcome = await processNextOwnerEmail({
      database: db,
      settings,
      fetchImpl: async () => {
        simulatedSends++;
        return Response.json({ id: 'synthetic-provider-id' });
      },
    });
    assert.equal(outcome, 'ACCEPTED');
    assert.equal(simulatedSends, 1);
    return {
      actualRestrictedLogin: true,
      betterAuthLifecycle: true,
      catalogAndOrder: true,
      paymentAndRefund: true,
      immutableEvidence: true,
      audit: true,
      outboxSimulatedAcceptance: true,
      realMessagesSent: 0,
    };
  } finally {
    await appPool.end();
  }
}
