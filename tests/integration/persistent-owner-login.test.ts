import { join } from 'node:path';
import { randomUUID } from 'node:crypto';

import { base32 } from '@better-auth/utils/base32';
import { eq } from 'drizzle-orm';
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';
import { Pool } from 'pg';
import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest';

vi.hoisted(() => {
  process.env.BETTER_AUTH_SECRET =
    'persistent-auth-test-secret-at-least-32-bytes';
  process.env.BETTER_AUTH_URL = 'http://localhost:3000';
  process.env.RATE_LIMIT_SECRET =
    'persistent-rate-test-secret-at-least-32-bytes';
  process.env.TRUSTED_PROXY_HOPS = '1';
});
vi.mock('server-only', () => ({}));

import { POST } from '@/app/api/auth/[...all]/route';
import { GET as getAdminUsers } from '@/app/api/admin/users/route';
import { POST as securityPost } from '@/app/api/admin/security/route';
import { auth } from '@/server/auth/auth';
import { requireAdmin } from '@/server/auth/authorize';
import { listAccountAccess } from '@/server/auth/account-security';
import { getAdminSessionAccess } from '@/server/auth/admin-page-access';
import { requireRecentReauthentication } from '@/server/auth/reauth';
import { provisionOwner } from '@/server/auth/provision-owner';
import { updateAdminUser } from '@/server/auth/admin-users';
import { recordManualPayment } from '@/server/orders/verify-payment';
import {
  adminTrustedDevice,
  orders,
  orderPaymentEvents,
  twoFactor,
  session,
  user,
  verification,
} from '@/server/db/schema';
import { requireTestDatabaseUrl } from '@/test/database-url';

const pool = new Pool({
  connectionString: requireTestDatabaseUrl(
    process.env.DATABASE_URL_TEST,
    'persistent owner login defensive regressions',
  ),
});
const db = drizzle({ client: pool });
const HOUR = 60 * 60 * 1000;
const DAY = 24 * HOUR;
vi.setConfig({ testTimeout: 15_000, hookTimeout: 15_000 });

type StoredCookie = { name: string; value: string; attributes: string[] };
class Cookies {
  private readonly values = new Map<string, StoredCookie>();

  absorb(response: Response) {
    for (const header of response.headers.getSetCookie()) {
      const [pair, ...attributes] = header.split(';');
      const separator = pair.indexOf('=');
      const name = pair.slice(0, separator);
      const value = pair.slice(separator + 1);
      if (
        !value ||
        attributes.some((part) => part.trim().toLowerCase() === 'max-age=0')
      )
        this.values.delete(name);
      else this.values.set(name, { name, value, attributes });
    }
  }

  header() {
    return [...this.values.values()]
      .map(({ name, value }) => `${name}=${value}`)
      .join('; ');
  }

  headers() {
    return new Headers({
      cookie: this.header(),
      origin: 'http://localhost:3000',
    });
  }

  matching(suffix: string) {
    return [...this.values.values()].find(({ name }) =>
      name.endsWith(`.${suffix}`),
    );
  }

  copy(keep: (cookie: StoredCookie) => boolean = () => true) {
    const copied = new Cookies();
    for (const cookie of this.values.values())
      if (keep(cookie)) copied.values.set(cookie.name, structuredClone(cookie));
    return copied;
  }

  afterBrowserRestart() {
    return this.copy(({ attributes }) =>
      attributes.some((part) => /^\s*(max-age|expires)=/i.test(part)),
    );
  }

  trustOnly() {
    return this.copy(({ name }) => name.endsWith('.trust_device'));
  }

  withInvalidTrustCookie() {
    const copied = this.copy();
    const cookie = copied.matching('trust_device');
    if (!cookie) throw new Error('Synthetic trust cookie missing');
    copied.values.set(cookie.name, {
      ...cookie,
      value: 'invalid-device-cookie',
    });
    return copied;
  }
}

