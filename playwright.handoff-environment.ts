import { appendFileSync, mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';

export const handoffSecurity = {
  RATE_LIMIT_SECRET: 'playwright-handoff-rate-secret-32-bytes',
  RECEIPT_TOKEN_SECRET: 'playwright-handoff-receipt-secret-32-bytes',
  TRUSTED_PROXY_HOPS: '1',
};

export function createHandoffEnvironment(label: string) {
  const uploadsRoot = mkdtempSync(
    join(tmpdir(), `guteli-playwright-${label}-`),
  );
  const uploadsStateFile = join(
    tmpdir(),
    `guteli-playwright-roots-${label}-${process.pid}.txt`,
  );

  appendFileSync(uploadsStateFile, `${uploadsRoot}\n`, { mode: 0o600 });

  return { uploadsRoot, uploadsStateFile };
}
