import 'server-only';

import { createHash } from 'node:crypto';
import type { GenericEndpointContext } from '@better-auth/core';
import { parseCookies, parseSetCookieHeader } from 'better-auth/cookies';
import { and, eq, gt, sql } from 'drizzle-orm';

import { db } from '@/server/db/client';
import { adminTrustedDevice, verification } from '@/server/db/schema';

export const SHORT_SESSION_SECONDS = 8 * 60 * 60;
export const PERSISTENT_SESSION_SECONDS = 7 * 24 * 60 * 60;
export const TRUST_DEVICE_SECONDS = 30 * 24 * 60 * 60;

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];

function digest(cookie: string) {
  return createHash('sha256').update(cookie).digest('hex');
}

export function requestTrustDigest(
  headers: Headers | undefined,
  cookieName: string,
) {
  const cookie = parseCookies(headers?.get('cookie') ?? '').get(cookieName);
  return cookie ? digest(cookie) : undefined;
}

export async function validSessionDevice(
  userId: string,
  deviceId: string | null | undefined,
  cookieDigest: string | undefined,
) {
  if (!deviceId || !cookieDigest) return false;
  const [device] = await db
    .select({ id: adminTrustedDevice.id })
    .from(adminTrustedDevice)
    .innerJoin(
      verification,
      and(
        eq(verification.identifier, adminTrustedDevice.identifier),
        eq(verification.value, sql`${adminTrustedDevice.userId}::text`),
        gt(verification.expiresAt, new Date()),
      ),
    )
    .where(
      and(
        eq(adminTrustedDevice.userId, userId),
        eq(adminTrustedDevice.id, deviceId),
        eq(adminTrustedDevice.cookieDigest, cookieDigest),
        gt(adminTrustedDevice.expiresAt, new Date()),
      ),
    );
  return Boolean(device);
}

/** Better Auth signs the full cookie and rotates its native verification identifier after password authentication. */
function issuedTrust(ctx: GenericEndpointContext) {
  const name = ctx.context.createAuthCookie('trust_device').name;
  const headers = (
    ctx.context as typeof ctx.context & { responseHeaders?: Headers }
  ).responseHeaders;
  const cookie = parseSetCookieHeader(headers?.get('set-cookie') ?? '').get(
    name,
  )?.value;
  if (!cookie) return;
  const match = /^[A-Za-z0-9_-]+!(trust-device-[A-Za-z0-9_-]+)\./.exec(cookie);
  return match && { identifier: match[1], cookieDigest: digest(cookie) };
}

/** Caller holds the user's row lock and has verified the credential epoch. */
export async function bindIssuedTrust(
  transaction: Transaction,
  ctx: GenericEndpointContext,
  userId: string,
  previousDigest?: string,
) {
  const issued = issuedTrust(ctx);
  if (!issued) return null;
  const now = new Date();
  const native = and(
    eq(verification.identifier, issued.identifier),
    eq(verification.value, userId),
    gt(verification.expiresAt, now),
  );
  const [proof] = await transaction
    .select({ expiresAt: verification.expiresAt })
    .from(verification)
    .where(native);
  if (!proof) return null;
  if (previousDigest) {
    const [device] = await transaction
      .update(adminTrustedDevice)
      .set(issued)
      .where(
        and(
          eq(adminTrustedDevice.userId, userId),
          eq(adminTrustedDevice.cookieDigest, previousDigest),
          gt(adminTrustedDevice.expiresAt, now),
        ),
      )
      .returning({
        id: adminTrustedDevice.id,
        expiresAt: adminTrustedDevice.expiresAt,
      });
    if (!device) {
      await transaction.delete(verification).where(native);
      return null;
    }
    // Better Auth normally renews trust on login. Cap the rotated native credential at the original deadline.
    await transaction
      .update(verification)
      .set({ expiresAt: device.expiresAt })
      .where(native);
    return device;
  }
  const [device] = await transaction
    .insert(adminTrustedDevice)
    .values({
      ...issued,
      userId,
      userAgent: ctx.request?.headers.get('user-agent')?.slice(0, 512),
      expiresAt: proof.expiresAt,
    })
    .returning({
      id: adminTrustedDevice.id,
      expiresAt: adminTrustedDevice.expiresAt,
    });
  return device;
}