async function post(
  path: string,
  body: Record<string, unknown>,
  cookies: Cookies,
) {
  const response = await POST(
    new Request(`http://localhost:3000/api/auth/${path}`, {
      method: 'POST',
      headers: {
        'content-type': 'application/json',
        cookie: cookies.header(),
        origin: 'http://localhost:3000',
        'x-forwarded-for': '198.51.100.70',
      },
      body: JSON.stringify(body),
    }),
  );
  cookies.absorb(response);
  return response;
}

async function enrolledOwner() {
  const email = 'persistent-owner@example.test';
  const initial = 'synthetic-owner-setup-password-long-enough';
  const password = 'synthetic-owner-changed-password-long-enough';
  await provisionOwner({
    email,
    name: 'Propietaria sintética',
    password: initial,
  });
  const cookies = new Cookies();
  expect(
    (await post('sign-in/email', { email, password: initial }, cookies)).status,
  ).toBe(200);
  expect(
    (
      await post(
        'change-password',
        { currentPassword: initial, newPassword: password },
        cookies,
      )
    ).status,
  ).toBe(200);
  const enabled = await post(
    'two-factor/enable',
    { method: 'totp', password },
    cookies,
  );
  expect(enabled.status).toBe(200);
  const enrollment = (await enabled.json()) as {
    totpURI: string;
    backupCodes: string[];
  };
  const encoded = new URL(enrollment.totpURI).searchParams.get('secret');
  const secret = new TextDecoder().decode(base32.decode(encoded!));
  const code = await auth.api.generateTOTP({ body: { secret } });
  expect((await post('two-factor/verify-totp', code, cookies)).status).toBe(
    200,
  );
  const [owner] = await db
    .select({ id: user.id })
    .from(user)
    .where(eq(user.email, email));
  return {
    email,
    password,
    secret,
    backupCodes: enrollment.backupCodes,
    cookies,
    userId: owner.id,
  };
}
type Owner = Awaited<ReturnType<typeof enrolledOwner>>;

async function beginLogin(
  owner: Owner,
  cookies = new Cookies(),
  rememberMe?: boolean,
) {
  const response = await post(
    'sign-in/email',
    {
      email: owner.email,
      password: owner.password,
      ...(rememberMe === undefined ? {} : { rememberMe }),
    },
    cookies,
  );
  expect(response.status).toBe(200);
  return {
    cookies,
    response,
    body: (await response.json()) as { twoFactorRedirect?: boolean },
  };
}

async function verifiedLogin(
  owner: Owner,
  options: { rememberMe?: boolean; trustDevice?: boolean } = {},
) {
  const login = await beginLogin(owner, new Cookies(), options.rememberMe);
  expect(login.body.twoFactorRedirect).toBe(true);
  const code = await auth.api.generateTOTP({ body: { secret: owner.secret } });
  const response = await post(
    'two-factor/verify-totp',
    {
      ...code,
      ...(options.trustDevice === undefined
        ? {}
        : { trustDevice: options.trustDevice }),
    },
    login.cookies,
  );
  expect(response.status).toBe(200);
  return login.cookies;
}

async function storedSession(cookies: Cookies) {
  const access = await getAdminSessionAccess(cookies.headers());
  expect(access.policy).toBe('ALLOWED');
  if (access.policy !== 'ALLOWED')
    throw new Error('Synthetic session unavailable');
  const [stored] = await db
    .select()
    .from(session)
    .where(eq(session.id, access.principal.sessionId));
  return stored;
}

async function manageAccess(
  cookies: Cookies,
  change: Record<string, unknown>,
  origin = 'http://localhost:3000',
) {
  return securityPost(
    new Request('http://localhost:3000/api/admin/security', {
      method: 'POST',
      headers: {
        ...Object.fromEntries(cookies.headers()),
        origin,
        'content-type': 'application/json',
      },
      body: JSON.stringify(change),
    }),
  );
}

function advanceTo(time: number) {
  vi.useFakeTimers({ toFake: ['Date'] });
  vi.setSystemTime(time);
}

