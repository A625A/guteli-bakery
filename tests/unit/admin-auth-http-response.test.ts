import { beforeEach, describe, expect, it, vi } from 'vitest';

const handlers = vi.hoisted(() => ({
  GET: vi.fn(),
  POST: vi.fn(),
}));

vi.mock('server-only', () => ({}));
vi.mock('better-auth/next-js', () => ({ toNextJsHandler: () => handlers }));
vi.mock('@/server/auth/auth', () => ({
  auth: {
    $context: Promise.resolve({
      authCookies: { sessionToken: { name: 'test.session_token' } },
    }),
  },
}));

import { GET, POST } from '@/app/api/auth/[...all]/route';

beforeEach(() => {
  vi.resetAllMocks();
});

describe('the browser authentication response', () => {
  it('keeps a session token in its HttpOnly cookie and removes it from JSON', async () => {
    handlers.POST.mockResolvedValue(
      Response.json(
        { token: 'synthetic-session-token', user: { id: 'fixture' } },
        {
          headers: {
            'set-cookie':
              'test.session_token=synthetic-cookie; Path=/; Secure; HttpOnly; SameSite=Lax',
            'content-length': '999',
          },
        },
      ),
    );
    const response = await POST(
      new Request('https://example.test/api/auth/two-factor/verify-totp', {
        method: 'POST',
        body: '{"code":"012345"}',
      }),
    );
    expect(response.status).toBe(200);
    expect(response.headers.get('set-cookie')).toContain('Secure; HttpOnly');
    expect(response.headers.get('content-length')).toBeNull();
    expect(await response.json()).toEqual({ user: { id: 'fixture' } });
  });

  it('omits nested credentials from GET responses without removing session state', async () => {
    handlers.GET.mockResolvedValue(
      Response.json({
        session: { token: 'synthetic-session-token', persistent: true },
        user: { id: 'fixture' },
      }),
    );
    const response = await GET(
      new Request('https://example.test/api/auth/get-session'),
    );
    expect(await response.json()).toEqual({
      session: { persistent: true },
      user: { id: 'fixture' },
    });
  });

  it('retains the MFA challenge and deliberate one-time enrollment payload', async () => {
    for (const payload of [
      { twoFactorRedirect: true },
      {
        totpURI: 'otpauth://fixture',
        backupCodes: ['synthetic-recovery-code'],
      },
    ]) {
      handlers.POST.mockResolvedValue(Response.json(payload));
      const response = await POST(
        new Request('https://example.test/api/auth/fixture', {
          method: 'POST',
        }),
      );
      expect(await response.json()).toEqual(payload);
    }
  });

  it('preserves structured auth errors and their retry headers', async () => {
    const error = { code: 'LOGIN_THROTTLED', message: 'Try again later' };
    handlers.POST.mockResolvedValue(
      Response.json(error, { status: 429, headers: { 'retry-after': '60' } }),
    );
    const response = await POST(
      new Request('https://example.test/api/auth/sign-in/email', {
        method: 'POST',
      }),
    );
    expect(response.status).toBe(429);
    expect(response.headers.get('retry-after')).toBe('60');
    expect(await response.json()).toEqual(error);
  });
});
