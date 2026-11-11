import { describe, expect, it } from 'vitest';

import { validateRuntimeRoleTarget } from '../../scripts/database/runtime-role';

describe('runtime role disposable database boundary', () => {
  const target = {
    kind: 'local-test' as const,
    hostname: '127.0.0.1',
    database: 'guteli_test',
    role: 'guteli_runtime_test',
    marker: 'guteli-runtime-role-test:local',
  };

  it('accepts only the explicitly marked local test database', () => {
    expect(() =>
      validateRuntimeRoleTarget(
        'postgresql://operator:synthetic@127.0.0.1:5432/guteli_test',
        target,
        { database: 'guteli_test', marker: target.marker },
      ),
    ).not.toThrow();
  });

  it.each([
    ['postgresql://operator:synthetic@127.0.0.1:5432/guteli', target],
    ['postgresql://operator:synthetic@remote.example/guteli_test', target],
    ['postgresql://operator:synthetic@127.0.0.1:6543/guteli_test', target],
    [
      'postgresql://operator:synthetic@127.0.0.1:5432/guteli_test?host=remote.example',
      target,
    ],
    [
      'postgresql://operator:synthetic@127.0.0.1:5432/guteli_test?sslmode=require&sslmode=disable',
      target,
    ],
    [
      'postgresql://operator:synthetic@127.0.0.1:5432/guteli_test',
      { ...target, role: 'operator' },
    ],
  ])(
    'rejects a database, endpoint or role outside the disposable assignment',
    (url, input) => {
      expect(() =>
        validateRuntimeRoleTarget(url, input, {
          database: 'guteli_test',
          marker: target.marker,
        }),
      ).toThrow('Invalid disposable database target');
    },
  );

  it('rejects an unmarked database even when hostname and name match', () => {
    expect(() =>
      validateRuntimeRoleTarget(
        'postgresql://operator:synthetic@127.0.0.1:5432/guteli_test',
        target,
        { database: 'guteli_test', marker: null },
      ),
    ).toThrow('Invalid disposable database target');
  });

  it('rejects production, pooled or unverified Neon assignments', () => {
    const neon = {
      ...target,
      kind: 'neon-test' as const,
      hostname: 'ep-isolated-test.us-east-1.aws.neon.tech',
      database: 'guteli_test',
      branchId: 'br-isolated-test',
      marker: 'guteli-runtime-role-test:br-isolated-test',
    };
    const identity = {
      database: neon.database,
      marker: neon.marker,
      branchId: neon.branchId,
    };
    const url = `postgresql://operator:synthetic@${neon.hostname}/guteli_test?sslmode=verify-full`;
    expect(() => validateRuntimeRoleTarget(url, neon, identity)).not.toThrow();
    expect(() =>
      validateRuntimeRoleTarget(
        url.replace('verify-full', 'require'),
        neon,
        identity,
      ),
    ).toThrow();
    expect(() =>
      validateRuntimeRoleTarget(
        url,
        { ...neon, branchId: 'br-ancient-frog-bc5lavdb' },
        identity,
      ),
    ).toThrow();
    expect(() =>
      validateRuntimeRoleTarget(url, neon, {
        ...identity,
        branchId: 'br-different',
      }),
    ).toThrow();
    expect(() =>
      validateRuntimeRoleTarget(
        url.replace('ep-isolated-test.', 'ep-isolated-test-pooler.'),
        {
          ...neon,
          hostname: 'ep-isolated-test-pooler.us-east-1.aws.neon.tech',
        },
        identity,
      ),
    ).toThrow();
  });
});
