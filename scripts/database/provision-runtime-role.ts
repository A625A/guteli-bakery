import { readFile, stat } from 'node:fs/promises';
import { Pool } from 'pg';
import {
  provisionRuntimeRole,
  validateRuntimeRoleTarget,
  type RuntimeRoleTarget,
} from './runtime-role';
import {
  initializeNeonTestRolePassword,
  runtimeRolePasswordVerifier,
} from './runtime-role-credential';

async function main() {
  if (
    process.argv.length !== 2 ||
    process.env.RUNTIME_ROLE_SECURITY_TESTS !== 'true'
  )
    throw new Error();
  const connectionString = process.env.RUNTIME_ROLE_OPERATOR_URL;
  const targetFile = process.env.RUNTIME_ROLE_TARGET_FILE;
  if (!connectionString || !targetFile) throw new Error();
  const target = JSON.parse(
    await readFile(targetFile, 'utf8'),
  ) as RuntimeRoleTarget;
  // Reject an out-of-scope endpoint before opening a connection; check live identity again below.
  validateRuntimeRoleTarget(connectionString, target, {
    database: target.database,
    marker: target.marker,
    branchId: target.branchId,
  });
  let passwordVerifier: string | undefined;
  let password: string | undefined;
  const passwordFile = process.env.RUNTIME_ROLE_PASSWORD_FILE;
  if (passwordFile) {
    const info = await stat(passwordFile);
    if (
      !info.isFile() ||
      (info.mode & 0o777) !== 0o600 ||
      info.uid !== process.getuid?.()
    )
      throw new Error();
    password = (await readFile(passwordFile, 'utf8')).trimEnd();
    if (target.kind === 'local-test')
      passwordVerifier = runtimeRolePasswordVerifier(password);
  }
  const pool = new Pool({
    connectionString,
    max: 1,
    connectionTimeoutMillis: 10000,
  });
  try {
    const client = await pool.connect();
    try {
      await provisionRuntimeRole(client, {
        connectionString,
        target,
        passwordVerifier,
      });
      if (target.kind === 'neon-test' && password)
        await initializeNeonTestRolePassword(client, {
          connectionString,
          target,
          password,
        });
    } finally {
      client.release();
    }
  } finally {
    await pool.end();
  }
  process.stdout.write(
    'Disposable runtime role prepared. Production unchanged.\n',
  );
}

main().catch(() => {
  // Never log database errors, queries, URLs, verifier values or password-file contents.
  process.stderr.write(
    'Runtime role was not prepared; inspect the disposable target privately.\n',
  );
  process.exitCode = 1;
});
