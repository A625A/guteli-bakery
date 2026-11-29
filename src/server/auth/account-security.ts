import 'server-only';

import { and, desc, eq, gt } from 'drizzle-orm';
import { z } from 'zod';

import { db } from '@/server/db/client';
import {
  adminTrustedDevice,
  auditLogs,
  session,
  user,
  verification,
} from '@/server/db/schema';
import { requireTrustedMutationOrigin } from '@/server/security/origin';
import { AuthorizationError, type AuthorizedActor } from './authorize';
import { revokeOtherAdminCredentials } from './credential-revocation';
import {
  assertRecentReauthentication,
  MAX_REAUTHENTICATION_AGE_SECONDS,
  requireRecentReauthentication,
} from './reauth';

export const securityMutationSchema = z.discriminatedUnion('action', [
  z.object({ action: z.literal('revoke-session'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('revoke-device'), id: z.uuid() }).strict(),
  z.object({ action: z.literal('revoke-others') }).strict(),
  z.object({ action: z.literal('recover-lost-device') }).strict(),
]);
export type SecurityMutation = z.infer<typeof securityMutationSchema>;

// Display only. A browser's description is never a credential.
function browserLabel(agent: string | null) {
  const ua = agent ?? '';
  const browser = /Edg(?:e|A|iOS)?\//i.test(ua)
    ? 'Edge'
    : /Firefox|FxiOS/i.test(ua)
      ? 'Firefox'
      : /Chrom(?:e|ium)|CriOS/i.test(ua)
        ? 'Chrome'
        : /Safari/i.test(ua)
          ? 'Safari'
          : 'Navegador';
  const system = /iPad|iPhone/i.test(ua)
    ? 'iOS'
    : /Android/i.test(ua)
      ? 'Android'
      : /Windows/i.test(ua)
        ? 'Windows'
        : /Macintosh|Mac OS X/i.test(ua)
          ? 'Mac'
          : /Linux/i.test(ua)
            ? 'Linux'
            : null;
  return system ? `${browser} en ${system}` : browser;
}

export async function listAccountAccess(actor: AuthorizedActor) {
  const now = new Date();
  const [sessions, devices] = await Promise.all([
    db
      .select({
        id: session.id,
        createdAt: session.createdAt,
        expiresAt: session.expiresAt,
        userAgent: session.userAgent,
      })
      .from(session)
      .where(and(eq(session.userId, actor.userId), gt(session.expiresAt, now)))
      .orderBy(desc(session.createdAt)),
    db
      .select({
        id: adminTrustedDevice.id,
        createdAt: adminTrustedDevice.createdAt,
        expiresAt: adminTrustedDevice.expiresAt,
        userAgent: adminTrustedDevice.userAgent,
      })
      .from(adminTrustedDevice)
      .where(
        and(
          eq(adminTrustedDevice.userId, actor.userId),
          gt(adminTrustedDevice.expiresAt, now),
        ),
      )
      .orderBy(desc(adminTrustedDevice.createdAt)),
  ]);
  const describe = (
    row: {
      id: string;
      createdAt: Date;
      expiresAt: Date;
      userAgent: string | null;
    },
    current: boolean,
  ) => ({
    id: row.id,
    label: browserLabel(row.userAgent),
    current,
    createdAt: row.createdAt.toISOString(),
    expiresAt: row.expiresAt.toISOString(),
  });
  return {
    sessions: sessions.map((row) => describe(row, row.id === actor.sessionId)),
    devices: devices.map((row) =>
      describe(row, row.id === actor.trustedDeviceId),
    ),
  };
}
export type AccountAccess = Awaited<ReturnType<typeof listAccountAccess>>;

export async function revokeAccountAccess(
  headers: Headers,
  change: SecurityMutation,
  requestId: string,
) {
  requireTrustedMutationOrigin(headers);
  const actor = await requireRecentReauthentication(
    MAX_REAUTHENTICATION_AGE_SECONDS,
    headers,
  );
  if (change.action === 'revoke-session' && change.id === actor.sessionId)
    throw new RangeError('Use sign out.');
  await db.transaction(async (tx) => {
    // Same lock order as credential issuance. Revalidate after a concurrent logout or credential change.
    const [owner] = await tx
      .select({
        active: user.active,
        enabled: user.twoFactorEnabled,
        setup: user.mustChangePassword,
      })
      .from(user)
      .where(eq(user.id, actor.userId))
      .for('update');
    if (!owner?.active || !owner.enabled || owner.setup)
      throw new AuthorizationError('UNAUTHENTICATED');
    const now = new Date();
    const [current] = await tx
      .select({ mfaVerifiedAt: session.mfaVerifiedAt })
      .from(session)
      .where(
        and(
          eq(session.id, actor.sessionId),
          eq(session.userId, actor.userId),
          gt(session.expiresAt, now),
        ),
      )
      .for('update');
    if (!current) throw new AuthorizationError('UNAUTHENTICATED');
    if (!current.mfaVerifiedAt)
      throw new AuthorizationError('REAUTHENTICATION_REQUIRED');
    assertRecentReauthentication(
      { ...actor, mfaVerifiedAt: current.mfaVerifiedAt },
      MAX_REAUTHENTICATION_AGE_SECONDS,
      now,
    );
    switch (change.action) {
      case 'revoke-session':
        await tx
          .delete(session)
          .where(
            and(eq(session.id, change.id), eq(session.userId, actor.userId)),
          );
        break;
      case 'revoke-device': {
        const [removed] = await tx
          .delete(adminTrustedDevice)
          .where(
            and(
              eq(adminTrustedDevice.id, change.id),
              eq(adminTrustedDevice.userId, actor.userId),
            ),
          )
          .returning({ identifier: adminTrustedDevice.identifier });
        if (removed)
          await tx
            .delete(verification)
            .where(
              and(
                eq(verification.identifier, removed.identifier),
                eq(verification.value, actor.userId),
              ),
            );
        break;
      }
      default:
        await revokeOtherAdminCredentials(
          tx,
          actor.userId,
          actor.sessionId,
          change.action === 'recover-lost-device',
        );
    }
    await tx.insert(auditLogs).values({
      actorId: actor.userId,
      entityType: 'ADMIN_USER',
      entityId: actor.userId,
      action: 'ADMIN_ACCESS_REVOKED',
      requestId,
      metadata: { action: change.action },
    });
  });
}
