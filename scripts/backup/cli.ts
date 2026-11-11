import {
  createEncryptedBackup,
  restoreEncryptedBackup,
  verifyEncryptedBackup,
  generateBackupKey,
  type StoreIdentity,
} from './core';
import { PostgresBackupDatabase } from './postgres';
import { netlifyIsolatedDestination, netlifySource } from './netlify';

async function main() {
  process.umask(0o077);
  const [action, ...args] = process.argv.slice(2);
  const values = new Map<string, string>();
  for (let index = 0; index < args.length; index += 2) {
    if (
      !args[index].startsWith('--') ||
      !args[index + 1] ||
      values.has(args[index])
    )
      throw new Error('INVALID_ARGUMENTS');
    values.set(args[index], args[index + 1]);
  }
  const required = (name: string) => {
    const value = values.get(name);
    if (!value)
      throw new Error(
        `REQUIRED_${name.slice(2).replaceAll('-', '_').toUpperCase()}`,
      );
    return value;
  };
  const keyFile = required('--key-file');
  if (action === 'keygen') {
    await generateBackupKey(keyFile);
    console.log('BACKUP_KEY_CREATED_KEEP_SEPARATE');
    return;
  }
  const input = { archivePath: required('--archive'), keyFile };
  if (action === 'verify') {
    const manifest = await verifyEncryptedBackup(input);
    console.log(
      JSON.stringify({
        result: 'AUTHENTICATED_ARCHIVE_OK',
        format: manifest.format,
        tables: manifest.database.tables.length,
        objects: manifest.objects.length,
      }),
    );
    return;
  }
  const timeoutMs = Number(values.get('--timeout-seconds') ?? '120') * 1000;
  if (!Number.isInteger(timeoutMs) || timeoutMs < 1000 || timeoutMs > 900_000)
    throw new Error('INVALID_TIMEOUT');
  const databaseOptions = { binDirectory: required('--pg-bin'), timeoutMs };
  const identity = (kind: 'source' | 'destination'): StoreIdentity => {
    const scope = required(`--${kind}-scope`);
    if (!['site', 'deploy'].includes(scope))
      throw new Error('EXPLICIT_STORE_SCOPE_REQUIRED');
    return {
      siteId: required(`--${kind}-site-id`),
      storeName: required(`--${kind}-store`),
      scope: scope as StoreIdentity['scope'],
      ...(scope === 'deploy'
        ? { deployId: required(`--${kind}-deploy-id`) }
        : {}),
    };
  };
  const token = process.env.NETLIFY_BACKUP_TOKEN;
  if (!token) throw new Error('NETLIFY_BACKUP_TOKEN_REQUIRED');
  if (action === 'backup') {
    const source = identity('source');
    const url = process.env.GUTELI_BACKUP_DATABASE_URL;
    if (!url) throw new Error('EXPLICIT_SOURCE_DATABASE_REQUIRED');
    const manifest = await createEncryptedBackup({
      ...input,
      source,
      database: new PostgresBackupDatabase(url, databaseOptions),
      blobs: netlifySource(source, token),
    });
    console.log(
      JSON.stringify({
        result: 'ENCRYPTED_BACKUP_VERIFIED',
        tables: manifest.database.tables.length,
        objects: manifest.objects.length,
      }),
    );
    return;
  }
  if (action === 'restore') {
    const destination = identity('destination');
    const url = process.env.GUTELI_RESTORE_DATABASE_URL;
    if (!url) throw new Error('EXPLICIT_RESTORE_DATABASE_REQUIRED');
    await restoreEncryptedBackup({
      ...input,
      destination,
      database: new PostgresBackupDatabase(url, databaseOptions),
      blobs: netlifyIsolatedDestination(destination, token),
      mode: required('--mode'),
    });
    console.log('ISOLATED_RESTORE_AND_COMPARISON_OK');
    return;
  }
  throw new Error('ACTION_MUST_BE_keygen_backup_verify_restore');
}
main().catch((error: unknown) => {
  // Never echo database URLs, provider responses, SQL or object/customer data.
  const code =
    error instanceof Error && /^[A-Z][A-Z0-9_]+$/.test(error.message)
      ? error.message
      : 'BACKUP_OPERATION_FAILED';
  console.error(code);
  process.exitCode = 1;
});
