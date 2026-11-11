import { describe, expect, it, vi } from 'vitest';
import type { PoolClient } from 'pg';
import { initializeNeonTestRolePassword } from '../../scripts/database/runtime-role-credential';

const target = {
  kind: 'neon-test' as const,
  hostname: 'ep-isolated-test.us-east-1.aws.neon.tech',
  database: 'guteli',
  role: 'guteli_runtime_test_example',
  branchId: 'br-isolated-test',
  marker: 'guteli-runtime-role-test:br-isolated-test',
};
const password = 'synthetic-random-password-at-least-32-bytes';
function client() {
  return {
    query: vi.fn(async (sql: string) => ({
      rows: sql.includes('current_database()')
        ? [
            {
              database: target.database,
              marker: target.marker,
              branchId: target.branchId,
            },
          ]
        : sql.includes('FROM pg_roles')
          ? [
              {
                rolsuper: false,
                rolcreatedb: false,
                rolcreaterole: false,
                rolbypassrls: false,
                membership_count: 0,
              },
            ]
          : [],
    })),
  };
}
describe('Neon disposable credential initialization', () => {
  it('binds the password without putting it into SQL text and clears local settings at commit', async () => {
    const connection = client();
    await initializeNeonTestRolePassword(connection as unknown as PoolClient, {
      connectionString: `postgresql://operator@${target.hostname}/guteli?sslmode=verify-full`,
      target,
      password,
    });
    const calls = connection.query.mock.calls as unknown as [
      string,
      unknown[],
    ][];
    expect(calls.some(([sql]) => sql.includes(password))).toBe(false);
    expect(
      calls.some(
        ([sql, values]) =>
          sql.includes('set_config') && values?.includes(password),
      ),
    ).toBe(true);
    expect(calls.at(-1)?.[0]).toBe('COMMIT');
  });
  it('rejects production branch identity before changing credentials', async () => {
    const connection = client();
    await expect(
      initializeNeonTestRolePassword(connection as unknown as PoolClient, {
        connectionString: `postgresql://operator@${target.hostname}/guteli?sslmode=verify-full`,
        target: { ...target, branchId: 'br-ancient-frog-bc5lavdb' },
        password,
      }),
    ).rejects.toThrow();
    expect(connection.query.mock.calls.some(([sql]) => sql === 'BEGIN')).toBe(
      false,
    );
  });
});
