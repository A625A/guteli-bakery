import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { Client } from 'pg';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import {
  createEncryptedBackup,
  restoreEncryptedBackup,
  verifyEncryptedBackup,
  type BlobAdapter,
} from './core';
import {
  assertDisposableDatabaseUrl,
  PostgresBackupDatabase,
} from './postgres';

class SyntheticBlobs implements BlobAdapter {
  values = new Map<
    string,
    { body: Buffer; metadata: Record<string, unknown> }
  >();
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
    if (this.values.has(key)) return false;
    this.values.set(key, { body: Buffer.from(bytes), metadata });
    return true;
  }
}
async function main() {
  process.umask(0o077);
  const sourceUrl = process.env.GUTELI_DRILL_SOURCE_DATABASE_URL ?? '';
  const targetUrl = process.env.GUTELI_DRILL_TARGET_DATABASE_URL ?? '';
  const source = new URL(sourceUrl);
  assert.equal(source.protocol, 'postgresql:');
  assert.equal(source.hostname, '127.0.0.1');
  assert(
    source.port && source.port !== '5432' && !source.search && !source.hash,
  );
  assert.match(source.pathname, /^\/guteli_backup_source_[a-z0-9_]+$/);
  assertDisposableDatabaseUrl(targetUrl);
  assert.notEqual(sourceUrl, targetUrl);
  const directory = process.env.GUTELI_DRILL_OUTPUT;
  assert(directory);
  assert(directory.startsWith('/private/tmp/guteli-backup-drill-'));
  await mkdir(directory, { mode: 0o700 });
  const binDirectory = process.env.PG_BIN_DIRECTORY;
  assert(binDirectory);
  const options = { binDirectory };
  const database = new PostgresBackupDatabase(sourceUrl, options);
  const destinationDatabase = new PostgresBackupDatabase(targetUrl, options);
  await destinationDatabase.assertEmpty();
  const client = new Client({ connectionString: sourceUrl });
  await client.connect();
  try {
    const existing = await client.query(
      `SELECT count(*)::int AS count FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'`,
    );
    assert.equal(
      existing.rows[0].count,
      0,
      'Synthetic source must be empty before initialization',
    );
    await migrate(drizzle({ client }), {
      migrationsFolder: join(process.cwd(), 'drizzle'),
    });
    await client.query('BEGIN');
    const image = Buffer.from('synthetic independent restore fixture');
    const key = `products/sha256-${createHash('sha256').update(image).digest('hex')}.webp`;
    const category = (
      await client.query(
        "INSERT INTO categories(name,slug) VALUES ('Synthetic bread','synthetic-bread') RETURNING id",
      )
    ).rows[0].id;
    const product = (
      await client.query(
        "INSERT INTO products(category_id,name,slug,price_minor,stock_quantity) VALUES ($1,'Synthetic product','synthetic-product',1500,12) RETURNING id",
        [category],
      )
    ).rows[0].id;
    await client.query(
      "INSERT INTO product_images(product_id,storage_key,mime_type,width,height) VALUES ($1,$2,'image/webp',1,1)",
      [product, key],
    );
    const owner = (
      await client.query(
        `INSERT INTO "user"(name,email,role,two_factor_enabled) VALUES ('Synthetic owner','synthetic@example.invalid','OWNER',true) RETURNING id`,
      )
    ).rows[0].id;
    await client.query(
      'INSERT INTO two_factor(secret,backup_codes,user_id) VALUES ($1,$2,$3)',
      ['synthetic-encrypted-secret', '["synthetic-backup-code"]', owner],
    );
    await client.query(
      `INSERT INTO account(issuer,account_id,provider_id,user_id,password,updated_at) VALUES ('synthetic',$1::text,'credential',$1::uuid,'synthetic-password-hash',now())`,
      [owner],
    );
    const device = (
      await client.query(
        "INSERT INTO admin_trusted_device(user_id,identifier,cookie_digest,expires_at) VALUES ($1,'trust-device-synthetic',$2,now()+interval '30 days') RETURNING id",
        [owner, 'c'.repeat(64)],
      )
    ).rows[0].id;
    await client.query(
      "INSERT INTO verification(identifier,value,expires_at) VALUES ('trust-device-synthetic',$1,now()+interval '30 days')",
      [owner],
    );
    await client.query(
      "INSERT INTO session(user_id,token,updated_at,expires_at,mfa_verified_at,persistent,trusted_device_id) VALUES ($1,'synthetic-backup-session',now(),now()+interval '7 days',now(),true,$2)",
      [owner, device],
    );
    const order = (
      await client.query(
        `INSERT INTO orders(public_id,customer_name,phone,fulfillment,requested_date,subtotal_minor,shipping_minor,total_minor,receipt_token_hash,payment_method)
      VALUES ('PRUEBA-BACKUP','Synthetic customer','PRUEBA-SIN-TELEFONO','PICKUP','2099-12-31',3000,0,3000,$1,'BANK_TRANSFER') RETURNING id`,
        ['b'.repeat(64)],
      )
    ).rows[0].id;
    await client.query(
      `INSERT INTO order_items(order_id,source_product_id,product_name,category_label,unit_price_minor,quantity,line_total_minor) VALUES ($1,$2,'Synthetic product','Synthetic bread',1500,2,3000)`,
      [order, product],
    );
    await client.query(
      `INSERT INTO outbox_events(event_type,payload,state) VALUES ('ORDER_CREATED',$1::jsonb,'PENDING')`,
      [JSON.stringify({ orderId: order, requestId: 'synthetic-backup-drill' })],
    );
    await client.query('COMMIT');
    const blobs = new SyntheticBlobs();
    blobs.values.set(key, {
      body: image,
      metadata: { contentType: 'image/webp', fixture: true },
    });
    const keyFile = join(directory, 'separate-test-key');
    const archivePath = join(directory, 'backup.guteli');
    await writeFile(keyFile, randomBytes(32), { mode: 0o600, flag: 'wx' });
    const started = performance.now();
    const manifest = await createEncryptedBackup({
      archivePath,
      keyFile,
      database,
      blobs,
      source: {
        siteId: 'synthetic-site',
        storeName: 'guteli-product-images',
        scope: 'site',
      },
    });
    const restoredBlobs = new SyntheticBlobs();
    await restoreEncryptedBackup({
      archivePath,
      keyFile,
      database: destinationDatabase,
      blobs: restoredBlobs,
      destination: {
        siteId: 'synthetic-isolated-site',
        storeName: 'guteli-restore-drill',
        scope: 'site',
      },
      mode: 'ISOLATED_EMPTY_RESTORE',
    });
    assert.deepEqual(
      await database.describe(),
      manifest.database,
      'Source must remain unchanged',
    );
    assert.deepEqual(restoredBlobs.values, blobs.values);
    await assert.rejects(
      () =>
        restoreEncryptedBackup({
          archivePath,
          keyFile,
          database: destinationDatabase,
          blobs: restoredBlobs,
          destination: {
            siteId: 'synthetic-isolated-site',
            storeName: 'guteli-restore-drill',
            scope: 'site',
          },
          mode: 'ISOLATED_EMPTY_RESTORE',
        }),
      /NOT_EMPTY/,
    );
    const damaged = join(directory, 'tampered.guteli');
    const bytes = await readFile(archivePath);
    bytes[Math.floor(bytes.length / 2)] ^= 1;
    await writeFile(damaged, bytes, { mode: 0o600, flag: 'wx' });
    await assert.rejects(() =>
      verifyEncryptedBackup({ archivePath: damaged, keyFile }),
    );
    const evidence = {
      result: 'PASS',
      scope:
        'Native PostgreSQL 17 plus synthetic independent Blobs adapter; no Netlify connection',
      testedAt: new Date().toISOString(),
      milliseconds: Math.round(performance.now() - started),
      tables: manifest.database.tables.length,
      migrations: manifest.database.migrations.length,
      rows: manifest.database.tables.reduce(
        (sum, table) => sum + table.rows,
        0,
      ),
      images: manifest.objects.length,
      checks: [
        'dump restored with pg_restore',
        'all table data fingerprints equal',
        'migration history equal',
        'application account and MFA bytes preserved',
        'persistent session and trusted device rows preserved',
        'pending outbox preserved without executing workers',
        'image keys metadata and bytes equal',
        'source unchanged',
        'nonempty target rejected',
        'tampered ciphertext rejected',
      ],
      archiveSha256: createHash('sha256')
        .update(await readFile(archivePath))
        .digest('hex'),
    };
    await writeFile(
      join(directory, 'evidence.json'),
      JSON.stringify(evidence, null, 2) + '\n',
      { mode: 0o600, flag: 'wx' },
    );
    console.log(JSON.stringify(evidence, null, 2));
  } finally {
    await client.query('ROLLBACK').catch(() => undefined);
    await client.end();
  }
}
main().catch((error: unknown) => {
  console.error(
    error instanceof Error ? error.message : 'ISOLATED_DRILL_FAILED',
  );
  process.exitCode = 1;
});
