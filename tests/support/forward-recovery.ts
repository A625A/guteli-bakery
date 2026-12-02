import assert from 'node:assert/strict';
import { spawn, type ChildProcess } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { copyFile, mkdir, mkdtemp, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, isAbsolute, resolve } from 'node:path';
import { once } from 'node:events';
import { setTimeout as delay } from 'node:timers/promises';
import { base32 } from '@better-auth/utils/base32';
import { createOTP } from '@better-auth/utils/otp';
import { request, type APIResponse } from '@playwright/test';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import journal from '../../drizzle/meta/_journal.json';
import { assertDisposableDatabaseUrl } from '../../scripts/backup/postgres';

const [release, recovery] = process.argv.slice(2);
assert(release && recovery && isAbsolute(release) && isAbsolute(recovery));
assert.notEqual(release, recovery);
const databaseUrl = process.env.GUTELI_RECOVERY_DATABASE_URL ?? '';
assertDisposableDatabaseUrl(databaseUrl);
const pool = new Pool({ connectionString: databaseUrl });
const origin = 'https://127.0.0.1:3217';
const fixture = {
  email: 'forward-recovery-owner@example.test',
  initial: 'recovery-initial-password-29-letters',
  password: 'recovery-updated-password-29-letters',
};

async function json(response: APIResponse, status = 200) {
  assert.equal(response.status(), status, new URL(response.url()).pathname);
  return response.json();
}

