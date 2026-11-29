import 'server-only';

import { and, eq, gt, sql } from 'drizzle-orm';

import type { db } from '@/server/db/client';
import {
  adminTrustedDevice,
  session,
  user,
  verification,
} from '@/server/db/schema';
import { getAdminAuthSessionState } from './admin-auth-route-policy';
import { AuthorizationError, type AuthorizedActor } from './authorize';

/** Re-read authorization after waiting for an order or catalog mutation lock. */
export async function revalidateActorAfterLock(
  transaction: Parameters<Parameters<typeof db.transaction>[0]>[0],
  actor: AuthorizedActor,
) {
  const now = new Date();
  const [current] = await transaction
    .select({
      active: user.active,
      role: user.role,
      mustChangePassword: user.mustChangePassword,
      setupCredentialExpiresAt: user.setupCredentialExpiresAt,
      twoFactorEnabled: user.twoFactorEnabled,
      mfaVerifiedAt: session.mfaVerifiedAt,
      deviceId: adminTrustedDevice.id,
      deviceExpiresAt: adminTrustedDevice.expiresAt,
      nativeDeviceExpiresAt: verification.expiresAt,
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
        eq(session.id, actor.sessionId),
        eq(user.id, actor.userId),
        gt(session.expiresAt, now),
      ),
    )
    .limit(1);
  if (
    !current ||
    getAdminAuthSessionState(
      {
        ...current,
        trustedDeviceValid: Boolean(
          actor.trustedDeviceId &&
          actor.trustedDeviceId === current.deviceId &&
          current.deviceExpiresAt &&
          current.deviceExpiresAt > now &&
          current.nativeDeviceExpiresAt &&
          current.nativeDeviceExpiresAt > now,
        ),
      },
      now,
    ) !== 'MFA_VERIFIED'
  )
    throw new AuthorizationError('FORBIDDEN');
  return {
    actor: {
      ...actor,
      role: current.role,
      mfaVerifiedAt: current.mfaVerifiedAt,
    },
    now,
  };
}
