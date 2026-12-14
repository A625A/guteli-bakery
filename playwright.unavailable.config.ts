import { defineConfig, devices } from '@playwright/test';
import {
  createHandoffEnvironment,
  handoffSecurity,
} from './playwright.handoff-environment';
import { requireTestDatabaseUrl } from './src/test/database-url';

const databaseUrlTest = requireTestDatabaseUrl(
  process.env.DATABASE_URL_TEST,
  'unavailable handoff tests',
);
const { uploadsRoot, uploadsStateFile } =
  createHandoffEnvironment('unavailable');

export default defineConfig({
  testDir: './tests/handoff',
  testMatch: ['unavailable.spec.ts', 'unavailable-product.spec.ts'],
  workers: 1,
  retries: process.env.CI ? 2 : 0,
  reporter: 'list',
  globalTeardown: './playwright.global-teardown.mjs',
  metadata: { uploadsStateFile },
  use: {
    baseURL: 'http://127.0.0.1:3102',
    trace: 'on-first-retry',
  },
  webServer: {
    command:
      'node scripts/reset-test-database.mjs && npm run db:migrate && npm run db:seed && npm run dev -- --hostname 127.0.0.1 --port 3102',
    url: 'http://127.0.0.1:3102',
    reuseExistingServer: false,
    env: {
      ...handoffSecurity,
      NEXT_PUBLIC_DEMO_MODE: 'false',
      NEXT_PUBLIC_WHATSAPP_DESTINATION: '50255555555',
      COMMERCIAL_ORDERS_ENABLED: 'true', // Existing checkout regression scenarios only.
      DATABASE_URL: databaseUrlTest,
      DATABASE_URL_TEST: databaseUrlTest,
      UPLOADS_ROOT: uploadsRoot,
    },
  },
  projects: [{ name: 'chromium', use: { ...devices['Desktop Chrome'] } }],
});
