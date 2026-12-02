import assert from 'node:assert/strict';
import { createHash, randomBytes } from 'node:crypto';
import {
  copyFile,
  mkdir,
  mkdtemp,
  readFile,
  writeFile,
} from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import {
  provisionRuntimeRole,
  validateRuntimeRoleTarget,
} from './runtime-role';
import { initializeNeonTestRolePassword } from './runtime-role-credential';
import { runtimeRoleSmoke } from './runtime-role-smoke';

// Explicit, assigned disposable branch only. Never substitute a production endpoint here.
const assigned = {
  kind: 'neon-test' as const,
  hostname: 'ep-wild-bar-bcazb4wg.c-16.us-east-1.aws.neon.tech',
  database: 'guteli_runtime_repeat_test',
  branchId: 'br-calm-mud-bcf5zuc8',
  marker: 'guteli-runtime-role-test:br-calm-mud-bcf5zuc8',
  role: `guteli_runtime_test_${randomBytes(6).toString('hex')}`,
};

export async function runNeonRuntimeRoleTest() {
  if (process.env.RUNTIME_ROLE_SECURITY_TESTS !== 'true') throw new Error();
  const operatorUrl = (
    await readFile('/private/tmp/guteli-prompt3-neon-operator.url', 'utf8')
  ).trim();
  validateRuntimeRoleTarget(operatorUrl, assigned, {
    database: assigned.database,
    marker: assigned.marker,
  });
  const operator = new Pool({
    connectionString: operatorUrl,
    max: 1,
    connectionTimeoutMillis: 15000,
  });
  const evidence: Record<string, unknown> = {
    branchId: assigned.branchId,
    syntheticDataOnly: true,
    productionChanged: false,
  };
  const directory = await mkdtemp(join(tmpdir(), 'guteli-runtime-role-neon-'));
  await writeFile(join(directory, 'target.json'), JSON.stringify(assigned), {
    mode: 0o600,
  });
  try {
    const identity = await operator.query(
      'SELECT current_database() AS database',
    );
    assert.equal(identity.rows[0].database, assigned.database);
    const initial = await operator.query(
      "SELECT tablename FROM pg_tables WHERE schemaname NOT IN ('pg_catalog','information_schema')",
    );
    assert.equal(
      initial.rowCount,
      0,
      'Assigned branch must have no user tables before this one-time harness',
    );
    const journal = JSON.parse(
      await readFile(join(process.cwd(), 'drizzle/meta/_journal.json'), 'utf8'),
    ) as { entries: { tag: string; when: number }[] };
    assert.equal(journal.entries.length, 20);
    const previous = join(directory, 'previous-migrations');
    await mkdir(join(previous, 'meta'), { recursive: true });
    await writeFile(
      join(previous, 'meta/_journal.json'),
      JSON.stringify({ ...journal, entries: journal.entries.slice(0, 17) }),
    );
    for (const entry of journal.entries.slice(0, 17))
      await copyFile(
        join(process.cwd(), 'drizzle', `${entry.tag}.sql`),
        join(previous, `${entry.tag}.sql`),
      );
    const database = drizzle({ client: operator });
    await migrate(database, { migrationsFolder: previous });
    const verifyJournal = async (expected: number) => {
      const result = await operator.query(
        'SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY created_at',
      );
      assert.equal(result.rowCount, expected);
      for (const [index, entry] of journal.entries
        .slice(0, expected)
        .entries()) {
        const bytes = await readFile(
          join(process.cwd(), 'drizzle', `${entry.tag}.sql`),
        );
        assert.equal(
          result.rows[index].hash,
          createHash('sha256').update(bytes).digest('hex'),
        );
        assert.equal(String(result.rows[index].created_at), String(entry.when));
      }
    };
    await verifyJournal(17);
    assert.equal(
      (
        await operator.query(
          "SELECT to_regclass('public.order_payment_events') AS relation",
        )
      ).rows[0].relation,
      null,
    );
    evidence.beforeUpgrade = {
      migrationCount: 17,
      hashesVerified: true,
      paymentTableAbsent: true,
    };
    await migrate(database, {
      migrationsFolder: join(process.cwd(), 'drizzle'),
    });
    await verifyJournal(20);
    await migrate(database, {
      migrationsFolder: join(process.cwd(), 'drizzle'),
    });
    await verifyJournal(20);
    evidence.afterUpgrade = {
      migrationCount: 20,
      hashesVerified: true,
      repeatedMigrationUnchanged: true,
    };
    await operator.query(
      `COMMENT ON DATABASE ${assigned.database} IS '${assigned.marker}'`,
    );
    const password = randomBytes(32).toString('base64url');
    await writeFile(join(directory, 'runtime-password'), password, {
      mode: 0o600,
      flag: 'wx',
    });
    const client = await operator.connect();
    try {
      await provisionRuntimeRole(client, {
        connectionString: operatorUrl,
        target: assigned,
      });
      await initializeNeonTestRolePassword(client, {
        connectionString: operatorUrl,
        target: assigned,
        password,
      });
    } finally {
      client.release();
    }
    const runtimeUrl = new URL(operatorUrl);
    runtimeUrl.hostname = assigned.hostname.replace('.', '-pooler.');
    runtimeUrl.username = assigned.role;
    runtimeUrl.password = password;
    await writeFile(join(directory, 'runtime.url'), runtimeUrl.href, {
      mode: 0o600,
      flag: 'wx',
    });
    Object.assign(
      evidence,
      await runLimitedRuntimeSmoke(runtimeUrl.href, assigned.role),
    );
    evidence.finishedAt = new Date().toISOString();
    await writeFile(
      join(directory, 'evidence.json'),
      JSON.stringify(evidence, null, 2),
      { mode: 0o600 },
    );
    process.stdout.write(
      JSON.stringify(
        { status: 'passed', evidenceDirectory: directory, evidence },
        null,
        2,
      ) + '\n',
    );
  } catch (error) {
    // Stage/error classification only; never SQL, error messages, URLs or credentials.
    await writeFile(
      join(directory, 'evidence.json'),
      JSON.stringify(
        {
          ...evidence,
          status: 'failed',
          errorType:
            error instanceof assert.AssertionError ? 'assertion' : 'operation',
        },
        null,
        2,
      ),
      { mode: 0o600 },
    );
    process.stderr.write(
      JSON.stringify({
        status: 'failed',
        evidenceDirectory: directory,
        completedStages: Object.keys(evidence),
      }) + '\n',
    );
    throw new Error(
      'Disposable branch verification failed; see sanitized evidence',
    );
  } finally {
    await operator.end();
  }
}

