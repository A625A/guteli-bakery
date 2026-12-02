import type { PoolClient } from 'pg';

export type RuntimeRoleTarget = {
  kind: 'local-test' | 'neon-test';
  hostname: string;
  port?: string;
  database: string;
  role: string;
  marker: string;
  branchId?: string;
};

type DatabaseIdentity = {
  database: string;
  marker: string | null;
  branchId?: string | null;
};

export function validateRuntimeRoleTarget(
  connectionString: string,
  target: RuntimeRoleTarget,
  identity: DatabaseIdentity,
) {
  try {
    const url = new URL(connectionString);
    if (
      url.protocol !== 'postgresql:' ||
      url.hostname !== target.hostname ||
      (url.port || '5432') !== (target.port || '5432') ||
      decodeURIComponent(url.pathname.slice(1)) !== target.database ||
      identity.database !== target.database ||
      identity.marker !== target.marker ||
      !/^guteli_runtime_test(?:_[a-z0-9]+)*$/.test(target.role) ||
      target.role.length > 63
    )
      throw new Error();
    const allowedParameters = new Set(['sslmode', 'channel_binding']);
    for (const key of url.searchParams.keys()) {
      if (
        !allowedParameters.has(key) ||
        url.searchParams.getAll(key).length !== 1
      )
        throw new Error();
    }
    if (target.kind === 'local-test') {
      if (
        !['localhost', '127.0.0.1', '[::1]'].includes(url.hostname) ||
        target.database !== 'guteli_test' ||
        target.marker !== 'guteli-runtime-role-test:local'
      )
        throw new Error();
    } else if (
      !/^ep-[a-z0-9-]+\.[a-z0-9.-]+\.neon\.tech$/.test(url.hostname) ||
      url.hostname.split('.')[0].endsWith('-pooler') ||
      url.searchParams.get('sslmode') !== 'verify-full' ||
      url.searchParams.get('uselibpqcompat') === 'true' ||
      !/^br-[a-z0-9-]+$/.test(target.branchId ?? '') ||
      target.branchId === 'br-ancient-frog-bc5lavdb' ||
      target.marker !== `guteli-runtime-role-test:${target.branchId}` ||
      (identity.branchId && identity.branchId !== target.branchId)
    ) {
      throw new Error();
    }
  } catch {
    throw new Error('Invalid disposable database target');
  }
}

export async function readRuntimeRoleDatabaseIdentity(client: PoolClient) {
  const result = await client.query<DatabaseIdentity>(`
    SELECT current_database() AS database,
      shobj_description(oid, 'pg_database') AS marker,
      current_setting('neon.branch_id', true) AS "branchId"
    FROM pg_database WHERE datname = current_database()
  `);
  return result.rows[0];
}

const quoteIdentifier = (value: string) => `"${value.replaceAll('"', '""')}"`;

export const runtimeTablePrivileges = {
  user: ['SELECT', 'INSERT', 'UPDATE'],
  account: ['SELECT', 'INSERT', 'UPDATE'],
  two_factor: ['SELECT', 'INSERT', 'UPDATE'],
  admin_trusted_device: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  session: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  verification: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  categories: ['SELECT', 'INSERT', 'UPDATE'],
  products: ['SELECT', 'INSERT', 'UPDATE'],
  product_images: ['SELECT', 'INSERT', 'UPDATE'],
  image_cleanup_jobs: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  promotions: ['SELECT', 'INSERT', 'UPDATE'],
  promotion_products: ['SELECT', 'INSERT', 'DELETE'],
  orders: ['SELECT', 'INSERT', 'UPDATE'],
  order_items: ['SELECT', 'INSERT'],
  order_pricing_state: ['SELECT', 'INSERT', 'UPDATE'],
  order_pricing_revisions: ['SELECT', 'INSERT'],
  order_payment_events: ['SELECT', 'INSERT'],
  idempotency_records: ['SELECT', 'INSERT'],
  rate_limit_buckets: ['SELECT', 'INSERT', 'UPDATE', 'DELETE'],
  audit_logs: ['SELECT', 'INSERT'],
  outbox_events: ['SELECT', 'INSERT', 'UPDATE'],
  owner_email_settings: ['SELECT', 'UPDATE'],
  order_whatsapp_consents: ['SELECT', 'INSERT'],
  whatsapp_suppressions: ['SELECT', 'INSERT', 'UPDATE'],
  whatsapp_delivery_receipts: ['SELECT', 'INSERT'],
  operational_checks: ['SELECT', 'INSERT', 'UPDATE'],
} as const;

