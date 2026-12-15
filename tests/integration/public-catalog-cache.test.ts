import { createHmac } from 'node:crypto';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

const { invalidate } = vi.hoisted(() => {
  process.env.BETTER_AUTH_SECRET =
    'test-public-cache-auth-secret-at-least-32-bytes';
  process.env.BETTER_AUTH_URL = 'http://localhost:3000';
  process.env.RATE_LIMIT_SECRET =
    'test-public-cache-rate-secret-at-least-32-bytes';
  process.env.TRUSTED_PROXY_HOPS = '1';
  process.env.UPLOADS_ROOT = '/private/tmp/guteli-public-cache-uploads';
  return { invalidate: vi.fn() };
});
vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  Object.defineProperty(globalThis, 'AsyncLocalStorage', {
    value: AsyncLocalStorage,
    configurable: true,
  });
});
vi.mock('server-only', () => ({}));
vi.mock('next/cache', async (original) => ({
  ...(await original<typeof import('next/cache')>()),
  revalidateTag: invalidate,
}));

import { eq } from 'drizzle-orm';
import { addCalendarDays, getMinimumOrderDate } from '@/lib/date';
import { POST as createCategory } from '@/app/api/admin/categories/route';
import { PATCH as patchCategory } from '@/app/api/admin/categories/[id]/route';
import { POST as createProduct } from '@/app/api/admin/products/route';
import { PATCH as patchProduct } from '@/app/api/admin/products/[id]/route';
import { POST as createPromotion } from '@/app/api/admin/promotions/route';
import { GET as liveCatalog } from '@/app/api/products/route';
import { createPostOrderHandler } from '@/app/api/orders/route';
import { auth } from '@/server/auth/auth';
import { orderItems, products, session, user } from '@/server/db/schema';
import { getPublicCatalog } from '@/server/products/list-public-products';
import { requireTestDatabaseUrl } from '@/test/database-url';

const databaseUrl = requireTestDatabaseUrl(
  process.env.DATABASE_URL_TEST,
  'public catalog cache integration',
);
const pool = new Pool({ connectionString: databaseUrl });
const db = drizzle({ client: pool });
type Entry = { kind: string; data: { body: string } };
let entries: Map<string, Entry>;
let owner: Headers;

async function resetDatabase() {
  await pool.query('DROP SCHEMA public CASCADE');
  await pool.query('DROP SCHEMA IF EXISTS drizzle CASCADE');
  await pool.query('CREATE SCHEMA public');
  await migrate(db, { migrationsFolder: join(process.cwd(), 'drizzle') });
}

async function ownerHeaders() {
  const [actor] = await db
    .insert(user)
    .values({
      email: 'cache-owner@example.test',
      name: 'Cache test owner',
      emailVerified: true,
      role: 'OWNER',
      active: true,
      twoFactorEnabled: true,
      mustChangePassword: false,
    })
    .returning();
  const context = await auth.$context;
  const created = await context.internalAdapter.createSession(actor.id);
  if (!created) throw new Error('Test session was not created');
  await db
    .update(session)
    .set({ mfaVerifiedAt: new Date() })
    .where(eq(session.id, created.id));
  const signed = encodeURIComponent(
    `${created.token}.${createHmac('sha256', process.env.BETTER_AUTH_SECRET!).update(created.token).digest('base64')}`,
  );
  return new Headers({
    cookie: `${context.authCookies.sessionToken.name}=${signed}`,
    origin: 'http://localhost:3000',
    'x-forwarded-for': '198.51.100.44',
  });
}

function request(path: string, body: unknown, method = 'POST') {
  const headers = new Headers(owner);
  headers.set('content-type', 'application/json');
  return new Request(`http://localhost:3000${path}`, {
    method,
    headers,
    body: JSON.stringify(body),
  });
}
function productInput(categoryId: string) {
  return {
    categoryId,
    name: 'Pan de prueba',
    slug: 'pan-prueba',
    description: '',
    saleUnit: 'unidad',
    sku: null,
    priceMinor: 1000,
    stockQuantity: 1,
    active: true,
    featured: false,
    sortOrder: 0,
  };
}
async function category() {
  const response = await createCategory(
    request('/api/admin/categories', {
      name: 'Panes',
      slug: 'panes',
      active: true,
      sortOrder: 0,
    }),
  );
  expect(response.status).toBe(201);
  return (await response.json()).category as { id: string; version: number };
}
async function product(categoryId: string) {
  const response = await createProduct(
    request('/api/admin/products', productInput(categoryId)),
  );
  expect(response.status).toBe(201);
  return (await response.json()).product as { id: string; version: number };
}
function currentProduct(catalog: Awaited<ReturnType<typeof getPublicCatalog>>) {
  return catalog.categories.flatMap((value) => value.products)[0];
}

beforeEach(async () => {
  await resetDatabase();
  owner = await ownerHeaders();
  entries = new Map();
  invalidate.mockReset().mockImplementation(() => {
    entries.clear();
  });
  vi.stubGlobal('__incrementalCache', {
    isOnDemandRevalidate: false,
    generateSimpleCacheKey: async (key: string) => key,
    get: async (key: string) =>
      entries.has(key) ? { value: entries.get(key), isStale: false } : null,
    set: async (key: string, value: Entry) => {
      entries.set(key, value);
    },
  });
});
afterEach(() => vi.unstubAllGlobals());
afterAll(() => pool.end());