async function main() {
  const root = await mkdtemp(join(tmpdir(), 'guteli-forward-recovery-'));
  await mkdir(join(root, 'uploads'));
  const env = {
    PATH: process.env.PATH,
    NEXT_TELEMETRY_DISABLED: '1',
    DATABASE_URL: databaseUrl,
    BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: 'recovery-auth-synthetic-secret-at-least-32-bytes',
    RATE_LIMIT_SECRET: 'recovery-rate-synthetic-secret-at-least-32-bytes',
    RECEIPT_TOKEN_SECRET: 'recovery-receipt-synthetic-secret-at-least-32-bytes',
    TRUSTED_PROXY_HOPS: '1',
    UPLOADS_ROOT: join(root, 'uploads'),
    NEXT_PUBLIC_DEMO_MODE: 'true',
    PAYMENTS_ENABLED: 'false',
    WHATSAPP_NOTIFICATIONS_ENABLED: 'false',
    WHATSAPP_WEBHOOKS_ENABLED: 'false',
    EMAIL_NOTIFICATIONS_ENABLED: 'false',
    EMAIL_PROVIDER_READY: 'false',
    EMAIL_SETTINGS_TEST_ENABLED: 'false',
    EMAIL_TEST_CONFIRMED: 'false',
  };
  const api = await request.newContext({
    baseURL: origin,
    ignoreHTTPSErrors: true,
    extraHTTPHeaders: {
      origin,
      'x-forwarded-for': '198.51.100.113',
    },
  });
  let server: ChildProcess | undefined;
  async function stop() {
    if (!server || server.exitCode !== null || server.signalCode !== null)
      return;
    const exit = once(server, 'exit');
    server.kill('SIGTERM');
    await exit;
  }
  async function start(artifact: string, commerce: boolean) {
    await stop();
    server = spawn(
      process.execPath,
      [resolve('tests/support/production-tls-server.mjs')],
      {
        stdio: 'inherit',
        env: {
          ...env,
          NODE_ENV: 'production',
          GUTELI_PRODUCTION_APP_PORT: '3218',
          GUTELI_PRODUCTION_TLS_PORT: '3217',
          GUTELI_PRODUCTION_ARTIFACT: artifact,
          GUTELI_PRODUCTION_SHARED_UPLOADS_ROOT: env.UPLOADS_ROOT,
          COMMERCIAL_ORDERS_ENABLED: String(commerce),
        },
      },
    );
    for (let attempt = 0; attempt < 80; attempt++) {
      if (server.exitCode !== null) throw new Error('Recovery server exited');
      try {
        if ((await api.get('/health', { timeout: 1500 })).ok()) return;
      } catch {
        // Server startup is asynchronous.
      }
      await delay(150);
    }
    throw new Error('Recovery server did not start');
  }
  const sql = (query: string, values?: unknown[]) => pool.query(query, values);
  const history = async () =>
    (
      await sql(
        'SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id',
      )
    ).rows;
  const revision = async (id: string) =>
    (
      await sql(
        `SELECT o.version, o.total_minor, s.current_revision_id
     FROM orders o JOIN order_pricing_state s ON s.order_id=o.id
     WHERE o.public_id=$1`,
        [id],
      )
    ).rows[0];
  const auth = (path: string, data: object) =>
    api.post('/api/auth/' + path, { data });
  try {
    assert.equal(
      (
        await sql(
          "SELECT count(*)::int AS total FROM pg_tables WHERE schemaname IN ('public','drizzle')",
        )
      ).rows[0].total,
      0,
    );
    const prefix = join(root, 'prefix');
    await mkdir(join(prefix, 'meta'), { recursive: true });
    const entries = journal.entries.slice(0, 17);
    await writeFile(
      join(prefix, 'meta', '_journal.json'),
      JSON.stringify({ ...journal, entries }),
    );
    for (const { tag } of entries)
      await copyFile(join('drizzle', tag + '.sql'), join(prefix, tag + '.sql'));
    const database = drizzle(pool);
    await migrate(database, { migrationsFolder: prefix });
    const legacy = await history();
    assert.equal(legacy.length, 17);
    await sql(
      `INSERT INTO orders
      (public_id, customer_name, phone, fulfillment, requested_date, payment_status, payment_method,
       subtotal_minor, shipping_minor, total_minor, receipt_token_hash)
      VALUES ('GUT-26-RECOVERY', 'Cliente histórico sintético', '55550101', 'PICKUP',
       '2099-12-31', 'PAID', 'BANK_TRANSFER', 1400, 0, 1400, $1)`,
      ['a'.repeat(64)],
    );
    await migrate(database, { migrationsFolder: 'drizzle' });
    const full = await history();
    assert.equal(full.length, 20);
    assert.deepEqual(full.slice(0, 17), legacy);

    Object.assign(process.env, env);
    const { provisionOwner } =
      await import('../../src/server/auth/provision-owner');
    try {
      assert.equal(
        await provisionOwner({
          email: fixture.email,
          name: 'OWNER sintético',
          password: fixture.initial,
        }),
        'created',
      );
    } finally {
      await (await import('../../src/server/db/client')).pool.end();
    }
    const category = (
      await sql(
        "INSERT INTO categories(name,slug) VALUES ('Fixture','fixture') RETURNING id",
      )
    ).rows[0].id;
    const product = (
      await sql(
        "INSERT INTO products(category_id,name,slug,price_minor) VALUES ($1,'Pan de prueba','pan-de-prueba',1400) RETURNING id",
        [category],
      )
    ).rows[0].id;

    await start(release, true);
    await json(await api.get('/readyz'));
    await json(
      await auth('sign-in/email', {
        email: fixture.email,
        password: fixture.initial,
      }),
    );
    await json(
      await auth('change-password', {
        currentPassword: fixture.initial,
        newPassword: fixture.password,
      }),
    );
    const { totpURI } = await json(
      await auth('two-factor/enable', {
        method: 'totp',
        password: fixture.password,
      }),
    );
    const secret = new TextDecoder().decode(
      base32.decode(new URL(totpURI).searchParams.get('secret')!),
    );
    const code = async () => ({ code: await createOTP(secret).totp() });
    await json(await auth('two-factor/verify-totp', await code()));
    const orderPath = '/api/admin/orders/';
    await json(await api.get(orderPath + 'GUT-26-RECOVERY'));
    const { order } = await json(
      await api.post('/api/orders', {
        headers: { 'idempotency-key': randomUUID() },
        data: {
          customerName: 'Cliente sintético',
          phone: '55550102',
          fulfillment: 'pickup',
          paymentMethod: 'BANK_TRANSFER',
          requestedDate: '2099-12-31',
          items: [{ productId: product, quantity: 2 }],
        },
      }),
      201,
    );
    const id = order.publicId;
    const { current_revision_id, total_minor } = await revision(id);
    await json(
      await api.post('/api/checkout-review', {
        headers: { 'x-order-receipt': order.receiptToken },
        data: { publicId: id, revisionId: current_revision_id },
      }),
    );
    await json(
      await api.patch(orderPath + id + '/status', {
        data: {
          status: 'CONFIRMED',
          expectedVersion: (await revision(id)).version,
        },
      }),
    );
    const payment = {
      kind: 'VERIFIED',
      amountMinor: total_minor,
      currency: 'GTQ',
      paymentMethod: 'BANK_TRANSFER',
      expectedVersion: (await revision(id)).version,
      revisionId: current_revision_id,
      idempotencyKey: randomUUID(),
      confirmation: true,
      evidence: 'BANK_FUNDS_RECEIVED',
    };
    const pay = () =>
      api.post(orderPath + id + '/payment-verification', { data: payment });
    assert.equal((await json(await pay())).order.paymentStatus, 'PAID');
    const fingerprint = async () =>
      createHash('sha256')
        .update(
          JSON.stringify(
            (await sql('SELECT * FROM order_payment_events ORDER BY id')).rows,
          ),
        )
        .digest('hex');
    const before = await fingerprint();

    // Cut over at the same origin with the same database, storage root and session.
    await start(recovery, false);
    await json(await api.get('/readyz'));
    await json(await api.get('/api/products'));
    await json(await api.get(orderPath + id));
    await json(await api.get(orderPath + 'GUT-26-RECOVERY'));
    assert.equal((await json(await pay())).order.paymentStatus, 'PAID');
    assert.equal((await api.post('/api/orders', { data: {} })).status(), 403);
    assert.equal(
      (
        await sql(
          "SELECT payment_status FROM orders WHERE public_id='GUT-26-RECOVERY'",
        )
      ).rows[0].payment_status,
      'PAID',
    );
    assert.equal(await fingerprint(), before);
    assert.equal(
      (await sql('SELECT count(*)::int AS total FROM order_payment_events'))
        .rows[0].total,
      1,
    );
    assert.deepEqual(await history(), full);
    console.log(
      'FORWARD_RECOVERY_VERIFIED 17→20 · session/MFA · catalog · orders · financial evidence · demo',
    );
  } finally {
    await stop();
    await api.dispose();
    await pool.end();
  }
}

void main().catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