beforeEach(async () => {
  await pool.query('DROP SCHEMA public CASCADE');
  await pool.query('DROP SCHEMA IF EXISTS drizzle CASCADE');
  await pool.query('CREATE SCHEMA public');
  await migrate(db, { migrationsFolder: join(process.cwd(), 'drizzle') });
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});
afterAll(() => pool.end());

describe('explicit persistent owner sessions', () => {
  it.each([undefined, false])(
    'keeps rememberMe=%s short, browser-only and without device trust',
    async (rememberMe) => {
      const owner = await enrolledOwner();
      const cookies = await verifiedLogin(owner, { rememberMe });
      const stored = await storedSession(cookies);
      expect(
        stored.expiresAt.getTime() - stored.createdAt.getTime(),
      ).toBeLessThanOrEqual(8 * HOUR + 1000);
      expect(cookies.matching('session_token')?.attributes.join(';')).toMatch(
        /httponly/i,
      );
      expect(cookies.matching('session_token')?.attributes.join(';')).toMatch(
        /samesite=lax/i,
      );
      expect(
        cookies.matching('session_token')?.attributes.join(';'),
      ).not.toMatch(/max-age=|expires=/i);
      expect(cookies.matching('trust_device')).toBeUndefined();
      await expect(
        getAdminSessionAccess(cookies.afterBrowserRestart().headers()),
      ).resolves.toMatchObject({ policy: 'UNAUTHENTICATED' });
    },
  );

  it('survives a browser restart only after explicit seven-day opt-in and expires on the server', async () => {
    const owner = await enrolledOwner();
    const cookies = await verifiedLogin(owner, { rememberMe: true });
    const stored = await storedSession(cookies);
    expect(
      stored.expiresAt.getTime() - stored.createdAt.getTime(),
    ).toBeGreaterThan(7 * DAY - 5000);
    expect(
      stored.expiresAt.getTime() - stored.createdAt.getTime(),
    ).toBeLessThanOrEqual(7 * DAY + 1000);
    expect(cookies.matching('session_token')?.attributes.join(';')).toMatch(
      /max-age=60480\d/i,
    );
    await expect(
      getAdminSessionAccess(cookies.afterBrowserRestart().headers()),
    ).resolves.toMatchObject({ policy: 'ALLOWED' });
    advanceTo(stored.expiresAt.getTime() + 1);
    await expect(
      getAdminSessionAccess(cookies.headers()),
    ).resolves.not.toMatchObject({ policy: 'ALLOWED' });
  });

  it('requires a new factor after eight hours on an untrusted persistent session without extending its absolute expiry', async () => {
    const owner = await enrolledOwner();
    const cookies = await verifiedLogin(owner, { rememberMe: true });
    const stored = await storedSession(cookies);
    advanceTo(stored.mfaVerifiedAt!.getTime() + 8 * HOUR + 1);
    await expect(
      getAdminSessionAccess(cookies.headers()),
    ).resolves.not.toMatchObject({ policy: 'ALLOWED' });
    expect(
      await db
        .select({ id: session.id })
        .from(session)
        .where(eq(session.id, stored.id)),
    ).toHaveLength(1);
    const code = await auth.api.generateTOTP({
      body: { secret: owner.secret },
    });
    expect((await post('two-factor/verify-totp', code, cookies)).status).toBe(
      200,
    );
    const refreshed = await storedSession(cookies);
    expect(refreshed.expiresAt.getTime()).toBe(stored.expiresAt.getTime());
    expect(refreshed.mfaVerifiedAt!.getTime()).toBeGreaterThan(
      stored.mfaVerifiedAt!.getTime(),
    );
  });

  it('revokes the stored persistent session on logout, including copied cookies', async () => {
    const owner = await enrolledOwner();
    const cookies = await verifiedLogin(owner, { rememberMe: true });
    const copied = cookies.copy();
    expect((await post('sign-out', {}, cookies)).status).toBe(200);
    await expect(
      getAdminSessionAccess(copied.headers()),
    ).resolves.toMatchObject({ policy: 'UNAUTHENTICATED' });
  });

  it('keeps a persistent session revoked when logout and factor renewal run concurrently', async () => {
    const owner = await enrolledOwner();
    const cookies = await verifiedLogin(owner, { rememberMe: true });
    const stored = await storedSession(cookies);
    advanceTo(stored.mfaVerifiedAt!.getTime() + 8 * HOUR + 1);
    const code = await auth.api.generateTOTP({
      body: { secret: owner.secret },
    });
    const [logout, renewal] = await Promise.all([
      post('sign-out', {}, cookies.copy()),
      post('two-factor/verify-totp', code, cookies.copy()),
    ]);
    expect(logout.status).toBe(200);
    expect([200, 401]).toContain(renewal.status);
    await expect(
      getAdminSessionAccess(cookies.headers()),
    ).resolves.toMatchObject({ policy: 'UNAUTHENTICATED' });
    expect(
      await db
        .select({ id: session.id })
        .from(session)
        .where(eq(session.id, stored.id)),
    ).toHaveLength(0);
  });
});

