import { randomBytes } from 'node:crypto';
import { join } from 'node:path';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import { expect, it, vi } from 'vitest';
import {
  provisionRuntimeRole,
  readRuntimeRoleDatabaseIdentity,
  validateRuntimeRoleTarget,
} from '../../scripts/database/runtime-role';
import { runtimeRoleSmoke } from '../../scripts/database/runtime-role-smoke';
import { requireTestDatabaseUrl } from '@/test/database-url';

vi.mock('server-only', () => ({}));

const smoke = process.env.RUNTIME_ROLE_SECURITY_TESTS === 'true' ? it : it.skip;

smoke(
  'validates the remote smoke harness locally with a real restricted application pool',
  async () => {
    const url = requireTestDatabaseUrl(
      process.env.DATABASE_URL_TEST,
      'local runtime smoke harness',
    );
    const target = {
      kind: 'local-test' as const,
      hostname: '127.0.0.1',
      port: new URL(url).port,
      database: 'guteli_test',
      role: `guteli_runtime_test_${randomBytes(6).toString('hex')}`,
      marker: 'guteli-runtime-role-test:local',
    };
    const owner = new Pool({ connectionString: url });
    const runtimeUrl = new URL(url);
    runtimeUrl.username = target.role;
    const runtime = new Pool({ connectionString: runtimeUrl.href });
    try {
      const client = await owner.connect();
      try {
        validateRuntimeRoleTarget(
          url,
          target,
          await readRuntimeRoleDatabaseIdentity(client),
        );
        await client.query(
          'DROP SCHEMA public CASCADE; DROP SCHEMA IF EXISTS drizzle CASCADE; CREATE SCHEMA public',
        );
        await migrate(drizzle({ client: owner }), {
          migrationsFolder: join(process.cwd(), 'drizzle'),
        });
        await provisionRuntimeRole(client, { connectionString: url, target });
      } finally {
        client.release();
      }
      Object.assign(process.env, {
        DATABASE_URL: runtimeUrl.href,
        NODE_ENV: 'test',
        BETTER_AUTH_URL: 'https://bakery.example',
        BETTER_AUTH_SECRET: 'synthetic-auth-secret-at-least-32-bytes',
        RATE_LIMIT_SECRET: 'synthetic-rate-secret-at-least-32-bytes',
        RECEIPT_TOKEN_SECRET: 'synthetic-receipt-secret-at-least-32-bytes',
        TRUSTED_PROXY_HOPS: '1',
        NETLIFY: 'false',
        DEPLOYMENT_PLATFORM: 'local-test',
        PAYMENTS_ENABLED: 'false',
        WHATSAPP_NOTIFICATIONS_ENABLED: 'false',
        EMAIL_NOTIFICATIONS_ENABLED: 'false',
      });
      expect(await runtimeRoleSmoke(runtime, target.role)).toMatchObject({
        actualRestrictedLogin: true,
        paymentAndRefund: true,
        realMessagesSent: 0,
      });
    } finally {
      await runtime.end();
      if (
        (
          await owner.query('SELECT 1 FROM pg_roles WHERE rolname=$1', [
            target.role,
          ])
        ).rowCount
      ) {
        await owner.query(`DROP OWNED BY "${target.role}"`);
        await owner.query(`DROP ROLE "${target.role}"`);
      }
      await owner.end();
    }
  },
  30000,
);
