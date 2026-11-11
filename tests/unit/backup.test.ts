import { createHash, randomBytes } from 'node:crypto';
import {
  mkdtemp,
  readFile,
  writeFile,
  chmod,
  stat,
  symlink,
  rm,
  realpath,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { afterEach, describe, expect, it } from 'vitest';
import {
  createEncryptedBackup,
  restoreEncryptedBackup,
  verifyEncryptedBackup,
  generateBackupKey,
  type BlobAdapter,
  type DatabaseState,
} from '../../scripts/backup/core';

const directories: string[] = [];
afterEach(async () => {
  await Promise.all(
    directories
      .splice(0)
      .map((path) => rm(path, { recursive: true, force: true })),
  );
});
const image = Buffer.from('synthetic image bytes');
const imageKey = `products/sha256-${createHash('sha256').update(image).digest('hex')}.webp`;
const databaseState: DatabaseState = {
  tables: [
    {
      schema: 'public',
      name: 'product_images',
      rows: 1,
      sha256: 'a'.repeat(64),
    },
  ],
  imageKeys: [imageKey],
  migrations: [{ hash: 'synthetic-migration', created_at: '1' }],
};

export class MemoryBlobs implements BlobAdapter {
  values = new Map<
    string,
    { body: Buffer; metadata: Record<string, unknown> }
  >();
  writes = 0;
  async list() {
    return [...this.values].map(([key, value]) => ({
      key,
      etag: createHash('sha256').update(value.body).digest('hex'),
    }));
  }
  async get(key: string) {
    const value = this.values.get(key);
    return value
      ? {
          data: new ReadableStream<Uint8Array>({
            start(controller) {
              controller.enqueue(value.body);
              controller.close();
            },
          }),
          metadata: value.metadata,
          etag: createHash('sha256').update(value.body).digest('hex'),
        }
      : null;
  }
  async putIfMissing(
    key: string,
    bytes: Uint8Array,
    metadata: Record<string, unknown>,
  ) {
    this.writes++;
    if (this.values.has(key)) return false;
    this.values.set(key, { body: Buffer.from(bytes), metadata });
    return true;
  }
}
async function fixture() {
  const directory = await mkdtemp(
    join(await realpath(tmpdir()), 'guteli-backup-unit-'),
  );
  directories.push(directory);
  const keyFile = join(directory, 'key');
  await writeFile(keyFile, randomBytes(32), { mode: 0o600 });
  const archivePath = join(directory, 'backup.guteli');
  const blobs = new MemoryBlobs();
  blobs.values.set(imageKey, {
    body: image,
    metadata: { contentType: 'image/webp' },
  });
  const database = {
    async withSnapshot<T>(
      task: (snapshot: {
        describe(): Promise<DatabaseState>;
        dumpTo(path: string): Promise<void>;
      }) => Promise<T>,
    ) {
      return task({
        describe: async () => structuredClone(databaseState),
        dumpTo: async (path) =>
          writeFile(path, 'synthetic custom dump', { mode: 0o600 }),
      });
    },
  };
  return {
    directory,
    keyFile,
    archivePath,
    blobs,
    database,
    source: {
      siteId: 'synthetic-site',
      storeName: 'guteli-product-images',
      scope: 'site' as const,
    },
  };
}
function target() {
  let restored = false;
  return {
    get restored() {
      return restored;
    },
    async assertEmpty() {
      if (restored) throw new Error('RESTORE_DATABASE_NOT_EMPTY');
    },
    async restoreDump(path: string) {
      expect(await readFile(path, 'utf8')).toBe('synthetic custom dump');
      restored = true;
    },
    async describe() {
      return structuredClone(databaseState);
    },
  };
}
const destination = {
  siteId: 'isolated-site',
  storeName: 'guteli-restore-synthetic',
  scope: 'site' as const,
};

describe('independent encrypted backup', () => {
  it('creates a separate private key and rejects symlinked parent directories', async () => {
    const input = await fixture();
    const generated = join(input.directory, 'generated-key');
    await generateBackupKey(generated);
    expect((await readFile(generated)).length).toBe(32);
    expect((await stat(generated)).mode & 0o777).toBe(0o600);
    await expect(generateBackupKey(generated)).rejects.toThrow();
    const linked = join(input.directory, 'parent-link');
    await symlink(input.directory, linked);
    await expect(
      generateBackupKey(join(linked, 'outside-key')),
    ).rejects.toThrow('SYMLINK');
    await expect(stat(join(input.directory, 'outside-key'))).rejects.toThrow();
    await expect(
      generateBackupKey(`${input.directory}/../outside-key`),
    ).rejects.toThrow('TRAVERSAL');
  });
  it('round trips dump, exact keys, metadata and image bytes into empty isolated resources', async () => {
    const input = await fixture();
    const manifest = await createEncryptedBackup(input);
    expect(manifest.objects).toHaveLength(1);
    expect((await stat(input.archivePath)).mode & 0o777).toBe(0o600);
    expect((await readFile(input.archivePath)).includes(image)).toBe(false);
    expect((await verifyEncryptedBackup(input)).objects[0].key).toBe(imageKey);
    const restoredBlobs = new MemoryBlobs();
    const database = target();
    await restoreEncryptedBackup({
      ...input,
      database,
      blobs: restoredBlobs,
      destination,
      mode: 'ISOLATED_EMPTY_RESTORE',
    });
    expect(database.restored).toBe(true);
    expect(restoredBlobs.values.get(imageKey)).toEqual({
      body: image,
      metadata: { contentType: 'image/webp' },
    });
    await expect(
      restoreEncryptedBackup({
        ...input,
        database,
        blobs: restoredBlobs,
        destination,
        mode: 'ISOLATED_EMPTY_RESTORE',
      }),
    ).rejects.toThrow('NOT_EMPTY');
  });
  it('authenticates the complete archive before invoking any restore destination', async () => {
    const input = await fixture();
    await createEncryptedBackup(input);
    const bytes = await readFile(input.archivePath);
    bytes[Math.floor(bytes.length / 2)] ^= 1;
    await writeFile(input.archivePath, bytes);
    const database = target();
    const blobs = new MemoryBlobs();
    await expect(
      restoreEncryptedBackup({
        ...input,
        database,
        blobs,
        destination,
        mode: 'ISOLATED_EMPTY_RESTORE',
      }),
    ).rejects.toThrow();
    expect(database.restored).toBe(false);
    expect(blobs.writes).toBe(0);
  });
  it('refuses a backup with a database image reference missing from storage', async () => {
    const input = await fixture();
    input.blobs.values.clear();
    await expect(createEncryptedBackup(input)).rejects.toThrow(
      'IMAGE_REFERENCE_MISSING',
    );
    await expect(stat(input.archivePath)).rejects.toThrow();
  });
  it('rejects unsafe object keys without creating an archive', async () => {
    const input = await fixture();
    input.blobs.values.set('../outside', { body: image, metadata: {} });
    await expect(createEncryptedBackup(input)).rejects.toThrow(/key/i);
  });
  it('rejects observable source changes and content that disagrees with its hash key', async () => {
    const input = await fixture();
    const list = input.blobs.list.bind(input.blobs);
    let calls = 0;
    input.blobs.list = async () => {
      const entries = await list();
      return ++calls === 1
        ? entries
        : entries.map((entry) => ({ ...entry, etag: 'changed' }));
    };
    await expect(createEncryptedBackup(input)).rejects.toThrow(
      'OBJECTS_CHANGED',
    );
    expect(input.blobs.writes).toBe(0);
    await expect(stat(input.archivePath)).rejects.toThrow();
    input.blobs.list = list;
    input.blobs.values.set(imageKey, {
      body: Buffer.from('different bytes'),
      metadata: {},
    });
    await expect(createEncryptedBackup(input)).rejects.toThrow(
      'IMAGE_CONTENT_HASH_MISMATCH',
    );
  });
  it('cancels a stalled object stream when the snapshot deadline expires', async () => {
    const input = await fixture();
    const controller = new AbortController();
    let cancelled = false;
    const blobs = {
      list: input.blobs.list.bind(input.blobs),
      get: async (key: string) => ({
        etag: (await input.blobs.list()).find((entry) => entry.key === key)!
          .etag,
        metadata: {},
        data: new ReadableStream<Uint8Array>(
          {
            pull() {
              controller.abort(new Error('TEST_SNAPSHOT_TIMEOUT'));
            },
            cancel() {
              cancelled = true;
            },
          },
          { highWaterMark: 0 },
        ),
      }),
    };
    const database = {
      async withSnapshot<T>(
        task: (snapshot: {
          signal?: AbortSignal;
          describe(): Promise<DatabaseState>;
          dumpTo(path: string): Promise<void>;
        }) => Promise<T>,
      ) {
        return task({
          signal: controller.signal,
          describe: async () => structuredClone(databaseState),
          dumpTo: async (path) =>
            writeFile(path, 'synthetic custom dump', { mode: 0o600 }),
        });
      },
    };
    await expect(
      createEncryptedBackup({ ...input, blobs, database }),
    ).rejects.toThrow('TEST_SNAPSHOT_TIMEOUT');
    expect(cancelled).toBe(true);
    await expect(stat(input.archivePath)).rejects.toThrow();
  });
  it('never overwrites an archive, follows a key symlink, or accepts a world-readable key', async () => {
    const input = await fixture();
    await createEncryptedBackup(input);
    await expect(createEncryptedBackup(input)).rejects.toThrow();
    await chmod(input.keyFile, 0o644);
    await expect(verifyEncryptedBackup(input)).rejects.toThrow('PRIVATE_KEY');
    await chmod(input.keyFile, 0o600);
    const link = join(input.directory, 'key-link');
    await symlink(input.keyFile, link);
    await expect(
      verifyEncryptedBackup({ ...input, keyFile: link }),
    ).rejects.toThrow();
  });
  it('refuses absent explicit restore mode, production stores and occupied object destinations', async () => {
    const input = await fixture();
    await createEncryptedBackup(input);
    const database = target();
    const blobs = new MemoryBlobs();
    for (const options of [
      { mode: undefined, destination },
      { mode: 'ISOLATED_EMPTY_RESTORE', destination: input.source },
    ]) {
      await expect(
        restoreEncryptedBackup({ ...input, database, blobs, ...options }),
      ).rejects.toThrow('ISOLATED');
    }
    blobs.values.set('occupied', { body: image, metadata: {} });
    await expect(
      restoreEncryptedBackup({
        ...input,
        database,
        blobs,
        destination,
        mode: 'ISOLATED_EMPTY_RESTORE',
      }),
    ).rejects.toThrow('NOT_EMPTY');
    expect(database.restored).toBe(false);
    expect(blobs.writes).toBe(0);
  });
});
