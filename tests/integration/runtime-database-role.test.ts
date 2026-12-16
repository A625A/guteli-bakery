import { OWNER_EMAIL_SETTINGS_ID } from '../../src/server/notifications/email-destination';
import { randomBytes, randomUUID } from 'node:crypto';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { base32 } from '@better-auth/utils/base32';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  provisionRuntimeRole,
  validateRuntimeRoleTarget,
} from '../../scripts/database/runtime-role';
import { requireTestDatabaseUrl } from '@/test/database-url';
import {
  categories,
  products,
  orders,
  auditLogs,
  orderPaymentEvents,
  ownerEmailSettings,
} from '@/server/db/schema';
import { ownerEmailTestEnv } from '../support/owner-email-fixture';
import { eq } from 'drizzle-orm';

// Explicit opt-in: this suite provisions a cluster-level role and resets its database.
const suite =
  process.env.RUNTIME_ROLE_SECURITY_TESTS === 'true' ? describe : describe.skip;
const url = requireTestDatabaseUrl(
  process.env.DATABASE_URL_TEST,
  'runtime role tests',
);
const role = `guteli_runtime_test_${randomBytes(6).toString('hex')}`;
const target = {
  kind: 'local-test' as const,
  hostname: '127.0.0.1',
  port: new URL(url).port,
  database: 'guteli_test',
  role,
  marker: 'guteli-runtime-role-test:local',
};
const owner = new Pool({ connectionString: url });
const runtimeUrl = new URL(url);
runtimeUrl.username = role;
runtimeUrl.password = '';
const runtime = new Pool({ connectionString: runtimeUrl.href });
const database = drizzle({ client: runtime });
let ownerHeaders: Headers;
let trustedLoginHeaders: Headers;
let confirmIdentity: () => Promise<void>;

