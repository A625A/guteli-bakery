import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';

vi.hoisted(async () => {
  const { AsyncLocalStorage } = await import('node:async_hooks');
  Object.defineProperty(globalThis, 'AsyncLocalStorage', {
    value: AsyncLocalStorage,
    configurable: true,
  });
});

vi.mock('server-only', () => ({}));
vi.mock('@/server/products/repository', () => ({
  findPublicProducts: vi.fn(),
}));
vi.mock('@/server/storage', () => ({ createObjectStorage: () => ({}) }));

import { getPublicCatalog } from '@/server/products/list-public-products';
import { findPublicProducts } from '@/server/products/repository';
import type { PublicProductDto } from '@/server/products/types';

const loadProducts = vi.mocked(findPublicProducts);
const now = new Date('2026-11-11T12:00:00.000Z');
const original: PublicProductDto = {
  id: '11111111-1111-4111-8111-111111111111',
  slug: 'pan-prueba',
  name: 'Pan de prueba',
  category: {
    id: '22222222-2222-4222-8222-222222222222',
    slug: 'panes',
    name: 'Panes',
  },
  priceMinor: 1000,
  originalPriceMinor: 1000,
  promotion: null,
  pricingValidUntil: null,
  pricedAt: now.toISOString(),
  saleUnit: 'unidad',
  stockAvailable: true,
  imageUrl: null,
};

type CacheValue = { kind: string; data: { body: string } };
let entries: Map<string, CacheValue>;

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(now);
  loadProducts.mockReset().mockResolvedValue([original]);
  entries = new Map();
  // Exercise Next's real unstable_cache with an isolated storage boundary. The
  // adapter deliberately reports entries fresh so the app's own age guard is tested.
  vi.stubGlobal('__incrementalCache', {
    isOnDemandRevalidate: false,
    generateSimpleCacheKey: async (key: string) => key,
    get: async (key: string) =>
      entries.has(key) ? { value: entries.get(key), isStale: false } : null,
    set: async (key: string, value: CacheValue) => {
      entries.set(key, value);
    },
  });
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

describe('public catalog cross-request reuse', () => {
  it('reuses the public DTO across independent calls instead of querying again', async () => {
    const first = await getPublicCatalog();
    loadProducts.mockResolvedValue([{ ...original, name: 'Nombre posterior' }]);
    const second = await getPublicCatalog();
    expect(second).toEqual(first);
    expect(second.categories[0]?.products[0]?.name).toBe('Pan de prueba');
    expect(loadProducts).toHaveBeenCalledTimes(1);
  });

  it('caches a legitimate empty catalog without fabricating products', async () => {
    loadProducts.mockResolvedValue([]);
    expect(await getPublicCatalog()).toEqual({ categories: [] });
    expect(await getPublicCatalog()).toEqual({ categories: [] });
    expect(loadProducts).toHaveBeenCalledTimes(1);
  });

  it('does not reuse a snapshot at its reported promotion boundary', async () => {
    loadProducts.mockResolvedValue([
      {
        ...original,
        priceMinor: 800,
        pricingValidUntil: '2026-11-11T12:00:05.000Z',
      },
    ]);
    expect(
      (await getPublicCatalog()).categories[0]?.products[0]?.priceMinor,
    ).toBe(800);
    loadProducts.mockResolvedValue([original]);
    vi.setSystemTime(new Date('2026-11-11T12:00:05.000Z'));
    expect(
      (await getPublicCatalog()).categories[0]?.products[0]?.priceMinor,
    ).toBe(1000);
    expect(loadProducts).toHaveBeenCalledTimes(2);
  });

  it('requires a fresh read once a snapshot is 30 seconds old even if cache storage reports it fresh', async () => {
    await getPublicCatalog();
    loadProducts.mockResolvedValue([{ ...original, stockAvailable: false }]);
    vi.setSystemTime(new Date('2026-11-11T12:00:30.000Z'));
    expect(
      (await getPublicCatalog()).categories[0]?.products[0]?.stockAvailable,
    ).toBe(false);
    expect(loadProducts).toHaveBeenCalledTimes(2);
  });

  it('does not turn database failure into an empty cached catalog and retries the next request', async () => {
    loadProducts.mockRejectedValueOnce(new Error('synthetic database failure'));
    await expect(getPublicCatalog()).rejects.toThrow();
    expect((await getPublicCatalog()).categories[0]?.products).toHaveLength(1);
    expect(loadProducts).toHaveBeenCalledTimes(2);
  });
});
