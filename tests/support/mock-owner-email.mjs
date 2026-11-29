import { randomUUID } from 'node:crypto';
import { appendFileSync } from 'node:fs';

// Loaded only by the dedicated local Playwright runner. Never forward a Resend request.
const originalFetch = globalThis.fetch;
globalThis.fetch = async (input, init) => {
  const url = new URL(
    typeof input === 'string' || input instanceof URL ? input : input.url,
  );
  if (url.hostname !== 'api.resend.com') return originalFetch(input, init);
  const request = new Request(input, init);
  if (
    url.href !== 'https://api.resend.com/emails' ||
    request.headers.get('authorization') !==
      'Bearer re_synthetic_phase02_no_real_network' ||
    !process.env.OWNER_EMAIL_TEST_MAILBOX
  )
    return new Response(null, { status: 403 });
  const message = await request.json();
  appendFileSync(
    process.env.OWNER_EMAIL_TEST_MAILBOX,
    JSON.stringify(message) + '\n',
    { mode: 0o600 },
  );
  return message.to.includes('unavailable@example.test')
    ? new Response(null, { status: 503 })
    : Response.json({ id: 'mock-' + randomUUID() });
};
