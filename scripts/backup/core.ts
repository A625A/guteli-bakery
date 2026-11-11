import {
  createCipheriv,
  createDecipheriv,
  createHash,
  randomBytes,
  randomUUID,
} from 'node:crypto';
import { constants, createReadStream, createWriteStream } from 'node:fs';
import {
  open,
  lstat,
  mkdtemp,
  mkdir,
  readFile,
  writeFile,
  link,
  unlink,
  rm,
  realpath,
} from 'node:fs/promises';
import { dirname, isAbsolute, join, parse } from 'node:path';
import { tmpdir } from 'node:os';
import { pipeline } from 'node:stream/promises';
import { validateStorageKey } from '../../src/server/storage/key';

export type DatabaseState = {
  tables: { schema: string; name: string; rows: number; sha256: string }[];
  imageKeys: string[];
  migrations: Record<string, unknown>[];
};
export type BlobAdapter = {
  list(): Promise<{ key: string; etag?: string }[]>;
  get(key: string): Promise<{
    data: ReadableStream<Uint8Array>;
    metadata: Record<string, unknown>;
    etag?: string;
  } | null>;
  putIfMissing(
    key: string,
    bytes: Uint8Array,
    metadata: Record<string, unknown>,
  ): Promise<boolean>;
};
export type StoreIdentity = {
  siteId: string;
  storeName: string;
  scope: 'site' | 'deploy';
  deployId?: string;
};
export type SourceDatabase = {
  withSnapshot<T>(
    task: (snapshot: {
      signal?: AbortSignal;
      describe(): Promise<DatabaseState>;
      dumpTo(path: string): Promise<void>;
    }) => Promise<T>,
  ): Promise<T>;
};
export type TargetDatabase = {
  assertEmpty(): Promise<void>;
  restoreDump(path: string): Promise<void>;
  describe(): Promise<DatabaseState>;
};
type ArchiveInput = { archivePath: string; keyFile: string };
type BackupInput = ArchiveInput & {
  database: SourceDatabase;
  blobs: Pick<BlobAdapter, 'list' | 'get'>;
  source: StoreIdentity;
};
type RestoreInput = ArchiveInput & {
  database: TargetDatabase;
  blobs: BlobAdapter;
  destination: StoreIdentity;
  mode?: string;
};
type FileRecord = { file: string; bytes: number; sha256: string };
export type BackupManifest = {
  format: 1;
  createdAt: string;
  source: StoreIdentity;
  database: DatabaseState;
  dump: FileRecord;
  objects: (FileRecord & {
    key: string;
    metadata: Record<string, unknown>;
    etag?: string;
  })[];
};
const MAGIC = Buffer.from('GUTELI-BACKUP-GCM-1\n');
const MAX_IMAGE_BYTES = 8 * 1024 * 1024;
const MAX_MANIFEST_BYTES = 16 * 1024 * 1024;
const digest = (bytes: Uint8Array | string) =>
  createHash('sha256').update(bytes).digest('hex');
function need(condition: unknown, code: string): asserts condition {
  if (!condition) throw new Error(code);
}

