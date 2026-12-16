import { NextRequest } from 'next/server';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { GET, POST } from '@/app/api/admin/settings/gmail/route';
import { readEmailProviderSettings } from '@/server/notifications/email-settings';
import {
  gmailScope,
  sendGmail,
  transmitGmail,
} from '@/server/notifications/gmail';

const mocks = vi.hoisted(() => ({
  owner: vi.fn(),
  get: vi.fn(),
  set: vi.fn(),
  update: vi.fn(),
  audit: vi.fn(),
  fetch: vi.fn(),
}));
vi.mock('server-only', () => ({}));
vi.mock('@netlify/blobs', () => ({
  getStore: () => ({ get: mocks.get, set: mocks.set }),
}));
vi.mock('@/server/auth/authorize', () => ({
  requireOwner: mocks.owner,
  authorizeOwnerAccess: (actor: unknown) => actor,
}));
vi.mock('@/server/auth/revalidate-actor', () => ({
  revalidateActorAfterLock: async () => ({
    actor: await mocks.owner(),
    now: new Date(),
  }),
}));
vi.mock('@/server/db/client', () => ({
  db: {
    transaction: async (fn: (tx: unknown) => Promise<unknown>) =>
      fn({
        update: () => ({
          set: (values: unknown) => ({ where: () => mocks.update(values) }),
        }),
        insert: () => ({ values: mocks.audit }),
      }),
  },
}));
vi.mock('@/server/notifications/email-destination', () => ({
  readOwnerEmailDestination: async () => ({
    id: 'primary',
    revision: 'current',
    email: 'shop@gmail.com',
  }),
}));
const origin = 'https://store.example';
const endpoint = origin + '/api/admin/settings/gmail';
const payload = {
  from: 'shop@gmail.com',
  to: ['owner@example.com'],
  subject: 'Pedido Güteli',
  text: 'Envío Q10',
};
beforeEach(() => {
  vi.resetAllMocks();
  for (const [key, value] of Object.entries({
    GUTELI_DEPLOY_CONTEXT: 'production',
    DEPLOYMENT_PLATFORM: 'netlify',
    EMAIL_PROVIDER_READY: 'true',
    EMAIL_PROVIDER: 'gmail',
    EMAIL_FROM: payload.from,
    GMAIL_CLIENT_ID: 'shop.apps.googleusercontent.com',
    GMAIL_CLIENT_SECRET: 'synthetic-only-secret-for-test',
    GMAIL_TOKEN_KEY: 'ab'.repeat(32),
    BETTER_AUTH_URL: origin,
  }))
    vi.stubEnv(key, value);
  mocks.owner.mockResolvedValue({
    sessionId: 'one',
    userId: 'user',
    role: 'OWNER',
    mfaVerifiedAt: new Date(),
  });
  vi.stubGlobal('fetch', mocks.fetch);
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});
async function start() {
  const response = await POST(
    new NextRequest(endpoint, { method: 'POST', headers: { origin } }),
  );
  const url = new URL((await response.json()).url);
  expect(url.origin).toBe('https://accounts.google.com');
  expect(url.searchParams.get('scope')).toBe('openid email ' + gmailScope);
  expect(url.searchParams.get('redirect_uri')).toBe(endpoint);
  expect(url.searchParams.get('code_challenge_method')).toBe('S256');
  expect(url.searchParams.get('access_type')).toBe('offline');
  const cookie = response.headers.get('set-cookie')!;
  expect(cookie).toContain('HttpOnly');
  return new NextRequest(
    endpoint + '?code=synthetic&state=' + url.searchParams.get('state'),
    { headers: { cookie: cookie.split(';')[0] } },
  );
}
function google(email: string) {
  mocks.fetch
    .mockResolvedValueOnce(
      Response.json({
        access_token: 'access',
        refresh_token: 'private-grant',
        scope: gmailScope,
      }),
    )
    .mockResolvedValueOnce(Response.json({ email, email_verified: true }))
    .mockResolvedValueOnce(Response.json({ id: 'testmessage' }));
}
it('binds consent to the owner, stores encrypted offline access and sends a new message using a refreshed token', async () => {
  google(payload.from);
  const response = await GET(await start());
  expect(response.headers.get('location')).toBe(
    origin + '/admin/settings?gmail=connected',
  );
  expect(mocks.update).toHaveBeenCalledWith(
    expect.objectContaining({ enabled: true, verifiedAt: expect.any(Date) }),
  );
  const encrypted = mocks.set.mock.calls[0][1];
  expect(encrypted).not.toContain('private-grant');
  mocks.get.mockResolvedValue(encrypted);
  mocks.fetch
    .mockResolvedValueOnce(Response.json({ access_token: 'renewed' }))
    .mockResolvedValueOnce(Response.json({ id: 'order1' }));
  const config = readEmailProviderSettings();
  if (config?.EMAIL_PROVIDER !== 'gmail') throw new Error();
  expect(await sendGmail(config, payload)).toEqual({
    kind: 'accepted',
    providerMessageId: 'order1',
  });
  expect(mocks.fetch.mock.calls[3][1].body.get('refresh_token')).toBe(
    'private-grant',
  );
  const sent = mocks.fetch.mock.calls[4][1];
  expect(sent.headers.Authorization).toBe('Bearer renewed');
  expect(
    Buffer.from(JSON.parse(sent.body).raw, 'base64url').toString(),
  ).toContain('To: owner@example.com');
});
it('rejects a different session, expired MFA and foreign origins before contacting Google', async () => {
  const req = await start();
  mocks.owner.mockResolvedValue({
    sessionId: 'other',
    mfaVerifiedAt: new Date(),
  });
  expect((await GET(req)).headers.get('location')).toContain('gmail=invalid');
  expect(
    (
      await POST(
        new NextRequest(endpoint, {
          method: 'POST',
          headers: { origin: 'https://other.example' },
        }),
      )
    ).status,
  ).toBe(403);
  mocks.owner.mockResolvedValue({
    sessionId: 'one',
    mfaVerifiedAt: new Date(0),
  });
  expect(
    (
      await POST(
        new NextRequest(endpoint, { method: 'POST', headers: { origin } }),
      )
    ).status,
  ).toBe(403);
  expect(mocks.fetch).not.toHaveBeenCalled();
});
it('prevents a different mailbox from activating notifications', async () => {
  google('other@gmail.com');
  expect((await GET(await start())).headers.get('location')).toContain(
    'gmail=failed',
  );
  expect(mocks.set).not.toHaveBeenCalled();
  expect(mocks.update).not.toHaveBeenCalled();
});
it('stops on ambiguous sends and distinguishes quota from rejection', async () => {
  for (const [status, kind] of [
    [503, 'unknown'],
    [429, 'retryable'],
    [400, 'permanent_failure'],
  ] as const) {
    mocks.fetch.mockResolvedValueOnce(new Response(null, { status }));
    expect((await transmitGmail(payload, 'test')).kind).toBe(kind);
  }
  mocks.fetch.mockRejectedValueOnce(new Error('offline'));
  expect((await transmitGmail(payload, 'test')).kind).toBe('unknown');
});
