import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { open } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from 'pg';
import type { DatabaseState, SourceDatabase, TargetDatabase } from './core';

const quote = (value: string) => `"${value.replaceAll('"', '""')}"`;
export function libpqEnvironment(value: string): NodeJS.ProcessEnv {
  const url = new URL(value);
  if (
    url.protocol !== 'postgresql:' ||
    !url.hostname ||
    !url.pathname.slice(1) ||
    url.hash
  )
    throw new Error('DATABASE_URL_REQUIRED');
  const env: NodeJS.ProcessEnv = {
    NODE_ENV: process.env.NODE_ENV,
    ...Object.fromEntries(
      Object.entries(process.env).filter(([key]) =>
        ['PATH', 'HOME', 'LANG', 'LC_ALL', 'TMPDIR', 'TZ'].includes(key),
      ),
    ),
    PGHOST: url.hostname.replace(/^\[|\]$/g, ''),
    PGPORT: url.port || '5432',
    PGUSER: decodeURIComponent(url.username),
    PGPASSWORD: decodeURIComponent(url.password),
    PGDATABASE: decodeURIComponent(url.pathname.slice(1)),
    PGCONNECT_TIMEOUT: '5',
    PGAPPNAME: 'guteli-independent-backup',
  };
  const options: Record<string, string> = {
    sslmode: 'PGSSLMODE',
    channel_binding: 'PGCHANNELBINDING',
    sslrootcert: 'PGSSLROOTCERT',
    sslcert: 'PGSSLCERT',
    sslkey: 'PGSSLKEY',
  };
  for (const [key, option] of url.searchParams) {
    if (!options[key] || url.searchParams.getAll(key).length !== 1)
      throw new Error('DATABASE_URL_OPTIONS_NOT_SUPPORTED');
    env[options[key]] = option;
  }
  if (
    !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) &&
    env.PGSSLMODE !== 'verify-full'
  )
    throw new Error('REMOTE_DATABASE_VERIFIED_TLS_REQUIRED');
  return env;
}
export function assertDisposableDatabaseUrl(value: string) {
  const url = new URL(value);
  if (
    url.protocol !== 'postgresql:' ||
    !['127.0.0.1', '[::1]'].includes(url.hostname) ||
    !url.port ||
    url.port === '5432' ||
    url.search ||
    url.hash ||
    !/^\/guteli_restore_[a-z0-9_]+$/.test(url.pathname)
  )
    throw new Error('ISOLATED_LOCAL_RESTORE_DATABASE_REQUIRED');
  return url;
}
async function describe(client: Client): Promise<DatabaseState> {
  const { rows: tables } = await client.query<{ schema: string; name: string }>(
    `SELECT n.nspname AS schema, c.relname AS name FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
     WHERE c.relkind IN ('r','p','m') AND n.nspname !~ '^pg_' AND n.nspname <> 'information_schema' ORDER BY 1,2`,
  );
  const state: DatabaseState = { tables: [], imageKeys: [], migrations: [] };
  for (const table of tables) {
    const hash = createHash('sha256');
    let count = 0;
    await client.query(
      `DECLARE backup_rows NO SCROLL CURSOR FOR SELECT row_to_json(t)::text AS data FROM ${quote(table.schema)}.${quote(table.name)} t ORDER BY row_to_json(t)::text COLLATE "C"`,
    );
    try {
      for (;;) {
        const { rows } = await client.query<{ data: string }>(
          'FETCH 500 FROM backup_rows',
        );
        if (!rows.length) break;
        for (const row of rows) {
          const bytes = Buffer.from(row.data);
          const length = Buffer.alloc(4);
          length.writeUInt32BE(bytes.length);
          hash.update(length);
          hash.update(bytes);
          count++;
        }
      }
    } finally {
      await client.query('CLOSE backup_rows');
    }
    state.tables.push({ ...table, rows: count, sha256: hash.digest('hex') });
  }
  if (
    tables.some(
      (table) => table.schema === 'public' && table.name === 'product_images',
    )
  ) {
    state.imageKeys = (
      await client.query<{ storage_key: string }>(
        'SELECT DISTINCT storage_key COLLATE "C" AS storage_key FROM public.product_images WHERE removed_at IS NULL ORDER BY 1',
      )
    ).rows.map((row) => row.storage_key);
  }
  if (
    tables.some(
      (table) =>
        table.schema === 'drizzle' && table.name === '__drizzle_migrations',
    )
  ) {
    state.migrations = (
      await client.query(
        'SELECT hash, created_at::text FROM drizzle.__drizzle_migrations ORDER BY created_at, hash',
      )
    ).rows;
  }
  return state;
}
export class PostgresBackupDatabase implements SourceDatabase, TargetDatabase {
  constructor(
    private readonly databaseUrl: string,
    private readonly options: { binDirectory: string; timeoutMs?: number },
  ) {}
  private async connect() {
    // Apply the same URL/TLS floor before either client can contact the source.
    libpqEnvironment(this.databaseUrl);
    const client = new Client({
      connectionString: this.databaseUrl,
      connectionTimeoutMillis: 5000,
      query_timeout: this.options.timeoutMs ?? 120_000,
      application_name: 'guteli-independent-backup',
    });
    await client.connect();
    return client;
  }
  private async native(
    command: 'pg_dump' | 'pg_restore',
    arguments_: string[],
    output?: number,
    signal?: AbortSignal,
  ) {
    const env = libpqEnvironment(this.databaseUrl);
    await new Promise<void>((resolve, reject) => {
      const process_ = spawn(
        join(this.options.binDirectory, command),
        ['--no-password', ...arguments_],
        {
          env,
          stdio: ['ignore', output ?? 'ignore', 'ignore'],
          timeout: this.options.timeoutMs ?? 120_000,
          signal,
        },
      );
      process_.once('error', () =>
        reject(new Error(`${command.toUpperCase()}_FAILED`)),
      );
      process_.once('exit', (code) =>
        code === 0
          ? resolve()
          : reject(new Error(`${command.toUpperCase()}_FAILED`)),
      );
    });
  }
  async withSnapshot<T>(
    task: Parameters<SourceDatabase['withSnapshot']>[0],
  ): Promise<T> {
    const client = await this.connect();
    const signal = AbortSignal.timeout(this.options.timeoutMs ?? 120_000);
    try {
      await client.query("SET lock_timeout='5s'");
      await client.query(
        `SET statement_timeout='${this.options.timeoutMs ?? 120_000}ms'`,
      );
      // Session lock first: a snapshot taken before a lock wait could be stale.
      await client.query('SELECT pg_advisory_lock_shared(4728519206)');
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL TIME ZONE 'UTC'");
      await client.query(
        `SET LOCAL idle_in_transaction_session_timeout='${this.options.timeoutMs ?? 120_000}ms'`,
      );
      const version = Number(
        (await client.query('SHOW server_version_num')).rows[0]
          .server_version_num,
      );
      if (version < 170000 || version >= 180000)
        throw new Error('POSTGRESQL_17_REQUIRED');
      const snapshot = (
        await client.query<{ snapshot: string }>(
          'SELECT pg_export_snapshot() AS snapshot',
        )
      ).rows[0].snapshot;
      const result = await task({
        signal,
        describe: () => describe(client),
        dumpTo: async (path: string) => {
          signal.throwIfAborted();
          const output = await open(path, 'wx', 0o600);
          try {
            await this.native(
              'pg_dump',
              [
                '--format=custom',
                '--no-owner',
                '--no-acl',
                '--lock-wait-timeout=5s',
                `--snapshot=${snapshot}`,
              ],
              output.fd,
              signal,
            );
            await output.sync();
          } finally {
            await output.close();
          }
        },
      });
      signal.throwIfAborted();
      await client.query('COMMIT');
      return result as T;
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      await client
        .query('SELECT pg_advisory_unlock_shared(4728519206)')
        .catch(() => undefined);
      await client.end();
    }
  }
  async assertEmpty() {
    const url = assertDisposableDatabaseUrl(this.databaseUrl);
    const client = await this.connect();
    try {
      const { rows } = await client.query<{
        empty: boolean;
        database: string;
      }>(`SELECT current_database() AS database,
        NOT EXISTS (SELECT FROM pg_namespace WHERE nspname !~ '^pg_' AND nspname NOT IN ('public','information_schema'))
        AND NOT EXISTS (SELECT FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema')
        AND NOT EXISTS (SELECT FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema')
        AND NOT EXISTS (SELECT FROM pg_type t JOIN pg_namespace n ON n.oid=t.typnamespace WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema')
        AND NOT EXISTS (SELECT FROM pg_extension WHERE extname <> 'plpgsql') AS empty`);
      if (!rows[0]?.empty || rows[0].database !== url.pathname.slice(1))
        throw new Error('RESTORE_DATABASE_NOT_EMPTY');
    } finally {
      await client.end();
    }
  }
  async restoreDump(path: string) {
    await this.assertEmpty();
    await this.native('pg_restore', [
      '--exit-on-error',
      '--single-transaction',
      '--no-owner',
      '--no-acl',
      '--dbname',
      this.targetDatabaseName(),
      path,
    ]);
  }
  private targetDatabaseName() {
    return assertDisposableDatabaseUrl(this.databaseUrl).pathname.slice(1);
  }
  async describe() {
    const client = await this.connect();
    try {
      await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
      await client.query("SET LOCAL TIME ZONE 'UTC'");
      return await describe(client);
    } finally {
      await client.query('ROLLBACK').catch(() => undefined);
      await client.end();
    }
  }
}
