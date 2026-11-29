import { readdir, readFile } from 'node:fs/promises';
import { resolve, relative, join } from 'node:path';

const privateKeys = [
  'BETTER_AUTH_SECRET',
  'RATE_LIMIT_SECRET',
  'RECEIPT_TOKEN_SECRET',
  'DATABASE_URL',
  'DATABASE_URL_UNPOOLED',
  'RESEND_API_KEY',
  'EMAIL_FROM',
  'WHATSAPP_ACCESS_TOKEN',
  'WHATSAPP_APP_SECRET',
  'WHATSAPP_VERIFY_TOKEN',
];
const secrets = privateKeys.flatMap((name) => {
  const value = process.env[name];
  return value && value.length >= 16 ? [{ name, value }] : [];
});
const root = resolve(process.argv[2] ?? '.next/static');

async function scan(directory) {
  let count = 0;
  for (const entry of await readdir(directory, { withFileTypes: true })) {
    const path = join(directory, entry.name);
    if (entry.isDirectory()) count += await scan(path);
    else if (entry.isFile() && /\.(?:js|json|map|css|html)$/.test(entry.name)) {
      count++;
      const content = await readFile(path, 'utf8');
      for (const { name, value } of secrets) {
        if (!content.includes(value)) continue;
        console.error(
          `Private configuration ${name} found in client file ${relative(root, path)}.`,
        );
        process.exitCode = 1;
      }
    }
  }
  return count;
}

try {
  if (!secrets.length) throw new Error('No private canaries configured.');
  const files = await scan(root);
  if (!files) throw new Error('No client chunks found.');
  if (!process.exitCode)
    console.log(
      `Checked ${files} client files; no supplied private values found.`,
    );
} catch {
  console.error(
    'Client secret check unavailable: supply private canaries and a completed client build.',
  );
  process.exitCode = 1;
}