describe('explicit trusted devices', () => {
  it('accepts a verified remembered device only after a correct password and never treats it as fresh MFA', async () => {
    const owner = await enrolledOwner();
    const trusted = await verifiedLogin(owner, { trustDevice: true });
    expect(trusted.matching('trust_device')).toBeDefined();
    const incorrectPassword = trusted.trustOnly();
    expect(
      (
        await post(
          'sign-in/email',
          { email: owner.email, password: 'synthetic-incorrect-password' },
          incorrectPassword,
        )
      ).status,
    ).toBe(401);
    expect(incorrectPassword.matching('session_token')).toBeUndefined();
    const next = await beginLogin(owner, trusted.trustOnly());
    expect(next.body.twoFactorRedirect).not.toBe(true);
    const stored = await storedSession(next.cookies);
    expect(stored.mfaVerifiedAt).toBeNull();
    await expect(
      requireRecentReauthentication(600, next.cookies.headers()),
    ).rejects.toMatchObject({ code: 'REAUTHENTICATION_REQUIRED' });
    const code = await auth.api.generateTOTP({
      body: { secret: owner.secret },
    });
    expect(
      (await post('two-factor/verify-totp', code, next.cookies)).status,
    ).toBe(200);
    await expect(
      requireRecentReauthentication(600, next.cookies.headers()),
    ).resolves.toMatchObject({ userId: owner.userId });
  });

  it('requires MFA on a new browser despite matching network metadata', async () => {
    const owner = await enrolledOwner();
    await verifiedLogin(owner, { trustDevice: true });
    const freshBrowser = await beginLogin(owner);
    expect(freshBrowser.body.twoFactorRedirect).toBe(true);
    await expect(
      getAdminSessionAccess(freshBrowser.cookies.headers()),
    ).resolves.not.toMatchObject({ policy: 'ALLOWED' });
  });

  it('preserves the account factor lockout during trusted-session step-up and accepts renewal after it expires', async () => {
    const owner = await enrolledOwner();
    const trusted = await verifiedLogin(owner, { trustDevice: true });
    const login = await beginLogin(owner, trusted.trustOnly());
    const lockedUntil = new Date(Date.now() + 15 * 60 * 1000);
    await db
      .update(twoFactor)
      .set({ failedVerificationCount: 10, lockedUntil })
      .where(eq(twoFactor.userId, owner.userId));
    const code = await auth.api.generateTOTP({
      body: { secret: owner.secret },
    });
    expect(
      (await post('two-factor/verify-totp', code, login.cookies)).status,
    ).toBe(429);
    expect((await storedSession(login.cookies)).mfaVerifiedAt).toBeNull();
    advanceTo(lockedUntil.getTime() + 1);
    const renewedCode = await auth.api.generateTOTP({
      body: { secret: owner.secret },
    });
    expect(
      (await post('two-factor/verify-totp', renewedCode, login.cookies)).status,
    ).toBe(200);
    expect((await storedSession(login.cookies)).mfaVerifiedAt).not.toBeNull();
  });

  it('does not authenticate an ordinary request or passwordless login from a copied device cookie alone', async () => {
    const owner = await enrolledOwner();
    const trusted = await verifiedLogin(owner, { trustDevice: true });
    const copiedDevice = trusted.trustOnly();
    await expect(
      getAdminSessionAccess(copiedDevice.headers()),
    ).resolves.toMatchObject({ policy: 'UNAUTHENTICATED' });
    expect(
      (await post('sign-in/email', { email: owner.email }, copiedDevice))
        .status,
    ).toBeGreaterThanOrEqual(400);
    expect(copiedDevice.matching('session_token')).toBeUndefined();
  });

  it('requires an actual MFA challenge for a malformed device cookie and a superseded native credential', async () => {
    const owner = await enrolledOwner();
    const trusted = await verifiedLogin(owner, { trustDevice: true });
    const malformed = await beginLogin(
      owner,
      trusted.trustOnly().withInvalidTrustCookie(),
    );
    expect(malformed.body.twoFactorRedirect).toBe(true);
    await expect(
      getAdminSessionAccess(malformed.cookies.headers()),
    ).resolves.toMatchObject({ policy: 'UNAUTHENTICATED' });
    const accepted = await beginLogin(owner, trusted.trustOnly());
    expect(accepted.body.twoFactorRedirect).not.toBe(true);
    const superseded = await beginLogin(owner, trusted.trustOnly());
    expect(superseded.body.twoFactorRedirect).toBe(true);
    expect(await db.select().from(adminTrustedDevice)).toHaveLength(1);
  });

  it('does not issue trust from backup-code recovery even when requested', async () => {
    const owner = await enrolledOwner();
    const login = await beginLogin(owner);
    const result = await post(
      'two-factor/verify-backup-code',
      { code: owner.backupCodes[0], trustDevice: true },
      login.cookies,
    );
    expect(result.status).toBeGreaterThanOrEqual(400);
    expect(login.cookies.matching('trust_device')).toBeUndefined();
    expect(
      await db
        .select({ identifier: verification.identifier })
        .from(verification)
        .then((rows) =>
          rows.filter(({ identifier }) =>
            identifier.startsWith('trust-device-'),
          ),
        ),
    ).toHaveLength(0);
  });

  it('requires MFA again after thirty-day trust expiry even if the old cookie is presented', async () => {
    const owner = await enrolledOwner();
    const trusted = await verifiedLogin(owner, {
      rememberMe: true,
      trustDevice: true,
    });
    const [device] = await db.select().from(adminTrustedDevice);
    expect(
      device.expiresAt.getTime() - device.createdAt.getTime(),
    ).toBeGreaterThan(30 * DAY - 5000);
    expect((await storedSession(trusted)).expiresAt).toEqual(device.expiresAt);
    expect(trusted.matching('session_token')?.attributes.join(';')).toMatch(
      /max-age=2592000/i,
    );
    advanceTo(device.expiresAt.getTime() - DAY);
    await expect(
      getAdminSessionAccess(trusted.afterBrowserRestart().headers()),
    ).resolves.toMatchObject({ policy: 'ALLOWED' });
    const rotated = await beginLogin(owner, trusted.trustOnly(), true);
    expect((await storedSession(rotated.cookies)).expiresAt).toEqual(
      device.expiresAt,
    );
    expect(rotated.body.twoFactorRedirect).not.toBe(true);
    expect((await db.select().from(adminTrustedDevice))[0].expiresAt).toEqual(
      device.expiresAt,
    );
    advanceTo(device.expiresAt.getTime() + 1);
    await expect(
      getAdminSessionAccess(rotated.cookies.headers()),
    ).resolves.toMatchObject({
      policy: 'UNAUTHENTICATED',
    });
    const login = await beginLogin(owner, rotated.cookies.trustOnly());
    expect(login.body.twoFactorRedirect).toBe(true);
    await expect(
      getAdminSessionAccess(login.cookies.headers()),
    ).resolves.not.toMatchObject({ policy: 'ALLOWED' });
  });

  it('password changes revoke previous trusted-device recognition and persistent siblings', async () => {
    const owner = await enrolledOwner();
    const trusted = await verifiedLogin(owner, {
      rememberMe: true,
      trustDevice: true,
    });
    const oldSession = trusted.copy();
    const deviceOnly = trusted.trustOnly();
    const replacement = 'synthetic-replacement-password-long-enough';
    expect(
      (
        await post(
          'change-password',
          { currentPassword: owner.password, newPassword: replacement },
          owner.cookies,
        )
      ).status,
    ).toBe(200);
    await expect(
      getAdminSessionAccess(oldSession.headers()),
    ).resolves.toMatchObject({ policy: 'UNAUTHENTICATED' });
    const login = await beginLogin(
      { ...owner, password: replacement },
      deviceOnly,
    );
    expect(login.body.twoFactorRedirect).toBe(true);
  });

  it('denies administrative data immediately after account deactivation', async () => {
    const owner = await enrolledOwner();
    const cookies = await verifiedLogin(owner, {
      rememberMe: true,
      trustDevice: true,
    });
    await db
      .update(user)
      .set({ active: false })
      .where(eq(user.id, owner.userId));
    const response = await getAdminUsers(
      new Request('http://localhost:3000/api/admin/users', {
        headers: cookies.headers(),
      }),
    );
    expect(response.status).toBe(401);
    await expect(
      getAdminSessionAccess(cookies.headers()),
    ).resolves.not.toMatchObject({ policy: 'ALLOWED' });
  });

  it('requires the matching trust cookie as well as the server-side session device link', async () => {
    const owner = await enrolledOwner();
    const trusted = await verifiedLogin(owner, { trustDevice: true });
    const login = await beginLogin(owner, trusted.trustOnly());
    expect(login.body.twoFactorRedirect).not.toBe(true);
    const withoutDeviceCookie = login.cookies.copy(
      ({ name }) => !name.endsWith('.trust_device'),
    );
    await expect(
      getAdminSessionAccess(withoutDeviceCookie.headers()),
    ).resolves.not.toMatchObject({ policy: 'ALLOWED' });
  });

  it.each(['deleted', 'expired'] as const)(
    'denies trust-only sessions when the native device credential is %s',
    async (state) => {
      const owner = await enrolledOwner();
      const trusted = await verifiedLogin(owner, { trustDevice: true });
      const login = await beginLogin(owner, trusted.trustOnly(), true);
      expect(login.body.twoFactorRedirect).not.toBe(true);
      expect((await storedSession(login.cookies)).mfaVerifiedAt).toBeNull();
      const [device] = await db.select().from(adminTrustedDevice);
      if (state === 'deleted') {
        await db
          .delete(verification)
          .where(eq(verification.identifier, device.identifier));
      } else {
        await db
          .update(verification)
          .set({ expiresAt: new Date(Date.now() - 1) })
          .where(eq(verification.identifier, device.identifier));
      }
      await expect(
        getAdminSessionAccess(login.cookies.headers()),
      ).resolves.not.toMatchObject({ policy: 'ALLOWED' });
      await expect(
        requireRecentReauthentication(600, login.cookies.headers()),
      ).rejects.toMatchObject({ code: 'UNAUTHENTICATED' });
      const response = await getAdminUsers(
        new Request('http://localhost:3000/api/admin/users', {
          headers: login.cookies.headers(),
        }),
      );
      expect(response.status).toBe(401);
    },
  );

  it.each(['VERIFIED', 'REFUNDED'] as const)(
    'requires actual recent MFA before a trusted owner can record financial event %s',
    async (kind) => {
      const owner = await enrolledOwner();
      const trusted = await verifiedLogin(owner, {
        rememberMe: true,
        trustDevice: true,
      });
      const login = await beginLogin(owner, trusted.trustOnly(), true);
      expect(login.body.twoFactorRedirect).not.toBe(true);
      const [order] = await db
        .insert(orders)
        .values({
          publicId: 'GUT-26-TEST0001',
          customerName: 'Cliente sintético',
          phone: '55551234',
          fulfillment: 'PICKUP',
          requestedDate: '2099-12-31',
          subtotalMinor: 1000,
          shippingMinor: 0,
          totalMinor: 1000,
          paymentMethod: 'BANK_TRANSFER',
          orderStatus: kind === 'REFUNDED' ? 'CANCELLED' : 'CONFIRMED',
          terminalAt: kind === 'REFUNDED' ? new Date() : null,
          paymentStatus: kind === 'REFUNDED' ? 'PAID' : 'UNPAID',
          receiptTokenHash: 'a'.repeat(64),
        })
        .returning();
      await expect(
        recordManualPayment(
          order.publicId,
          {
            kind,
            amountMinor: 1000,
            currency: 'GTQ',
            paymentMethod: 'BANK_TRANSFER',
            expectedVersion: order.version,
            revisionId: randomUUID(),
            idempotencyKey: randomUUID(),
            confirmation: true,
            evidence:
              kind === 'REFUNDED' ? 'REFUND_RETURNED' : 'BANK_FUNDS_RECEIVED',
            note: '',
          },
          login.cookies.headers(),
          'trusted-financial-defensive-test',
        ),
      ).rejects.toMatchObject({ code: 'REAUTHENTICATION_REQUIRED' });
      expect(await db.select().from(orderPaymentEvents)).toHaveLength(0);
      expect((await db.select().from(orders))[0].paymentStatus).toBe(
        order.paymentStatus,
      );
    },
  );

  it('revokes persistent sessions and device trust after an authorized owner role change', async () => {
    const owner = await enrolledOwner();
    const trusted = await verifiedLogin(owner, {
      rememberMe: true,
      trustDevice: true,
    });
    await db.insert(user).values({
      name: 'Segunda propietaria sintética',
      email: 'second-owner@example.test',
      role: 'OWNER',
      active: true,
    });
    await updateAdminUser(
      { kind: 'SET_ROLE', userId: owner.userId, role: 'ADMIN' },
      owner.cookies.headers(),
      'trusted-role-defensive-test',
    );
    await expect(
      getAdminSessionAccess(trusted.headers()),
    ).resolves.toMatchObject({ policy: 'UNAUTHENTICATED' });
    expect(await db.select().from(adminTrustedDevice)).toHaveLength(0);
    expect(
      (await beginLogin(owner, trusted.trustOnly())).body.twoFactorRedirect,
    ).toBe(true);
  });
});

