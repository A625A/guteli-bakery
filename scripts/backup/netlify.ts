import { getDeployStore, getStore } from '@netlify/blobs';
import type { BlobAdapter, StoreIdentity } from './core';

function open(identity: StoreIdentity, token: string): BlobAdapter {
  if (
    !identity.siteId ||
    !identity.storeName ||
    !token ||
    (identity.scope === 'deploy' && !identity.deployId)
  )
    throw new Error('EXPLICIT_BLOBS_SOURCE_REQUIRED');
  const options = {
    siteID: identity.siteId,
    token,
    name: identity.storeName,
    consistency: 'strong' as const,
    region: 'us-east-2' as const,
    fetch: ((input, init) =>
      fetch(input, {
        ...init,
        signal: AbortSignal.any([
          AbortSignal.timeout(10_000),
          ...(init?.signal ? [init.signal] : []),
        ]),
      })) as typeof fetch,
  };
  const store =
    identity.scope === 'deploy'
      ? getDeployStore({ ...options, deployID: identity.deployId })
      : getStore(options);
  return {
    async list() {
      const entries: { key: string; etag?: string }[] = [];
      for await (const page of store.list({ paginate: true })) {
        entries.push(...page.blobs);
        if (entries.length > 100_000) throw new Error('TOO_MANY_OBJECTS');
      }
      return entries;
    },
    async get(key) {
      return await store.getWithMetadata(key, {
        type: 'stream',
        consistency: 'strong',
      });
    },
    async putIfMissing(key, bytes, metadata) {
      return (
        await store.set(key, Uint8Array.from(bytes).buffer, {
          onlyIfNew: true,
          metadata,
        })
      ).modified;
    },
  };
}
export function netlifySource(
  identity: StoreIdentity,
  token: string,
): Pick<BlobAdapter, 'list' | 'get'> {
  const { list, get } = open(identity, token);
  return { list, get };
}
export function netlifyIsolatedDestination(
  identity: StoreIdentity,
  token: string,
): BlobAdapter {
  if (!/^guteli-restore-[a-z0-9-]+$/.test(identity.storeName))
    throw new Error('ISOLATED_BLOBS_DESTINATION_REQUIRED');
  return open(identity, token);
}
