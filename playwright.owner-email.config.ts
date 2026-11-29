import { defineConfig, devices } from '@playwright/test';
import { join } from 'node:path';

import base from './playwright.config';
import { ownerEmailTestEnv } from './tests/support/owner-email-fixture';

const server = base.webServer as { env: Record<string, string> };
const testDatabase = new URL(server.env.DATABASE_URL);
if (
  testDatabase.hostname !== '127.0.0.1' ||
  testDatabase.search ||
  testDatabase.hash
)
  throw new Error(
    'Owner email browser checks require a disposable loopback database with no connection overrides.',
  );

const origin = 'http://127.0.0.1:3228';
const preview = process.env.OWNER_EMAIL_PREVIEW === 'true';
const mailbox = join(
  String(base.metadata?.guteliUploadsRoot),
  'fake-email.jsonl',
);

export default defineConfig({
  ...base,
  testDir: './tests/owner-email-browser',
  projects: [
    {
      name: preview ? 'owner-email-preview' : 'owner-email-mobile',
      use: preview ? devices['Desktop Chrome'] : devices['Pixel 7'],
    },
  ],
  use: {
    baseURL: origin,
    trace: 'retain-on-failure',
    extraHTTPHeaders: { 'x-nf-client-connection-ip': '198.51.100.50' },
  },
  webServer: {
    command:
      'node scripts/reset-test-database.mjs && npm run db:migrate && npm run db:seed && node --conditions=react-server --import tsx tests/support/seed-admin-owner.ts && NODE_OPTIONS=--import=./tests/support/mock-owner-email.mjs npm run dev -- --hostname 127.0.0.1 --port 3228',
    url: origin,
    reuseExistingServer: false,
    timeout: 120_000,
    env: {
      ...server.env,
      ...ownerEmailTestEnv,
      DATABASE_URL_UNPOOLED: server.env.DATABASE_URL,
      OWNER_EMAIL_TEST_MAILBOX: mailbox,
      BETTER_AUTH_URL: origin,
      NETLIFY: 'true',
      CONTEXT: preview ? 'deploy-preview' : 'production',
      COMMERCIAL_ORDERS_ENABLED: 'false',
      EMAIL_NOTIFICATIONS_ENABLED: 'false',
      EMAIL_TEST_CONFIRMED: 'false',
      NEXT_PUBLIC_DEMO_MODE: 'true',
      PAYMENTS_ENABLED: 'false',
      DELIVERY_MAPS_ENABLED: 'false',
      DELIVERY_COVERAGE_ENABLED: 'false',
      WHATSAPP_NOTIFICATIONS_ENABLED: 'false',
      WHATSAPP_WEBHOOKS_ENABLED: 'false',
      WHATSAPP_AUTOMATION_AUTHORIZED: 'false',
    },
  },
  expect: { timeout: 15_000 },
  timeout: 120_000,
});