describe('owner access management', () => {
  it('lists only display data and identifies the current session without exposing credentials', async () => {
    const owner = await enrolledOwner();
    const cookies = await verifiedLogin(owner, {
      rememberMe: true,
      trustDevice: true,
    });
    const stored = await storedSession(cookies);
    const access = await listAccountAccess(
      await requireAdmin(cookies.headers()),
    );
    expect(access.sessions.find(({ current }) => current)?.id).toBe(stored.id);
    expect(access.devices).toHaveLength(1);
    for (const entry of [...access.sessions, ...access.devices]) {
      expect(Object.keys(entry).sort()).toEqual(
        ['id', 'label', 'current', 'createdAt', 'expiresAt'].sort(),
      );
    }
    const serialized = JSON.stringify(access);
    expect(serialized).not.toContain(stored.token);
    expect(serialized).not.toContain(cookies.matching('trust_device')!.value);
  });

  it('revokes a selected device and every session linked to it', async () => {
    const owner = await enrolledOwner();
    const trusted = await verifiedLogin(owner, {
      rememberMe: true,
      trustDevice: true,
    });
    const copied = trusted.copy();
    const [device] = await db.select().from(adminTrustedDevice);
    expect(
      (
        await manageAccess(owner.cookies, {
          action: 'revoke-device',
          id: device.id,
        })
      ).status,
    ).toBe(200);
    await expect(
      getAdminSessionAccess(copied.headers()),
    ).resolves.toMatchObject({ policy: 'UNAUTHENTICATED' });
    await expect(
      getAdminSessionAccess(owner.cookies.headers()),
    ).resolves.toMatchObject({ policy: 'ALLOWED' });
    expect(
      (await beginLogin(owner, copied.trustOnly())).body.twoFactorRedirect,
    ).toBe(true);
  });

  it('requires actual recent MFA and a valid Origin before revoking access', async () => {
    const owner = await enrolledOwner();
    const trusted = await verifiedLogin(owner, { trustDevice: true });
    const login = await beginLogin(owner, trusted.trustOnly());
    const noFactor = await manageAccess(login.cookies, {
      action: 'revoke-others',
    });
    expect(noFactor.status).toBe(401);
    expect(await noFactor.json()).toMatchObject({
      error: { code: 'REAUTHENTICATION_REQUIRED' },
    });
    expect(
      (
        await manageAccess(
          owner.cookies,
          { action: 'revoke-others' },
          'https://untrusted.example',
        )
      ).status,
    ).toBe(403);
    await expect(
      getAdminSessionAccess(owner.cookies.headers()),
    ).resolves.toMatchObject({ policy: 'ALLOWED' });
  });

  it('lost-device recovery keeps the current session and invalidates siblings, devices and pending challenges', async () => {
    const owner = await enrolledOwner();
    const trusted = await verifiedLogin(owner, {
      rememberMe: true,
      trustDevice: true,
    });
    const pending = await beginLogin(owner);
    expect(
      (await manageAccess(owner.cookies, { action: 'recover-lost-device' }))
        .status,
    ).toBe(200);
    await expect(
      getAdminSessionAccess(owner.cookies.headers()),
    ).resolves.toMatchObject({ policy: 'ALLOWED' });
    await expect(
      getAdminSessionAccess(trusted.headers()),
    ).resolves.toMatchObject({ policy: 'UNAUTHENTICATED' });
    expect(await db.select().from(adminTrustedDevice)).toHaveLength(0);
    expect(
      (
        await post(
          'two-factor/verify-backup-code',
          { code: owner.backupCodes[0] },
          pending.cookies,
        )
      ).status,
    ).toBe(401);
    expect(
      (await beginLogin(owner, trusted.trustOnly())).body.twoFactorRedirect,
    ).toBe(true);
  });

  it('does not complete an earlier trusted password login after concurrent lost-device recovery', async () => {
    const owner = await enrolledOwner();
    const trusted = await verifiedLogin(owner, { trustDevice: true });
    const context = await auth.$context;
    const original = context.password.verify.bind(context.password);
    let entered!: () => void;
    let release!: () => void;
    const paused = new Promise<void>((resolve) => {
      entered = resolve;
    });
    const resume = new Promise<void>((resolve) => {
      release = resolve;
    });
    vi.spyOn(context.password, 'verify').mockImplementation(async (input) => {
      const verified = await original(input);
      if (input.password === owner.password) {
        entered();
        await resume;
      }
      return verified;
    });
    const cookies = trusted.trustOnly();
    const completing = post(
      'sign-in/email',
      { email: owner.email, password: owner.password, rememberMe: true },
      cookies,
    );
    try {
      await paused;
      expect(
        (await manageAccess(owner.cookies, { action: 'recover-lost-device' }))
          .status,
      ).toBe(200);
    } finally {
      release();
    }
    expect((await completing).status).toBe(401);
    await expect(
      getAdminSessionAccess(cookies.headers()),
    ).resolves.not.toMatchObject({ policy: 'ALLOWED' });
    await expect(
      getAdminSessionAccess(owner.cookies.headers()),
    ).resolves.toMatchObject({ policy: 'ALLOWED' });
  });
});
