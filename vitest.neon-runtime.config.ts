import { fileURLToPath } from 'node:url';
import { defineConfig } from 'vitest/config';

// Intentionally separate from destructive local integration configuration.
if (process.env.RUNTIME_ROLE_SECURITY_TESTS !== 'true')
  throw new Error('Explicit disposable Neon test acknowledgment required');

export default defineConfig({
  resolve: { alias: { '@': fileURLToPath(new URL('./src', import.meta.url)) } },
  test: {
    environment: 'node',
    include: ['tests/external/neon-runtime-role.test.ts'],
    setupFiles: ['./src/test/setup.ts'],
    fileParallelism: false,
    testTimeout: 120_000,
  },
});
