import { createHash, createHmac, pbkdf2Sync, randomBytes } from 'node:crypto';
import type { PoolClient } from 'pg';
import {
  readRuntimeRoleDatabaseIdentity,
  validateRuntimeRoleTarget,
  type RuntimeRoleTarget,
} from './runtime-role';

/** Neon rejects prehashed verifiers; initialize only an assigned disposable SQL role. */
export async function initializeNeonTestRolePassword(
  client: PoolClient,
  input: {
    connectionString: string;
    target: RuntimeRoleTarget;
    password: string;
  },
) {
  if (
    input.target.kind !== 'neon-test' ||
    !/^[\x21-\x7e]{32,256}$/.test(input.password)
  )
    throw new Error('Invalid disposable credential initialization');
  validateRuntimeRoleTarget(
    input.connectionString,
    input.target,
    await readRuntimeRoleDatabaseIdentity(client),
  );
  const result = await client.query<{
    rolsuper: boolean;
    rolcreatedb: boolean;
    rolcreaterole: boolean;
    rolbypassrls: boolean;
    membership_count: number;
  }>(
    `SELECT rolsuper, rolcreatedb, rolcreaterole, rolbypassrls,
      (SELECT count(*)::integer FROM pg_auth_members WHERE member = r.oid) AS membership_count
      FROM pg_roles r WHERE rolname = $1`,
    [input.target.role],
  );
  const role = result.rows[0];
  if (
    !role ||
    role.rolsuper ||
    role.rolcreatedb ||
    role.rolcreaterole ||
    role.rolbypassrls ||
    role.membership_count !== 0
  )
    throw new Error('Disposable role privileges must remain restricted');
  await client.query('BEGIN');
  try {
    // Bound parameters never enter the client SQL string or its diagnostic logs.
    // Both values are transaction-local and disappear on commit or rollback.
    await client.query(
      "SELECT set_config('guteli.runtime_role_name', $1, true), set_config('guteli.runtime_role_password', $2, true)",
      [input.target.role, input.password],
    );
    await client.query(`DO $credential$
      BEGIN
        EXECUTE format('ALTER ROLE %I PASSWORD %L',
          current_setting('guteli.runtime_role_name'), current_setting('guteli.runtime_role_password'));
      END
      $credential$`);
    await client.query('COMMIT');
  } catch {
    await client.query('ROLLBACK');
    throw new Error('Disposable role credential initialization failed');
  }
}

/** ASCII random credentials avoid differences in client/server SASL normalization. */
export function runtimeRolePasswordVerifier(password: string) {
  if (!/^[\x21-\x7e]{32,256}$/.test(password))
    throw new Error('Invalid runtime role credential');
  const salt = randomBytes(16);
  const saltedPassword = pbkdf2Sync(password, salt, 4096, 32, 'sha256');
  const clientKey = createHmac('sha256', saltedPassword)
    .update('Client Key')
    .digest();
  const storedKey = createHash('sha256').update(clientKey).digest('base64');
  const serverKey = createHmac('sha256', saltedPassword)
    .update('Server Key')
    .digest('base64');
  return `SCRAM-SHA-256$4096:${salt.toString('base64')}$${storedKey}:${serverKey}`;
}