suite('least privilege runtime login', () => {
  beforeAll(async () => {
    const identity = await owner.query(`SELECT current_database() AS database,
      shobj_description(oid, 'pg_database') AS marker
      FROM pg_database WHERE datname = current_database()`);
    validateRuntimeRoleTarget(url, target, identity.rows[0]);
    await owner.query('DROP SCHEMA public CASCADE');
    await owner.query('DROP SCHEMA IF EXISTS drizzle CASCADE');
    await owner.query('CREATE SCHEMA public');
    await migrate(drizzle({ client: owner }), {
      migrationsFolder: join(process.cwd(), 'drizzle'),
    });
    const client = await owner.connect();
    try {
      await provisionRuntimeRole(client, { connectionString: url, target });
    } finally {
      client.release();
    }
  });

  afterAll(async () => {
    await runtime.end();
    // Generated local test role only; never an application or production identity.
    if (
      (await owner.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [role]))
        .rowCount
    ) {
      await owner.query(`DROP OWNED BY "${role}"`);
      await owner.query(`DROP ROLE "${role}"`);
    }
    await owner.end();
  });

  it('connects as the actual restricted login and cannot change application schema', async () => {
    expect(
      (await runtime.query('SELECT session_user, current_user')).rows[0],
    ).toEqual({
      session_user: role,
      current_user: role,
    });
    await expect(
      runtime.query('CREATE TABLE public.forbidden(id int)'),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query('ALTER TABLE public.orders ADD COLUMN forbidden int'),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query('TRUNCATE public."user"')).rejects.toMatchObject(
      { code: '42501' },
    );
    await expect(
      runtime.query('CREATE TEMP TABLE forbidden(id int)'),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(runtime.query('CREATE ROLE forbidden')).rejects.toMatchObject({
      code: '42501',
    });
  });

  it('preserves append-only evidence and cannot assume the migration identity', async () => {
    for (const table of [
      'audit_logs',
      'order_items',
      'order_pricing_revisions',
      'order_payment_events',
    ]) {
      await expect(
        runtime.query(`UPDATE public.${table} SET id=id WHERE false`),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        runtime.query(`DELETE FROM public.${table} WHERE false`),
      ).rejects.toMatchObject({ code: '42501' });
      await expect(
        runtime.query(`TRUNCATE public.${table}`),
      ).rejects.toMatchObject({ code: '42501' });
    }
    await expect(
      runtime.query(
        'ALTER TABLE order_payment_events DISABLE TRIGGER order_payment_events_immutable',
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query('SET ROLE guteli_test_owner'),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query('DELETE FROM drizzle.__drizzle_migrations'),
    ).rejects.toMatchObject({ code: '42501' });
    for (const table of ['user', 'account', 'two_factor']) {
      await expect(
        runtime.query(`DELETE FROM public."${table}" WHERE false`),
      ).rejects.toMatchObject({ code: '42501' });
    }
    expect(
      (
        await runtime.query(
          'SELECT rolcreatedb, rolcreaterole, rolsuper, rolreplication, rolbypassrls FROM pg_roles WHERE rolname=current_user',
        )
      ).rows[0],
    ).toEqual({
      rolcreatedb: false,
      rolcreaterole: false,
      rolsuper: false,
      rolreplication: false,
      rolbypassrls: false,
    });
    expect(
      (
        await runtime.query(
          'SELECT 1 FROM pg_auth_members WHERE member=(SELECT oid FROM pg_roles WHERE rolname=current_user)',
        )
      ).rowCount,
    ).toBe(0);
    await owner.query('CREATE TABLE public.future_table(id int)');
    await expect(
      runtime.query('SELECT * FROM public.future_table'),
    ).rejects.toMatchObject({ code: '42501' });
  });

  it('completes real Better Auth password, MFA, session revocation and admin creation flows', async () => {
    vi.doMock('@/server/db/client', () => ({ db: database, pool: runtime }));
    process.env.BETTER_AUTH_URL = 'https://bakery.example';
    process.env.BETTER_AUTH_SECRET = 'synthetic-auth-secret-at-least-32-bytes';
    process.env.RATE_LIMIT_SECRET = 'synthetic-rate-secret-at-least-32-bytes';
    process.env.RECEIPT_TOKEN_SECRET =
      'synthetic-receipt-secret-at-least-32-bytes';
    process.env.TRUSTED_PROXY_HOPS = '1';
    const { provisionOwner } = await import('@/server/auth/provision-owner');
    const { auth } = await import('@/server/auth/auth');
    const { POST } = await import('@/app/api/auth/[...all]/route');
    const { createAdminUser } = await import('@/server/auth/admin-users');
    const cookies = new Map<string, string>();
    const headers = () =>
      new Headers({
        origin: 'https://bakery.example',
        'content-type': 'application/json',
        'x-forwarded-for': '198.51.100.25',
        cookie: [...cookies]
          .map(([name, value]) => `${name}=${value}`)
          .join('; '),
      });
    const post = async (path: string, body: Record<string, unknown>) => {
      const response = await POST(
        new Request(`https://bakery.example/api/auth/${path}`, {
          method: 'POST',
          headers: headers(),
          body: JSON.stringify(body),
        }),
      );
      for (const cookie of response.headers.getSetCookie()) {
        const [pair] = cookie.split(';');
        const index = pair.indexOf('=');
        const name = pair.slice(0, index);
        const value = pair.slice(index + 1);
        if (!value || /Max-Age=0/i.test(cookie)) cookies.delete(name);
        else cookies.set(name, value);
      }
      return response;
    };
    const email = 'restricted-owner@example.test';
    const initial = 'synthetic-initial-password-at-least14';
    const password = 'synthetic-changed-password-at-least14';
    expect(
      await provisionOwner({
        email,
        name: 'Synthetic owner',
        password: initial,
      }),
    ).toBe('created');
    expect(
      (await post('sign-in/email', { email, password: initial })).status,
    ).toBe(200);
    expect(
      (
        await post('change-password', {
          currentPassword: initial,
          newPassword: password,
          revokeOtherSessions: true,
        })
      ).status,
    ).toBe(200);
    const enrollment = await post('two-factor/enable', {
      method: 'totp',
      password,
    });
    expect(enrollment.status).toBe(200);
    const data = (await enrollment.json()) as {
      totpURI: string;
      backupCodes: string[];
    };
    const secret = new TextDecoder().decode(
      base32.decode(new URL(data.totpURI).searchParams.get('secret')!),
    );
    expect(
      (
        await post(
          'two-factor/verify-totp',
          await auth.api.generateTOTP({ body: { secret } }),
        )
      ).status,
    ).toBe(200);
    expect((await post('sign-out', {})).status).toBe(200);
    const signin = await post('sign-in/email', {
      email,
      password,
      rememberMe: true,
    });
    expect(await signin.json()).toMatchObject({ twoFactorRedirect: true });
    expect(
      (
        await post('two-factor/verify-totp', {
          ...(await auth.api.generateTOTP({ body: { secret } })),
          trustDevice: true,
        })
      ).status,
    ).toBe(200);
    expect((await post('revoke-other-sessions', {})).status).toBe(200);
    ownerHeaders = headers();
    const admin = await createAdminUser(
      {
        kind: 'CREATE',
        email: 'restricted-admin@example.test',
        name: 'Synthetic administrator',
        role: 'ADMIN',
      },
      ownerHeaders,
      randomUUID(),
    );
    expect(admin).toBeTruthy();
    expect((await post('sign-out', {})).status).toBe(200);
    const recognized = await post('sign-in/email', {
      email,
      password,
      rememberMe: true,
    });
    expect(recognized.status).toBe(200);
    expect(await recognized.json()).toHaveProperty('user.id');
    trustedLoginHeaders = headers();
    confirmIdentity = async () => {
      expect(
        (
          await post(
            'two-factor/verify-totp',
            await auth.api.generateTOTP({ body: { secret } }),
          )
        ).status,
      ).toBe(200);
      ownerHeaders = headers();
    };
  });

  it('runs catalog, order creation, manual payment, outbox and audit operations as the restricted login', async () => {
    const now = new Date();
    const { createOrder } = await import('@/server/orders/create-order');
    const { reviewOrderPricing } =
      await import('@/server/orders/review-pricing');
    const { recordManualPayment } =
      await import('@/server/orders/verify-payment');
    const { findPublicProducts } = await import('@/server/products/repository');
    const { LocalObjectStorage } =
      await import('@/server/storage/local-storage');
    const { enqueueOwnerOrderEmail } =
      await import('@/server/notifications/email-outbox');
    const { processNextOwnerEmail } =
      await import('@/server/notifications/email-worker');
    const { readEmailSettings } =
      await import('@/server/notifications/email-settings');
    const [category] = await database
      .insert(categories)
      .values({ name: 'Pan', slug: 'runtime-pan' })
      .returning();
    const [product] = await database
      .insert(products)
      .values({
        categoryId: category.id,
        name: 'Pan',
        slug: 'runtime-pan',
        priceMinor: 1000,
      })
      .returning();
    expect(
      await findPublicProducts(
        database,
        new LocalObjectStorage('/private/tmp/runtime-role'),
      ),
    ).toMatchObject([{ id: product.id, priceMinor: 1000 }]);
    const created = await createOrder({
      database,
      now,
      requestId: randomUUID(),
      idempotencyKey: randomUUID(),
      idempotencySubject: 'runtime-role-test',
      receiptTokenSecret: 'synthetic-receipt-secret-at-least-32-bytes',
      request: {
        customerName: 'Synthetic customer',
        phone: '55551234',
        fulfillment: 'pickup',
        paymentMethod: 'BANK_TRANSFER',
        requestedDate: '2099-12-31',
        items: [{ productId: product.id, quantity: 2 }],
      },
    });
    const [order] = await database
      .select()
      .from(orders)
      .where(eq(orders.publicId, created.order.publicId));
    const review = await reviewOrderPricing(order.id, database);
    await reviewOrderPricing(
      order.id,
      database,
      undefined,
      review!.revisionId!,
    );
    await database
      .update(orders)
      .set({ orderStatus: 'CONFIRMED' })
      .where(eq(orders.id, order.id));
    const [current] = await database
      .select()
      .from(orders)
      .where(eq(orders.id, order.id));
    const payment = {
      kind: 'VERIFIED',
      amountMinor: 2000,
      currency: 'GTQ',
      paymentMethod: 'BANK_TRANSFER',
      expectedVersion: current.version,
      revisionId: review!.revisionId!,
      idempotencyKey: randomUUID(),
      confirmation: true,
      evidence: 'BANK_FUNDS_RECEIVED',
      note: '',
    } as const;
    await expect(
      recordManualPayment(
        order.publicId,
        payment,
        trustedLoginHeaders,
        randomUUID(),
      ),
    ).rejects.toMatchObject({ code: 'REAUTHENTICATION_REQUIRED' });
    expect(await database.select().from(orderPaymentEvents)).toHaveLength(0);
    const { updateOwnerEmail } =
      await import('@/server/notifications/manage-owner-email');
    const settings = readEmailSettings(ownerEmailTestEnv)!;
    const [initial] = await database
      .select()
      .from(ownerEmailSettings)
      .where(eq(ownerEmailSettings.id, OWNER_EMAIL_SETTINGS_ID));
    let code = '';
    const fetchImpl: typeof fetch = async (_, init) => {
      const payload = JSON.parse(String(init?.body));
      code = /: ([\w-]{22})\n/.exec(payload.text)![1];
      return Response.json({ id: 'synthetic-settings-verification' });
    };
    const options = { env: ownerEmailTestEnv, fetchImpl };
    const issue = {
      action: 'request-verification',
      revision: initial.revision,
      email: 'owner@example.test',
    } as const;
    await expect(
      updateOwnerEmail(trustedLoginHeaders, issue, randomUUID(), options),
    ).rejects.toMatchObject({ code: 'REAUTHENTICATION_REQUIRED' });
    await confirmIdentity();
    const result = await recordManualPayment(
      order.publicId,
      payment,
      ownerHeaders,
      randomUUID(),
    );
    expect(result.paymentStatus).toBe('PAID');
    expect(await database.select().from(orderPaymentEvents)).toHaveLength(1);
    await expect(
      runtime.query('UPDATE order_payment_events SET amount_minor=0'),
    ).rejects.toMatchObject({ code: '42501' });
    expect(await database.select().from(orderPaymentEvents)).toMatchObject([
      { amountMinor: 2000 },
    ]);
    expect((await database.select().from(auditLogs)).length).toBeGreaterThan(0);
    expect(
      (await updateOwnerEmail(ownerHeaders, issue, randomUUID(), options)).code,
    ).toBe('VERIFICATION_REQUESTED');
    const [pending] = await database
      .select()
      .from(ownerEmailSettings)
      .where(eq(ownerEmailSettings.id, OWNER_EMAIL_SETTINGS_ID));
    expect(
      (
        await updateOwnerEmail(
          ownerHeaders,
          { action: 'verify', revision: pending.revision, code },
          randomUUID(),
          options,
        )
      ).code,
    ).toBe('VERIFIED');
    const [verified] = await database
      .select()
      .from(ownerEmailSettings)
      .where(eq(ownerEmailSettings.id, OWNER_EMAIL_SETTINGS_ID));
    expect(
      (
        await updateOwnerEmail(
          ownerHeaders,
          { action: 'enable', revision: verified.revision },
          randomUUID(),
          options,
        )
      ).code,
    ).toBe('ENABLED');
    await expect(
      runtime.query('DELETE FROM owner_email_settings'),
    ).rejects.toMatchObject({ code: '42501' });
    await expect(
      runtime.query(
        'INSERT INTO owner_email_settings(id) SELECT id FROM owner_email_settings WHERE false',
      ),
    ).rejects.toMatchObject({ code: '42501' });
    await database.transaction((tx) =>
      enqueueOwnerOrderEmail(
        tx,
        { orderId: order.id, requestId: randomUUID() },
        now,
        settings,
      ),
    );
    const transport = vi.fn(async () =>
      Response.json({ id: 'synthetic-provider-id' }),
    );
    expect(
      await processNextOwnerEmail({ database, settings, fetchImpl: transport }),
    ).toBe('ACCEPTED');
    expect(transport).toHaveBeenCalledOnce();
  });
});
