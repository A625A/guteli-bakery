import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { spawnSync } from 'node:child_process';
import { afterEach, expect, it } from 'vitest';

const roots: string[] = [];
afterEach(async () => {
  await Promise.all(
    roots.splice(0).map((root) => rm(root, { recursive: true, force: true })),
  );
});

it.each([false, true])(
  'rejects secret exposure in client chunks (exposed=%s) without logging the secret',
  async (exposed) => {
    const root = await mkdtemp(join(tmpdir(), 'guteli-client-secret-check-'));
    roots.push(root);
    const secret = 'synthetic-private-canary-never-print-this-value';
    await writeFile(
      join(root, 'chunk.js'),
      exposed
        ? `export const leaked = ${JSON.stringify(secret)}`
        : 'export const publicValue = true',
    );
    const result = spawnSync(
      process.execPath,
      ['scripts/check-client-secrets.mjs', root],
      {
        cwd: process.cwd(),
        encoding: 'utf8',
        env: { ...process.env, BETTER_AUTH_SECRET: secret },
      },
    );
    expect(result.status).toBe(exposed ? 1 : 0);
    expect(`${result.stdout}${result.stderr}`).not.toContain(secret);
    if (exposed) expect(result.stderr).toContain('BETTER_AUTH_SECRET');
  },
);
