import 'server-only';

import { headers } from 'next/headers';
import { redirect } from 'next/navigation';

import { isAPIError } from 'better-auth/api';
import { and, eq, sql } from 'drizzle-orm';

import { getAdminAuthSessionState } from './admin-auth-route-policy';
import { auth } from './auth';
import { requestTrustDigest } from './trusted-device';
import type { AdminAccessPolicy } from './policies';
import { db } from '@/server/db/client';
import {
  adminTrustedDevice,
  session,
  user,
  verification,
} from '@/server/db/schema';

const LOGIN = '/admin/login';
const ENROLLMENT = '/admin/enroll-mfa';
const PASSWORD_CHANGE = '/admin/change-password';

export function destinationForAdminAuthPage(
  policy: AdminAccessPolicy,
  requestedPath: string,
) {
  switch (policy) {
    case 'PASSWORD_CHANGE_REQUIRED':
      return requestedPath === PASSWORD_CHANGE ? null : PASSWORD_CHANGE;
    case 'MFA_ENROLLMENT_REQUIRED':
      return requestedPath === ENROLLMENT ? null : ENROLLMENT;
    case 'ALLOWED':
      return '/admin';
    case 'MFA_REQUIRED':
    case 'SETUP_CREDENTIAL_EXPIRED':
      return LOGIN;
  }
}

export type VerifiedAdminSession = Readonly<{
  sessionId: string;
  userId: string;
  role: 'OWNER' | 'ADMIN';
  mfaVerifiedAt: Date | null;
  trustedDeviceId?: string | null;
}>;

export type AdminSessionAccess =
  | Readonly<{
      policy: Exclude<AdminAccessPolicy, 'ALLOWED'>;
      canStepUp?: boolean;
    }>
  | Readonly<{ policy: 'UNAUTHENTICATED' }>
  | Readonly<{ policy: 'ALLOWED'; principal: VerifiedAdminSession }>;

/** Authoritative reusable boundary for Task 3 admin data and route handlers. */
export async function getAdminSessionAccess(
  requestHeaders: Headers,
): Promise<AdminSessionAccess> {
  let current;
  try {
    current = await auth.api.getSession({
      headers: requestHeaders,
      query: { disableCookieCache: true, disableRefresh: true },
    });
  } catch (error) {
    if (isAPIError(error) && error.statusCode === 401) {
      return { policy: 'UNAUTHENTICATED' };
    }
    throw error;
  }
  if (!current) return { policy: 'UNAUTHENTICATED' };

  const [stored] = await db
    .select({
      sessionId: session.id,
      sessionUserId: session.userId,
      mfaVerifiedAt: session.mfaVerifiedAt,
      persistent: session.persistent,
      deviceId: adminTrustedDevice.id,
      deviceExpiresAt: adminTrustedDevice.expiresAt,
      nativeDeviceExpiresAt: verification.expiresAt,
      deviceDigest: adminTrustedDevice.cookieDigest,
      expiresAt: session.expiresAt,
      active: user.active,
      role: user.role,
      twoFactorEnabled: user.twoFactorEnabled,
      mustChangePassword: user.mustChangePassword,
      setupCredentialExpiresAt: user.setupCredentialExpiresAt,
    })
    .from(session)
    .innerJoin(user, eq(user.id, session.userId))
    .leftJoin(
      adminTrustedDevice,
      and(
        eq(adminTrustedDevice.id, session.trustedDeviceId),
        eq(adminTrustedDevice.userId, user.id),
      ),
    )
    .leftJoin(
      verification,
      and(
        eq(verification.identifier, adminTrustedDevice.identifier),
        eq(verification.value, sql`${user.id}::text`),
      ),
    )
    .where(
      and(
        eq(session.id, current.session.id),
        eq(session.userId, current.user.id),
      ),
    )
    .limit(1);
  if (!stored || stored.expiresAt <= new Date())
    return { policy: 'UNAUTHENTICATED' };

  const cookieName = (await auth.$context).createAuthCookie(
    'trust_device',
  ).name;
  const trustedDeviceValid = Boolean(
    stored.deviceId &&
    stored.deviceExpiresAt &&
    stored.deviceExpiresAt > new Date() &&
    stored.nativeDeviceExpiresAt &&
    stored.nativeDeviceExpiresAt > new Date() &&
    stored.deviceDigest === requestTrustDigest(requestHeaders, cookieName),
  );
  const state = getAdminAuthSessionState({ ...stored, trustedDeviceValid });
  switch (state) {
    case 'ACCOUNT_INACTIVE':
      await db.delete(session).where(eq(session.userId, stored.sessionUserId));
      return { policy: 'MFA_REQUIRED' };
    case 'SETUP_CREDENTIAL_EXPIRED':
      await db.delete(session).where(eq(session.userId, stored.sessionUserId));
      return { policy: 'SETUP_CREDENTIAL_EXPIRED' };
    case 'PERSISTENT_MFA_REQUIRED':
      return { policy: 'MFA_REQUIRED', canStepUp: true };
    case 'MFA_REQUIRED':
      await db.delete(session).where(eq(session.id, stored.sessionId));
      return { policy: 'MFA_REQUIRED' };
    case 'PASSWORD_CHANGE_REQUIRED':
      return { policy: 'PASSWORD_CHANGE_REQUIRED' };
    case 'MFA_ENROLLMENT_REQUIRED':
      return { policy: 'MFA_ENROLLMENT_REQUIRED' };
    case 'MFA_VERIFIED':
      break;
  }

  return {
    policy: 'ALLOWED',
    principal: {
      sessionId: stored.sessionId,
      userId: stored.sessionUserId,
      role: stored.role,
      mfaVerifiedAt: stored.mfaVerifiedAt,
      trustedDeviceId: trustedDeviceValid ? stored.deviceId : null,
    },
  };
}