/** Disposable database only. Does not rotate, adopt or modify any existing role. */
export async function provisionRuntimeRole(
  client: PoolClient,
  input: {
    connectionString: string;
    target: RuntimeRoleTarget;
    passwordVerifier?: string;
  },
) {
  const { target } = input;
  if (
    input.passwordVerifier !== undefined &&
    !/^SCRAM-SHA-256\$4096:[A-Za-z0-9+/]{22}==\$[A-Za-z0-9+/]{43}=:[A-Za-z0-9+/]{43}=$/.test(
      input.passwordVerifier,
    )
  )
    throw new Error('Invalid runtime role credential');
  validateRuntimeRoleTarget(
    input.connectionString,
    target,
    await readRuntimeRoleDatabaseIdentity(client),
  );
  const role = quoteIdentifier(target.role);
  const database = quoteIdentifier(target.database);
  await client.query('BEGIN');
  let stage = 'create_role';
  try {
    // A new SQL-created role has no Neon administrator membership or object ownership.
    const password = input.passwordVerifier
      ? `'${input.passwordVerifier}'`
      : 'NULL';
    await client.query(`CREATE ROLE ${role} LOGIN PASSWORD ${password} NOINHERIT
      NOSUPERUSER NOCREATEDB NOCREATEROLE NOREPLICATION NOBYPASSRLS`);
    stage = 'database_public_privileges';
    await client.query(
      `REVOKE CREATE, TEMPORARY ON DATABASE ${database} FROM PUBLIC`,
    );
    stage = 'schema_public_privileges';
    await client.query('REVOKE CREATE ON SCHEMA public, drizzle FROM PUBLIC');
    await client.query(
      'REVOKE EXECUTE ON ALL FUNCTIONS IN SCHEMA public FROM PUBLIC',
    );
    stage = 'explicit_grants';
    await client.query(`GRANT CONNECT ON DATABASE ${database} TO ${role}`);
    await client.query(`GRANT USAGE ON SCHEMA public, drizzle TO ${role}`);
    await client.query(
      `GRANT SELECT ON TABLE drizzle.__drizzle_migrations TO ${role}`,
    );
    for (const [table, privileges] of Object.entries(runtimeTablePrivileges)) {
      await client.query(
        `GRANT ${privileges.join(', ')} ON TABLE public.${quoteIdentifier(table)} TO ${role}`,
      );
    }
    stage = 'role_defaults';
    // Bounded lock waits; application transactions can legitimately outlast cold starts.
    await client.query(
      `ALTER ROLE ${role} IN DATABASE ${database} SET search_path = pg_catalog, public`,
    );
    await client.query(
      `ALTER ROLE ${role} IN DATABASE ${database} SET lock_timeout = '5s'`,
    );
    await client.query(
      `ALTER ROLE ${role} IN DATABASE ${database} SET statement_timeout = '15s'`,
    );
    await client.query(
      `ALTER ROLE ${role} IN DATABASE ${database} SET idle_in_transaction_session_timeout = '15s'`,
    );
    stage = 'effective_privileges';
    // PUBLIC grants cannot be denied per-role. Refuse an unsafe inherited baseline.
    for (const [table, privileges] of Object.entries(runtimeTablePrivileges)) {
      stage = `effective_privileges:${table}`;
      const result = await client.query<{
        privilege: string;
        allowed: boolean;
      }>(
        `
        SELECT privilege, has_table_privilege($1, $2, privilege) AS allowed
        FROM unnest(ARRAY['SELECT','INSERT','UPDATE','DELETE','TRUNCATE','REFERENCES','TRIGGER']) AS privilege
      `,
        [target.role, `public.${quoteIdentifier(table)}`],
      );
      if (
        result.rows.some(
          (row) =>
            row.allowed !==
            (privileges as readonly string[]).includes(row.privilege),
        )
      )
        throw new Error();
    }
    stage = 'commit';
    await client.query('COMMIT');
  } catch (error) {
    await client.query('ROLLBACK');
    const code = (error as { code?: unknown }).code;
    throw new Error('Runtime role provisioning failed', {
      cause: {
        stage,
        code:
          typeof code === 'string' && /^[0-9A-Z]{5}$/.test(code)
            ? code
            : 'unclassified',
      },
    });
  }
}