async function noSymlinkPath(path: string) {
  need(isAbsolute(path), 'ABSOLUTE_PATH_REQUIRED');
  need(
    !path.split('/').some((part) => part === '.' || part === '..'),
    'PATH_TRAVERSAL_REJECTED',
  );
  let current = parse(path).root;
  for (const part of path.slice(current.length).split('/').filter(Boolean)) {
    current = join(current, part);
    const status = await lstat(current).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code === 'ENOENT') return null;
        throw error;
      },
    );
    need(!status?.isSymbolicLink(), 'SYMLINK_PATH_REJECTED');
  }
}
async function privateKey(path: string) {
  await noSymlinkPath(path);
  const file = await open(path, constants.O_RDONLY | constants.O_NOFOLLOW);
  try {
    const status = await file.stat();
    need(
      status.isFile() &&
        status.nlink === 1 &&
        (status.mode & 0o077) === 0 &&
        status.size === 32,
      'PRIVATE_KEY_REQUIRED',
    );
    return await file.readFile();
  } finally {
    await file.close();
  }
}
export async function generateBackupKey(path: string): Promise<void> {
  await noSymlinkPath(path);
  const file = await open(
    path,
    constants.O_WRONLY |
      constants.O_CREAT |
      constants.O_EXCL |
      constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await file.writeFile(randomBytes(32));
    await file.sync();
  } finally {
    await file.close();
  }
}
async function fileRecord(path: string, file: string): Promise<FileRecord> {
  const hash = createHash('sha256');
  let bytes = 0;
  for await (const chunk of createReadStream(path)) {
    bytes += chunk.length;
    hash.update(chunk);
  }
  return { file, bytes, sha256: hash.digest('hex') };
}
function listIdentity(entries: { key: string; etag?: string }[]) {
  need(entries.length <= 100_000, 'TOO_MANY_OBJECTS');
  const sorted = entries
    .map((entry) => ({
      key: validateStorageKey(entry.key),
      etag: entry.etag ?? '',
    }))
    .sort((a, b) => a.key.localeCompare(b.key));
  need(
    new Set(sorted.map((entry) => entry.key)).size === sorted.length,
    'DUPLICATE_OBJECT_KEY',
  );
  return sorted;
}
function checkManifest(value: unknown): asserts value is BackupManifest {
  need(Boolean(value && typeof value === 'object'), 'INVALID_MANIFEST');
  const m = value as BackupManifest;
  need(
    m.format === 1 &&
      Array.isArray(m.objects) &&
      m.objects.length <= 100_000 &&
      m.database &&
      Array.isArray(m.database.tables) &&
      Array.isArray(m.database.imageKeys) &&
      Array.isArray(m.database.migrations),
    'INVALID_MANIFEST',
  );
  need(m.dump?.file === 'database.dump', 'INVALID_DUMP');
  const records = [m.dump, ...m.objects];
  for (const record of records) {
    need(
      Number.isSafeInteger(record.bytes) &&
        record.bytes > 0 &&
        /^[a-f0-9]{64}$/.test(record.sha256),
      'INVALID_FILE_RECORD',
    );
  }
  for (const object of m.objects) {
    validateStorageKey(object.key);
    need(
      object.file === `blobs/${digest(object.key)}` &&
        object.bytes <= MAX_IMAGE_BYTES &&
        object.metadata &&
        typeof object.metadata === 'object',
      'INVALID_OBJECT_RECORD',
    );
  }
  need(
    new Set(records.map((record) => record.file)).size === records.length,
    'DUPLICATE_ARCHIVE_FILE',
  );
  need(
    new Set(m.objects.map((object) => object.key)).size === m.objects.length,
    'DUPLICATE_OBJECT_KEY',
  );
  const keys = new Set(m.objects.map((object) => object.key));
  for (const key of m.database.imageKeys)
    need(keys.has(validateStorageKey(key)), 'IMAGE_REFERENCE_MISSING');
}
async function pack(folder: string, manifest: BackupManifest) {
  const output = await open(join(folder, 'bundle'), 'wx', 0o600);
  try {
    for (const name of [
      'manifest.json',
      manifest.dump.file,
      ...manifest.objects.map((object) => object.file),
    ]) {
      const info = await fileRecord(join(folder, name), name);
      const header = Buffer.from(
        JSON.stringify({ file: name, bytes: info.bytes }),
      );
      const length = Buffer.alloc(4);
      length.writeUInt32BE(header.length);
      await output.writeFile(length);
      await output.writeFile(header);
      for await (const chunk of createReadStream(join(folder, name)))
        await output.writeFile(chunk);
    }
    await output.sync();
  } finally {
    await output.close();
  }
}
async function seal(folder: string, archivePath: string, key: Buffer) {
  await noSymlinkPath(archivePath);
  const parent = dirname(archivePath);
  need((await lstat(parent)).isDirectory(), 'ARCHIVE_PARENT_REQUIRED');
  const temporary = join(parent, `.guteli-backup-${randomUUID()}`);
  const iv = randomBytes(12);
  const cipher = createCipheriv('aes-256-gcm', key, iv);
  cipher.setAAD(MAGIC);
  try {
    const output = createWriteStream(temporary, { flags: 'wx', mode: 0o600 });
    output.write(Buffer.concat([MAGIC, iv]));
    await pipeline(createReadStream(join(folder, 'bundle')), cipher, output);
    const file = await open(
      temporary,
      constants.O_APPEND | constants.O_WRONLY | constants.O_NOFOLLOW,
    );
    try {
      await file.writeFile(cipher.getAuthTag());
      await file.sync();
    } finally {
      await file.close();
    }
    // link refuses existing destinations and publishes the completed archive atomically.
    await link(temporary, archivePath);
  } finally {
    await unlink(temporary).catch(() => undefined);
  }
}
async function unpack(
  folder: string,
  archivePath: string,
  key: Buffer,
): Promise<BackupManifest> {
  await noSymlinkPath(archivePath);
  const archive = await open(
    archivePath,
    constants.O_RDONLY | constants.O_NOFOLLOW,
  );
  try {
    const status = await archive.stat();
    need(
      status.isFile() &&
        status.nlink === 1 &&
        (status.mode & 0o077) === 0 &&
        status.size > MAGIC.length + 28,
      'PRIVATE_ARCHIVE_REQUIRED',
    );
    const prefix = Buffer.alloc(MAGIC.length + 12);
    await archive.read(prefix, 0, prefix.length, 0);
    need(prefix.subarray(0, MAGIC.length).equals(MAGIC), 'INVALID_ARCHIVE');
    const tag = Buffer.alloc(16);
    await archive.read(tag, 0, 16, status.size - 16);
    const decipher = createDecipheriv(
      'aes-256-gcm',
      key,
      prefix.subarray(MAGIC.length),
    );
    decipher.setAAD(MAGIC);
    decipher.setAuthTag(tag);
    // Do not interpret any plaintext until GCM has authenticated the entire input.
    await pipeline(
      createReadStream(archivePath, {
        fd: archive.fd,
        autoClose: false,
        start: prefix.length,
        end: status.size - 17,
      }),
      decipher,
      createWriteStream(join(folder, 'bundle'), { flags: 'wx', mode: 0o600 }),
    );
  } finally {
    await archive.close();
  }
  const input = await open(join(folder, 'bundle'), 'r');
  let manifest: BackupManifest | undefined;
  try {
    const { size } = await input.stat();
    let position = 0;
    const seen = new Set<string>();
    while (position < size) {
      const length = Buffer.alloc(4);
      need(
        (await input.read(length, 0, 4, position)).bytesRead === 4,
        'TRUNCATED_ARCHIVE',
      );
      position += 4;
      const headerLength = length.readUInt32BE();
      need(
        headerLength > 0 &&
          headerLength <= 1024 &&
          position + headerLength <= size,
        'INVALID_ARCHIVE_HEADER',
      );
      const bytes = Buffer.alloc(headerLength);
      await input.read(bytes, 0, headerLength, position);
      position += headerLength;
      const record = JSON.parse(bytes.toString('utf8')) as {
        file: string;
        bytes: number;
      };
      need(
        record.file === 'manifest.json' ||
          record.file === 'database.dump' ||
          /^blobs\/[a-f0-9]{64}$/.test(record.file),
        'INVALID_ARCHIVE_PATH',
      );
      need(
        !seen.has(record.file) &&
          Number.isSafeInteger(record.bytes) &&
          record.bytes > 0 &&
          position + record.bytes <= size,
        'INVALID_ARCHIVE_RECORD',
      );
      need(
        manifest ||
          (record.file === 'manifest.json' &&
            record.bytes <= MAX_MANIFEST_BYTES),
        'MANIFEST_REQUIRED_FIRST',
      );
      if (record.file.startsWith('blobs/'))
        await mkdir(join(folder, 'blobs'), { mode: 0o700, recursive: true });
      await pipeline(
        createReadStream(join(folder, 'bundle'), {
          fd: input.fd,
          autoClose: false,
          start: position,
          end: position + record.bytes - 1,
        }),
        createWriteStream(join(folder, record.file), {
          flags: 'wx',
          mode: 0o600,
        }),
      );
      position += record.bytes;
      seen.add(record.file);
      if (!manifest) {
        const parsed: unknown = JSON.parse(
          await readFile(join(folder, 'manifest.json'), 'utf8'),
        );
        checkManifest(parsed);
        manifest = parsed;
      } else {
        const expected = [manifest.dump, ...manifest.objects].find(
          (entry) => entry.file === record.file,
        );
        need(
          expected &&
            JSON.stringify(
              await fileRecord(join(folder, record.file), record.file),
            ) ===
              JSON.stringify({
                file: expected.file,
                bytes: expected.bytes,
                sha256: expected.sha256,
              }),
          'CHECKSUM_MISMATCH',
        );
      }
    }
    need(
      manifest &&
        seen.size === manifest.objects.length + 2 &&
        seen.has('database.dump'),
      'INCOMPLETE_ARCHIVE',
    );
    return manifest;
  } finally {
    await input.close();
  }
}
async function inStaging<T>(task: (folder: string) => Promise<T>) {
  const folder = await mkdtemp(
    join(await realpath(tmpdir()), 'guteli-private-backup-'),
  );
  try {
    return await task(folder);
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
}
export async function createEncryptedBackup(
  input: BackupInput,
): Promise<BackupManifest> {
  const key = await privateKey(input.keyFile);
  return inStaging(async (folder) => {
    const manifest = await input.database.withSnapshot(async (snapshot) => {
      const database = await snapshot.describe();
      snapshot.signal?.throwIfAborted();
      await snapshot.dumpTo(join(folder, 'database.dump'));
      const listed = listIdentity(await input.blobs.list());
      const objects: BackupManifest['objects'] = [];
      await mkdir(join(folder, 'blobs'), { mode: 0o700 });
      for (const entry of listed) {
        snapshot.signal?.throwIfAborted();
        const object = await input.blobs.get(entry.key);
        need(
          object && (object.etag ?? '') === entry.etag,
          'OBJECT_CHANGED_DURING_BACKUP',
        );
        need(
          Buffer.byteLength(JSON.stringify(object.metadata)) <= 16 * 1024,
          'OBJECT_METADATA_TOO_LARGE',
        );
        const file = `blobs/${digest(entry.key)}`;
        const output = await open(join(folder, file), 'wx', 0o600);
        const reader = object.data.getReader();
        let size = 0;
        try {
          const abort = () => {
            void reader.cancel(new Error('BACKUP_TIMEOUT'));
          };
          snapshot.signal?.addEventListener('abort', abort, { once: true });
          try {
            for (;;) {
              snapshot.signal?.throwIfAborted();
              const part = await reader.read();
              snapshot.signal?.throwIfAborted();
              if (part.done) break;
              size += part.value.byteLength;
              need(size <= MAX_IMAGE_BYTES, 'OBJECT_TOO_LARGE');
              await output.writeFile(part.value);
            }
          } finally {
            snapshot.signal?.removeEventListener('abort', abort);
          }
          need(size > 0, 'EMPTY_OBJECT');
        } catch (error) {
          await reader.cancel().catch(() => undefined);
          throw error;
        } finally {
          reader.releaseLock();
          await output.close();
        }
        const record = await fileRecord(join(folder, file), file);
        const namedHash =
          /(?:^|\/)(?:sha256-)?([a-f0-9]{64})\.(?:jpe?g|png|webp)$/i.exec(
            entry.key,
          )?.[1];
        need(
          !namedHash || namedHash.toLowerCase() === record.sha256,
          'IMAGE_CONTENT_HASH_MISMATCH',
        );
        objects.push({
          ...record,
          key: entry.key,
          metadata: object.metadata,
          etag: object.etag,
        });
      }
      need(
        JSON.stringify(listed) ===
          JSON.stringify(listIdentity(await input.blobs.list())),
        'OBJECTS_CHANGED_DURING_BACKUP',
      );
      const result: BackupManifest = {
        format: 1,
        createdAt: new Date().toISOString(),
        source: input.source,
        database,
        dump: await fileRecord(join(folder, 'database.dump'), 'database.dump'),
        objects,
      };
      checkManifest(result);
      return result;
    });
    const metadata = JSON.stringify(manifest);
    need(
      Buffer.byteLength(metadata) <= MAX_MANIFEST_BYTES,
      'MANIFEST_TOO_LARGE',
    );
    await writeFile(join(folder, 'manifest.json'), metadata, {
      mode: 0o600,
      flag: 'wx',
    });
    await pack(folder, manifest);
    await seal(folder, input.archivePath, key);
    await verifyEncryptedBackup(input);
    return manifest;
  });
}
export async function verifyEncryptedBackup(
  input: ArchiveInput,
): Promise<BackupManifest> {
  const key = await privateKey(input.keyFile);
  return inStaging((folder) => unpack(folder, input.archivePath, key));
}
export async function restoreEncryptedBackup(
  input: RestoreInput,
): Promise<BackupManifest> {
  need(
    input.mode === 'ISOLATED_EMPTY_RESTORE' &&
      /^guteli-restore-[a-z0-9-]+$/.test(input.destination.storeName) &&
      Boolean(input.destination.siteId),
    'ISOLATED_RESTORE_REQUIRED',
  );
  const key = await privateKey(input.keyFile);
  return inStaging(async (folder) => {
    const manifest = await unpack(folder, input.archivePath, key);
    need(
      JSON.stringify(input.destination) !== JSON.stringify(manifest.source),
      'ISOLATED_RESTORE_REQUIRED',
    );
    await input.database.assertEmpty();
    need((await input.blobs.list()).length === 0, 'RESTORE_BLOBS_NOT_EMPTY');
    for (const object of manifest.objects) {
      need(
        await input.blobs.putIfMissing(
          object.key,
          await readFile(join(folder, object.file)),
          object.metadata,
        ),
        'RESTORE_OBJECT_ALREADY_EXISTS',
      );
    }
    // Recheck immediately before pg_restore; neither destination is ever cleaned.
    await input.database.assertEmpty();
    await input.database.restoreDump(join(folder, 'database.dump'));
    need(
      JSON.stringify(await input.database.describe()) ===
        JSON.stringify(manifest.database),
      'RESTORED_DATABASE_MISMATCH',
    );
    need(
      (await input.blobs.list()).length === manifest.objects.length,
      'RESTORED_BLOBS_MISMATCH',
    );
    for (const object of manifest.objects) {
      const restored = await input.blobs.get(object.key);
      need(
        restored &&
          JSON.stringify(restored.metadata) === JSON.stringify(object.metadata),
        'RESTORED_METADATA_MISMATCH',
      );
      const hash = createHash('sha256');
      let bytes = 0;
      const reader = restored.data.getReader();
      try {
        for (;;) {
          const part = await reader.read();
          if (part.done) break;
          bytes += part.value.length;
          need(bytes <= object.bytes, 'RESTORED_IMAGE_MISMATCH');
          hash.update(part.value);
        }
      } finally {
        await reader.cancel().catch(() => undefined);
        reader.releaseLock();
      }
      need(
        bytes === object.bytes && hash.digest('hex') === object.sha256,
        'RESTORED_IMAGE_MISMATCH',
      );
    }
    return manifest;
  });
}
