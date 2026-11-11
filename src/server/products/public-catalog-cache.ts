import 'server-only';

import { createHash } from 'node:crypto';
import { revalidateTag, unstable_cache } from 'next/cache';

import { logOperationalEvent } from '@/server/observability/safe-log';
import type { PublicCatalogDto } from './types';

export const PUBLIC_CATALOG_TAG = 'public-catalog-v1';
const MAX_SNAPSHOT_AGE_MS = 30_000;

class PublicCatalogUnavailableError extends Error {
  constructor() {
    super('Public catalog unavailable');
    this.name = 'PublicCatalogUnavailableError';
  }
}

type Snapshot = Readonly<{ catalog: PublicCatalogDto; loadedAt: number }>;

function snapshotIsCurrent(snapshot: Snapshot) {
  const now = Date.now();
  const age = now - snapshot.loadedAt;
  if (!Number.isFinite(age) || age < 0 || age >= MAX_SNAPSHOT_AGE_MS)
    return false;
  return snapshot.catalog.categories.every((category) =>
    category.products.every((product) => {
      if (!product.pricingValidUntil) return true;
      const boundary = Date.parse(product.pricingValidUntil);
      return Number.isFinite(boundary) && boundary > now;
    }),
  );
}

/** Only the public DTO enters the persistent cache; no request state is read. */
export function createPublicCatalogReader(
  load: () => Promise<PublicCatalogDto>,
) {
  const runtimeKey = createHash('sha256')
    .update(
      [
        process.env.DATABASE_URL ?? '',
        process.env.STORAGE_PROVIDER ?? '',
        process.env.UPLOADS_ROOT ?? '',
        process.env.DEPLOYMENT_PLATFORM ?? '',
        process.env.CONTEXT ?? '',
      ].join('\u0000'),
    )
    .digest('hex');
  const fresh = async (): Promise<Snapshot> => {
    try {
      const catalog = await load();
      return { catalog, loadedAt: Date.now() };
    } catch {
      // Next may log background revalidation errors. Never give it a SQL error,
      // connection string, parameters, or the original error as a cause.
      throw new PublicCatalogUnavailableError();
    }
  };
  // This app retains Next's previous caching model (dynamic CSP nonce); enabling
  // Cache Components/use cache would require a separate layout migration.
  const persisted = unstable_cache(fresh, [PUBLIC_CATALOG_TAG, runtimeKey], {
    revalidate: 30,
    tags: [PUBLIC_CATALOG_TAG],
  });
  return async (): Promise<PublicCatalogDto> => {
    let snapshot: Snapshot;
    try {
      snapshot = await persisted();
    } catch (error) {
      if (error instanceof PublicCatalogUnavailableError) throw error;
      logOperationalEvent('PUBLIC_CATALOG_CACHE_UNAVAILABLE');
      return (await fresh()).catalog;
    }
    // Enforce an independent ceiling even when the backing cache is stale or
    // unavailable, including a scheduled promotion starting/ending mid-window.
    return snapshotIsCurrent(snapshot)
      ? snapshot.catalog
      : (await fresh()).catalog;
  };
}

/** Called after commit. A cache failure must never disguise a saved mutation. */
export function invalidatePublicCatalog(): boolean {
  try {
    revalidateTag(PUBLIC_CATALOG_TAG, { expire: 0 });
    return true;
  } catch {
    logOperationalEvent('PUBLIC_CATALOG_INVALIDATION_FAILED');
    return false;
  }
}