/** Server-side gate for the Task 2 authentication pages. */
export async function requireAdminAuthPage(requestedPath: string) {
  const currentHeaders = await headers();
  const access = await getAdminSessionAccess(currentHeaders);
  if (access.policy === 'UNAUTHENTICATED') {
    if (requestedPath !== LOGIN) redirect(LOGIN);
    return;
  }
  if (access.policy === 'MFA_REQUIRED' && access.canStepUp)
    redirect('/admin/verify-mfa');
  const destination = destinationForAdminAuthPage(access.policy, requestedPath);
  if (destination) redirect(destination);
}

/** Reusable verified boundary for every business-admin page. */
export async function requireVerifiedAdminSession() {
  const currentHeaders = await headers();
  const access = await getAdminSessionAccess(currentHeaders);
  if (access.policy === 'MFA_REQUIRED' && access.canStepUp)
    redirect('/admin/verify-mfa');
  switch (access.policy) {
    case 'ALLOWED':
      return access.principal;
    case 'PASSWORD_CHANGE_REQUIRED':
      redirect(PASSWORD_CHANGE);
    case 'MFA_ENROLLMENT_REQUIRED':
      redirect(ENROLLMENT);
    case 'MFA_REQUIRED':
    case 'SETUP_CREDENTIAL_EXPIRED':
    case 'UNAUTHENTICATED':
      redirect(LOGIN);
  }
}

/** A 2FA challenge has no session; only redirect an already-verified visitor. */
export async function redirectVerifiedAdminFromMfaChallenge() {
  const currentHeaders = await headers();
  const access = await getAdminSessionAccess(currentHeaders);
  if (access.policy === 'MFA_REQUIRED' && access.canStepUp)
    return 'step-up' as const;
  switch (access.policy) {
    case 'UNAUTHENTICATED':
      return 'challenge' as const;
    case 'ALLOWED':
      redirect('/admin');
    case 'PASSWORD_CHANGE_REQUIRED':
      redirect(PASSWORD_CHANGE);
    case 'MFA_ENROLLMENT_REQUIRED':
      redirect(ENROLLMENT);
    case 'MFA_REQUIRED':
    case 'SETUP_CREDENTIAL_EXPIRED':
      redirect(LOGIN);
  }
}