async function runLimitedRuntimeSmoke(
  runtimeConnectionString: string,
  expectedRole: string,
) {
  process.env.DATABASE_URL = runtimeConnectionString;
  Object.assign(process.env, { NODE_ENV: 'test' });
  process.env.BETTER_AUTH_URL = 'https://bakery.example';
  process.env.BETTER_AUTH_SECRET = randomBytes(32).toString('base64url');
  process.env.RATE_LIMIT_SECRET = randomBytes(32).toString('base64url');
  process.env.RECEIPT_TOKEN_SECRET = randomBytes(32).toString('base64url');
  process.env.TRUSTED_PROXY_HOPS = '1';
  process.env.DEPLOYMENT_PLATFORM = 'local-test';
  process.env.NETLIFY = 'false';
  process.env.PAYMENTS_ENABLED = 'false';
  process.env.WHATSAPP_NOTIFICATIONS_ENABLED = 'false';
  process.env.EMAIL_NOTIFICATIONS_ENABLED = 'false';
  const runtime = new Pool({
    connectionString: runtimeConnectionString,
    max: 2,
    connectionTimeoutMillis: 15000,
  });
  try {
    const runtimeResult = await runtimeRoleSmoke(runtime, expectedRole);
    // pg_stat_ssl describes the pooler-to-backend hop, not this client's TLS.
    const client = await runtime.connect();
    let tls;
    try {
      const stream = (
        client as unknown as {
          connection: { stream: { encrypted?: boolean; authorized?: boolean } };
        }
      ).connection.stream;
      tls = {
        encrypted: stream.encrypted,
        certificateAuthorized: stream.authorized,
      };
      assert.equal(tls.encrypted, true);
      assert.equal(tls.certificateAuthorized, true);
    } finally {
      client.release();
    }
    return { runtime: runtimeResult, tls };
  } finally {
    await runtime.end();
  }
}