describe('public cached catalog mutation boundaries', () => {
  it('refreshes cached public products, prices, promotions and category visibility after committed owner changes', async () => {
    expect(await getPublicCatalog()).toEqual({ categories: [] });
    const group = await category();
    const item = await product(group.id);
    expect(currentProduct(await getPublicCatalog())?.priceMinor).toBe(1000);
    const patched = await patchProduct(
      request(
        `/api/admin/products/${item.id}`,
        {
          ...productInput(group.id),
          priceMinor: 1200,
          expectedVersion: item.version,
        },
        'PATCH',
      ),
      { params: Promise.resolve({ id: item.id }) },
    );
    expect(patched.status).toBe(200);
    expect(currentProduct(await getPublicCatalog())?.priceMinor).toBe(1200);
    const offer = await createPromotion(
      request('/api/admin/promotions', {
        name: 'Oferta de prueba',
        scope: 'CATALOG',
        productIds: [],
        discountPercent: 25,
        startsAtLocal: '2026-01-01T00:00',
        endsAtLocal: '2027-01-01T00:00',
        enabled: true,
      }),
    );
    expect(offer.status).toBe(201);
    expect(currentProduct(await getPublicCatalog())?.priceMinor).toBe(900);
    const hidden = await patchCategory(
      request(
        `/api/admin/categories/${group.id}`,
        {
          name: 'Panes',
          slug: 'panes',
          active: false,
          sortOrder: 0,
          expectedVersion: group.version,
          confirmAffectedProducts: true,
        },
        'PATCH',
      ),
      { params: Promise.resolve({ id: group.id }) },
    );
    expect(hidden.status).toBe(200);
    expect(await getPublicCatalog()).toEqual({ categories: [] });
  });

  it('preserves the cached value after a rejected stale owner mutation', async () => {
    const group = await category();
    const item = await product(group.id);
    const cached = await getPublicCatalog();
    invalidate.mockClear();
    const rejected = await patchProduct(
      request(
        `/api/admin/products/${item.id}`,
        {
          ...productInput(group.id),
          priceMinor: 900,
          expectedVersion: item.version + 1,
        },
        'PATCH',
      ),
      { params: Promise.resolve({ id: item.id }) },
    );
    expect(rejected.status).toBe(409);
    expect(await getPublicCatalog()).toEqual(cached);
    expect(invalidate).not.toHaveBeenCalled();
    expect(
      (await db.select({ price: products.priceMinor }).from(products))[0]
        ?.price,
    ).toBe(1000);
  });

  it('keeps a committed save successful when tag invalidation fails and bounds stale fallback to 30 seconds', async () => {
    const group = await category();
    expect(await getPublicCatalog()).toEqual({ categories: [] });
    const signal = vi.spyOn(console, 'warn').mockImplementation(() => {});
    invalidate.mockImplementation(() => {
      throw new Error('synthetic-cache-secret-must-not-be-logged');
    });
    await product(group.id);
    expect(await db.select({ id: products.id }).from(products)).toHaveLength(1);
    expect(await getPublicCatalog()).toEqual({ categories: [] });
    const live = await liveCatalog(
      new Request('http://localhost:3000/api/products'),
    );
    expect(live.status).toBe(200);
    expect((await live.json()).categories[0].products).toHaveLength(1);
    expect(live.headers.get('cache-control')).toBe('no-store');
    const later = Date.now() + 30_000;
    vi.spyOn(Date, 'now').mockReturnValue(later);
    expect(currentProduct(await getPublicCatalog())?.name).toBe(
      'Pan de prueba',
    );
    expect(
      signal.mock.calls.map((call) => call.join(' ')).join('\n'),
    ).toContain('PUBLIC_CATALOG_INVALIDATION_FAILED');
    expect(
      signal.mock.calls.map((call) => call.join(' ')).join('\n'),
    ).not.toContain('synthetic-cache-secret');
  });

  it('invalidates displayed stock after a new order while checkout prices are loaded freshly rather than from SSR cache', async () => {
    const group = await category();
    const item = await product(group.id);
    expect(currentProduct(await getPublicCatalog())).toMatchObject({
      priceMinor: 1000,
      stockAvailable: true,
    });
    await db
      .update(products)
      .set({ priceMinor: 1200 })
      .where(eq(products.id, item.id));
    const clock = new Date();
    const post = createPostOrderHandler({
      database: db,
      now: () => clock,
      getDirectClientAddress: () => '203.0.113.25',
      getOrderSecuritySettings: () => ({
        rateLimitSecret: 'test-rate-limit-secret-at-least-32-characters',
        receiptTokenSecret: 'test-receipt-token-secret-at-least-32-characters',
        trustedProxyHops: 0,
      }),
    });
    invalidate.mockClear();
    const create = () =>
      post(
        new Request('http://localhost:3000/api/orders', {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'idempotency-key': '11111111-1111-4111-8111-111111111111',
          },
          body: JSON.stringify({
            customerName: 'Cliente sintético',
            phone: '+502 5555-5555',
            fulfillment: 'delivery',
            deliveryLocation: 'Zona 10, dirección de pruebas',
            paymentMethod: 'BANK_TRANSFER',
            requestedDate: addCalendarDays(getMinimumOrderDate(clock), 1),
            items: [{ productId: item.id, quantity: 1 }],
          }),
        }),
      );
    expect((await create()).status).toBe(201);
    expect(
      (
        await db.select({ price: orderItems.unitPriceMinor }).from(orderItems)
      )[0]?.price,
    ).toBe(1200);
    expect(currentProduct(await getPublicCatalog())?.stockAvailable).toBe(
      false,
    );
    expect(invalidate).toHaveBeenCalledTimes(1);
    expect((await create()).status).toBe(200);
    expect(invalidate).toHaveBeenCalledTimes(1);
  });
});
