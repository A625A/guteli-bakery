import 'server-only';

import { createHash, randomUUID } from 'node:crypto';

import type { GenericEndpointContext } from '@better-auth/core';
import {
  and,
  eq,
  gt,
  inArray,
  isNotNull,
  like,
  ne,
  or,
  sql,
} from 'drizzle-orm';
import { APIError, createAuthMiddleware } from 'better-auth/api';
import type { BetterAuthPlugin } from 'better-auth';
import {
  deleteSessionCookie,
  expireCookie,
  setSessionCookie,
} from 'better-auth/cookies';

import { db } from '@/server/db/client';
import {
  account,
  adminTrustedDevice,
  twoFactor,
  session,
  user,
  verification,
} from '@/server/db/schema';

import {
  bindIssuedTrust,
  requestTrustDigest,
  PERSISTENT_SESSION_SECONDS,
} from './trusted-device';
import { authRateLimitStorage } from './rate-limit-storage';

type Transaction = Parameters<Parameters<typeof db.transaction>[0]>[0];
type CredentialVersion = Readonly<{
  userId: string;
  epoch: string;
  fingerprint: string;
}>;
type ChallengeVersion = CredentialVersion & {
  completedSessionId?: string;
  persistentUntil?: number;
};
type RequestState = {
  credential?: CredentialVersion;
  challenge?: string;
  userId?: string;
  sourceSessionId?: string;
  sourceKey?: string;
  persistentUntil?: number;
  stepUp?: boolean;
  previousTrustDigest?: string;
};

const EPOCH_PREFIX = 'guteli:credential-epoch:';
const CHALLENGE_PREFIX = 'guteli:challenge-version:';
const SOURCE_PREFIX = 'guteli:enrollment-source:';

function sourceKey(token: string) {
  return `${SOURCE_PREFIX}${createHash('sha256').update(token).digest('hex')}`;
}
const MFA_PATHS = new Set([
  '/two-factor/verify-totp',
  '/two-factor/verify-backup-code',
]);
const REVOCATION_PATHS = new Set([
  '/change-password',
  '/revoke-sessions',
  '/revoke-other-sessions',
]);

function invalidCredentials() {
  return APIError.from('UNAUTHORIZED', {
    code: 'INVALID_EMAIL_OR_PASSWORD',
    message: 'Invalid email or password',
  });
}

async function lockUser(transaction: Transaction, userId: string) {
  const [stored] = await transaction
    .select({ id: user.id })
    .from(user)
    .where(eq(user.id, userId))
    .for('update');
  if (!stored) throw invalidCredentials();
}

async function credentialVersion(transaction: Transaction, userId: string) {
  const [credential] = await transaction
    .select({ password: account.password })
    .from(account)
    .where(
      and(eq(account.userId, userId), eq(account.providerId, 'credential')),
    )
    .limit(1);
  if (!credential?.password) throw invalidCredentials();
  const [epoch] = await transaction
    .select({ value: verification.value })
    .from(verification)
    .where(eq(verification.identifier, `${EPOCH_PREFIX}${userId}`))
    .limit(1);
  return {
    userId,
    epoch: epoch?.value ?? 'initial',
    fingerprint: createHash('sha256').update(credential.password).digest('hex'),
  } satisfies CredentialVersion;
}

function serializeVersion(version: ChallengeVersion) {
  return [
    version.userId,
    version.epoch,
    version.fingerprint,
    version.completedSessionId ?? '',
    version.persistentUntil ?? '',
  ].join('|');
}

function parseVersion(value: string): ChallengeVersion | null {
  const [userId, epoch, fingerprint, completedSessionId, deadline, extra] =
    value.split('|');
  if (!userId || !epoch || !fingerprint || extra !== undefined) return null;
  return {
    userId,
    epoch,
    fingerprint,
    completedSessionId: completedSessionId || undefined,
    persistentUntil: deadline ? Number(deadline) : undefined,
  };
}

function sameVersion(left: CredentialVersion, right: CredentialVersion) {
  return (
    left.userId === right.userId &&
    left.epoch === right.epoch &&
    left.fingerprint === right.fingerprint
  );
}

async function storedVersion(transaction: Transaction, identifier: string) {
  const [stored] = await transaction
    .select({ value: verification.value, expiresAt: verification.expiresAt })
    .from(verification)
    .where(eq(verification.identifier, identifier))
    .limit(1);
  if (!stored || stored.expiresAt.getTime() <= Date.now()) return null;
  return parseVersion(stored.value);
}

async function storedChallenge(transaction: Transaction, identifier: string) {
  return storedVersion(transaction, `${CHALLENGE_PREFIX}${identifier}`);
}

async function invalidateSource(transaction: Transaction, identifier: string) {
  const marker = await storedVersion(transaction, identifier);
  if (marker?.completedSessionId) {
    await transaction
      .delete(session)
      .where(
        and(
          eq(session.id, marker.completedSessionId),
          eq(session.userId, marker.userId),
        ),
      );
  }
  await transaction
    .delete(verification)
    .where(eq(verification.identifier, identifier));
}

async function deleteChallenge(transaction: Transaction, identifier: string) {
  await transaction
    .delete(verification)
    .where(
      inArray(verification.identifier, [
        identifier,
        `2fa-attempts-${identifier}`,
        `${CHALLENGE_PREFIX}${identifier}`,
      ]),
    );
}

async function revokeCredentials(
  transaction: Transaction,
  userId: string,
  keepSessionId?: string,
  keepSourceKey?: string,
  keepDeviceId?: string,
) {
  // All issuance/completion/revocation finalizers hold the same user row lock.
  await transaction
    .delete(verification)
    .where(eq(verification.identifier, `${EPOCH_PREFIX}${userId}`));
  await transaction.insert(verification).values({
    identifier: `${EPOCH_PREFIX}${userId}`,
    value: randomUUID(),
    expiresAt: new Date('9999-01-01T00:00:00.000Z'),
  });
  const pending = await transaction
    .select({ identifier: verification.identifier })
    .from(verification)
    .where(
      and(
        eq(verification.value, userId),
        like(verification.identifier, '2fa-%'),
      ),
    );
  await transaction.delete(verification).where(
    or(
      and(
        eq(verification.value, userId),
        like(verification.identifier, '2fa-%'),
      ),
      and(
        or(
          like(verification.identifier, `${CHALLENGE_PREFIX}%`),
          like(verification.identifier, `${SOURCE_PREFIX}%`),
        ),
        like(verification.value, `${userId}|%`),
        ...(keepSourceKey ? [ne(verification.identifier, keepSourceKey)] : []),
      ),
      ...(pending.length
        ? [
            inArray(
              verification.identifier,
              pending.map(({ identifier }) => `2fa-attempts-${identifier}`),
            ),
          ]
        : []),
    ),
  );
  // Revoke native capabilities as well as the application records. Keeping a
  // session during recovery must detach it before deleting its device (FK cascade).
  if (keepSessionId && !keepDeviceId)
    await transaction
      .update(session)
      .set({
        trustedDeviceId: null,
        expiresAt: sql`least(${session.expiresAt}, ${session.mfaVerifiedAt} + interval '8 hours')`,
      })
      .where(
        and(
          eq(session.id, keepSessionId),
          eq(session.userId, userId),
          isNotNull(session.trustedDeviceId),
        ),
      );
  const [retained] = keepDeviceId
    ? await transaction
        .select({ identifier: adminTrustedDevice.identifier })
        .from(adminTrustedDevice)
        .where(
          and(
            eq(adminTrustedDevice.id, keepDeviceId),
            eq(adminTrustedDevice.userId, userId),
          ),
        )
    : [];
  await transaction
    .delete(verification)
    .where(
      and(
        eq(verification.value, userId),
        like(verification.identifier, 'trust-device-%'),
        ...(retained ? [ne(verification.identifier, retained.identifier)] : []),
      ),
    );
  await transaction
    .delete(adminTrustedDevice)
    .where(
      and(
        eq(adminTrustedDevice.userId, userId),
        ...(keepDeviceId ? [ne(adminTrustedDevice.id, keepDeviceId)] : []),
      ),
    );
  await transaction
    .delete(session)
    .where(
      and(
        eq(session.userId, userId),
        ...(keepSessionId ? [ne(session.id, keepSessionId)] : []),
      ),
    );
}

/** Caller holds the user row lock and has rechecked a fresh factor. */
export async function revokeOtherAdminCredentials(
  transaction: Transaction,
  userId: string,
  currentSessionId: string,
  forgetCurrentDevice = false,
) {
  const [current] = await transaction
    .select({ deviceId: session.trustedDeviceId })
    .from(session)
    .where(and(eq(session.id, currentSessionId), eq(session.userId, userId)));
  if (!current) throw invalidCredentials();
  await revokeCredentials(
    transaction,
    userId,
    currentSessionId,
    undefined,
    forgetCurrentDevice ? undefined : (current.deviceId ?? undefined),
  );
}

/** Revoke within a caller's transaction after it locks the target user FOR UPDATE. */
export async function revokeAdminUserCredentials(
  transaction: Transaction,
  userId: string,
) {
  await revokeCredentials(transaction, userId);
}

function expireChallengeCookies(ctx: GenericEndpointContext) {
  expireCookie(ctx, ctx.context.createAuthCookie('two_factor'));
  expireCookie(ctx, ctx.context.createAuthCookie('admin_login_subject'));
}

async function rejectNewSession(ctx: GenericEndpointContext) {
  const created = ctx.context.newSession?.session;
  if (created) await db.delete(session).where(eq(session.id, created.id));
  ctx.context.setNewSession(null);
  deleteSessionCookie(ctx);
  expireChallengeCookies(ctx);
  throw invalidCredentials();
}

function responseChallenge(ctx: GenericEndpointContext) {
  const name = ctx.context.createAuthCookie('two_factor').name;
  const responseHeaders = (
    ctx.context as typeof ctx.context & { responseHeaders?: Headers }
  ).responseHeaders;
  for (const cookie of responseHeaders?.getSetCookie() ?? []) {
    if (!cookie.startsWith(`${name}=`)) continue;
    const raw = decodeURIComponent(
      cookie.slice(name.length + 1).split(';', 1)[0] ?? '',
    );
    const identifier = raw.slice(0, raw.lastIndexOf('.'));
    if (/^2fa-[a-zA-Z0-9_-]+$/.test(identifier)) return identifier;
  }
  return null;
}

/** Register after login protection so its finalizer also checks issued MFA sessions. */
export function credentialRevocationPlugin(): BetterAuthPlugin {
  const requests = new WeakMap<Request, RequestState>();
  return {
    id: 'guteli-credential-revocation',
    init: () => ({
      options: {
        databaseHooks: {
          session: {
            delete: {
              after: async (deleted, ctx) => {
                const state = ctx?.request
                  ? requests.get(ctx.request)
                  : undefined;
                // Better Auth itself retires this origin only after creating its replacement.
                if (
                  ctx?.path &&
                  MFA_PATHS.has(ctx.path) &&
                  state?.sourceSessionId === deleted.id
                )
                  return;
                await db.transaction(async (transaction) => {
                  await lockUser(transaction, deleted.userId);
                  await invalidateSource(transaction, sourceKey(deleted.token));
                });
              },
            },
          },
        },
      },
    }),
    hooks: {
      before: [
        {
          matcher: (ctx) =>
            Boolean(ctx.request) &&
            (ctx.path === '/sign-in/email' ||
              ctx.path === '/sign-out' ||
              MFA_PATHS.has(ctx.path ?? '') ||
              REVOCATION_PATHS.has(ctx.path ?? '')),
          handler: createAuthMiddleware(async (ctx) => {
            if (!ctx.request) return;
            const state: RequestState = {};
            requests.set(ctx.request, state);
            if (ctx.path === '/sign-in/email') {
              if (ctx.body?.rememberMe === true)
                state.persistentUntil =
                  Date.now() + PERSISTENT_SESSION_SECONDS * 1000;
              const trustName =
                ctx.context.createAuthCookie('trust_device').name;
              state.previousTrustDigest = requestTrustDigest(
                ctx.headers,
                trustName,
              );
              const signed = await ctx.getSignedCookie(
                trustName,
                ctx.context.secret,
              );
              const identifier = signed && signed.split('!')[1];
              if (
                identifier &&
                /^trust-device-[A-Za-z0-9_-]+$/.test(identifier) &&
                state.previousTrustDigest
              ) {
                const [device] = await db
                  .select({ id: adminTrustedDevice.id })
                  .from(adminTrustedDevice)
                  .where(
                    and(
                      eq(adminTrustedDevice.identifier, identifier),
                      eq(
                        adminTrustedDevice.cookieDigest,
                        state.previousTrustDigest,
                      ),
                      gt(adminTrustedDevice.expiresAt, new Date()),
                    ),
                  );
                if (!device)
                  await ctx.context.internalAdapter.deleteVerificationByIdentifier(
                    identifier,
                  );
              }

              const email = (ctx.body as { email?: unknown } | undefined)
                ?.email;
              if (typeof email !== 'string') return;
              const [candidate] = await db
                .select({ id: user.id })
                .from(user)
                .where(eq(user.email, email.trim().toLowerCase()))
                .limit(1);
              if (candidate)
                state.credential = await db.transaction(async (transaction) => {
                  await lockUser(transaction, candidate.id);
                  return credentialVersion(transaction, candidate.id);
                });
              // Better Auth defaults to persistent cookies when the field is omitted.
              return {
                context: {
                  body: {
                    ...ctx.body,
                    rememberMe: Boolean(state.persistentUntil),
                  },
                },
              };
            }
            const token = await ctx.getSignedCookie(
              ctx.context.authCookies.sessionToken.name,
              ctx.context.secret,
            );
            const current = token
              ? await ctx.context.internalAdapter.findSession(token)
              : null;
            state.userId = current?.user.id;
            if (token) state.sourceKey = sourceKey(token);
            if (MFA_PATHS.has(ctx.path ?? '') && current) {
              state.sourceSessionId = current.session.id;
              if (current.user.twoFactorEnabled) {
                const budget = await authRateLimitStorage.consume(
                  `step-up-account:${current.user.id}`,
                  { max: 5, window: 60 },
                );
                if (!budget.allowed)
                  throw new APIError('TOO_MANY_REQUESTS', {
                    code: 'LOGIN_THROTTLED',
                    message: 'Try again later',
                  });
              }
              state.credential = await db.transaction(async (transaction) => {
                await lockUser(transaction, current.user.id);
                const [origin] = await transaction
                  .select({ id: session.id })
                  .from(session)
                  .where(
                    and(
                      eq(session.id, current.session.id),
                      eq(session.userId, current.user.id),
                      gt(session.expiresAt, new Date()),
                    ),
                  )
                  .limit(1);
                if (!origin || !state.sourceKey) throw invalidCredentials();
                const captured = await credentialVersion(
                  transaction,
                  current.user.id,
                );
                if (current.user.twoFactorEnabled) {
                  state.stepUp = true;
                  if (ctx.body?.trustDevice === true)
                    throw new APIError('FORBIDDEN', {
                      code: 'AUTH_OPERATION_NOT_ALLOWED',
                      message: 'Device trust requires a sign-in challenge.',
                    });
                  const [factor] = await transaction
                    .select({
                      lockedUntil: twoFactor.lockedUntil,
                      verified: twoFactor.verified,
                    })
                    .from(twoFactor)
                    .where(eq(twoFactor.userId, current.user.id));
                  if (!factor || factor.verified === false)
                    throw invalidCredentials();
                  if (factor.lockedUntil && factor.lockedUntil > new Date())
                    throw new APIError('TOO_MANY_REQUESTS', {
                      code: 'ACCOUNT_TEMPORARILY_LOCKED',
                      message: 'Try again later',
                    });
                  if (factor.lockedUntil)
                    await transaction
                      .update(twoFactor)
                      .set({ failedVerificationCount: 0, lockedUntil: null })
                      .where(eq(twoFactor.userId, current.user.id));
                  return captured;
                }
                await transaction
                  .delete(verification)
                  .where(eq(verification.identifier, state.sourceKey));
                await transaction.insert(verification).values({
                  identifier: state.sourceKey,
                  value: serializeVersion({
                    ...captured,
                    persistentUntil: current.session.persistent
                      ? current.session.expiresAt.getTime()
                      : undefined,
                  }),
                  expiresAt: new Date(
                    Math.min(
                      current.session.expiresAt.getTime(),
                      Date.now() + 10 * 60 * 1000,
                    ),
                  ),
                });
                return captured;
              });
              return;
            }
            if (ctx.path === '/sign-out' && state.sourceKey && !state.userId) {
              const marker = await db.transaction((transaction) =>
                storedVersion(transaction, state.sourceKey!),
              );
              state.userId = marker?.userId;
            }
            if (ctx.path === '/change-password') {
              return {
                context: { body: { ...ctx.body, revokeOtherSessions: true } },
              };
            }
            const identifier = await ctx.getSignedCookie(
              ctx.context.createAuthCookie('two_factor').name,
              ctx.context.secret,
            );
            if (identifier && /^2fa-[a-zA-Z0-9_-]+$/.test(identifier)) {
              state.challenge = identifier;
              state.credential = await db
                .transaction((transaction) =>
                  storedChallenge(transaction, identifier),
                )
                .then((version) => version ?? undefined);
            }
            // Enrollment has an authenticated pre-MFA session; sign-in challenges do not.
            if (MFA_PATHS.has(ctx.path ?? '') && !current && !state.credential)
              throw invalidCredentials();
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) =>
            Boolean(ctx.request) &&
            (ctx.path === '/sign-in/email' ||
              ctx.path === '/sign-out' ||
              MFA_PATHS.has(ctx.path ?? '') ||
              REVOCATION_PATHS.has(ctx.path ?? '')),
          handler: createAuthMiddleware(async (ctx) => {
            if (!ctx.request) return;
            const state = requests.get(ctx.request);
            requests.delete(ctx.request);
            const returned = ctx.context.returned as
              | {
                  user?: unknown;
                  status?: boolean;
                  success?: boolean;
                  twoFactorRedirect?: boolean;
                }
              | APIError
              | undefined;
            if (!state) return;
            if (state.stepUp && state.credential && state.sourceSessionId) {
              const captured = state.credential;
              const sourceSessionId = state.sourceSessionId;
              const successful =
                !(returned instanceof APIError) && Boolean(returned?.user);
              if (
                !successful &&
                (!(returned instanceof APIError) ||
                  returned.body?.code !== 'INVALID_CODE')
              )
                return;
              const allowed = await db.transaction(async (transaction) => {
                await lockUser(transaction, captured.userId);
                if (
                  !sameVersion(
                    captured,
                    await credentialVersion(transaction, captured.userId),
                  )
                )
                  return false;
                if (!successful) {
                  await transaction
                    .update(twoFactor)
                    .set({
                      failedVerificationCount: sql`coalesce(${twoFactor.failedVerificationCount},0)+1`,
                      lockedUntil: sql`case when coalesce(${twoFactor.failedVerificationCount},0)+1 >= 10 then ${new Date(Date.now() + 900_000).toISOString()}::timestamp else ${twoFactor.lockedUntil} end`,
                    })
                    .where(eq(twoFactor.userId, captured.userId));
                  return true;
                }
                const [factor] = await transaction
                  .select({ lockedUntil: twoFactor.lockedUntil })
                  .from(twoFactor)
                  .where(eq(twoFactor.userId, captured.userId));
                if (
                  !factor ||
                  (factor.lockedUntil && factor.lockedUntil > new Date())
                )
                  return false;
                const updated = await transaction
                  .update(session)
                  .set({ mfaVerifiedAt: new Date() })
                  .where(
                    and(
                      eq(session.id, sourceSessionId),
                      eq(session.userId, captured.userId),
                      gt(session.expiresAt, new Date()),
                    ),
                  )
                  .returning({ id: session.id });
                if (!updated.length) return false;
                await transaction
                  .update(twoFactor)
                  .set({ failedVerificationCount: 0, lockedUntil: null })
                  .where(eq(twoFactor.userId, captured.userId));
                return true;
              });
              if (!allowed) throw invalidCredentials();
              return;
            }
            if (returned instanceof APIError) return;
            if (
              ctx.path === '/sign-in/email' &&
              (returned?.twoFactorRedirect || ctx.context.newSession)
            ) {
              const captured = state.credential;
              if (!captured) return rejectNewSession(ctx);
              const identifier = responseChallenge(ctx);
              if (returned?.twoFactorRedirect && !identifier)
                return rejectNewSession(ctx);
              const accepted = await db.transaction(async (transaction) => {
                await lockUser(transaction, captured.userId);
                if (
                  !sameVersion(
                    captured,
                    await credentialVersion(transaction, captured.userId),
                  )
                ) {
                  if (identifier)
                    await deleteChallenge(transaction, identifier);
                  return false;
                }
                if (identifier) {
                  const [challenge] = await transaction
                    .select({ expiresAt: verification.expiresAt })
                    .from(verification)
                    .where(
                      and(
                        eq(verification.identifier, identifier),
                        eq(verification.value, captured.userId),
                      ),
                    )
                    .limit(1);
                  if (!challenge) return false;
                  await transaction.insert(verification).values({
                    identifier: `${CHALLENGE_PREFIX}${identifier}`,
                    value: serializeVersion({
                      ...captured,
                      persistentUntil: state.persistentUntil,
                    }),
                    expiresAt: challenge.expiresAt,
                  });
                } else if (ctx.context.newSession) {
                  const data = ctx.context.newSession;
                  let trustedDeviceId: string | null = null;
                  if (data.user.twoFactorEnabled) {
                    if (!state.previousTrustDigest) return false;
                    const device = await bindIssuedTrust(
                      transaction,
                      ctx,
                      captured.userId,
                      state.previousTrustDigest,
                    );
                    if (!device || device.expiresAt.getTime() <= Date.now())
                      return false;
                    trustedDeviceId = device.id;
                    if (state.persistentUntil)
                      state.persistentUntil = device.expiresAt.getTime();
                  }
                  await transaction
                    .update(session)
                    .set({
                      trustedDeviceId,
                      persistent: Boolean(state.persistentUntil),
                      ...(state.persistentUntil
                        ? { expiresAt: new Date(state.persistentUntil) }
                        : {}),
                    })
                    .where(eq(session.id, data.session.id));
                }
                return true;
              });
              if (!accepted) return rejectNewSession(ctx);
              if (!identifier && ctx.context.newSession)
                await setSessionCookie(
                  ctx,
                  ctx.context.newSession,
                  !state.persistentUntil,
                  state.persistentUntil
                    ? {
                        maxAge: Math.max(
                          0,
                          Math.ceil(
                            (state.persistentUntil - Date.now()) / 1000,
                          ),
                        ),
                      }
                    : undefined,
                );
            } else if (
              MFA_PATHS.has(ctx.path ?? '') &&
              ctx.context.newSession?.session &&
              (state.challenge || state.sourceSessionId)
            ) {
              const created = ctx.context.newSession.session;
              const captured = state.credential;
              const accepted =
                captured &&
                (await db.transaction(async (transaction) => {
                  await lockUser(transaction, captured.userId);
                  const markerKey = state.sourceSessionId
                    ? state.sourceKey!
                    : `${CHALLENGE_PREFIX}${state.challenge}`;
                  const marker = await storedVersion(transaction, markerKey);
                  if (
                    !marker ||
                    !sameVersion(marker, captured) ||
                    !sameVersion(
                      captured,
                      await credentialVersion(transaction, captured.userId),
                    )
                  )
                    return false;
                  // Completing enrollment revokes sibling pre-MFA origins as well.
                  if (state.sourceSessionId)
                    await revokeCredentials(
                      transaction,
                      captured.userId,
                      created.id,
                      markerKey,
                    );
                  let trustedDeviceId: string | null = null;
                  state.persistentUntil = marker.persistentUntil;
                  if (
                    !state.sourceSessionId &&
                    ctx.path === '/two-factor/verify-totp' &&
                    ctx.body?.trustDevice === true
                  ) {
                    const device = await bindIssuedTrust(
                      transaction,
                      ctx,
                      captured.userId,
                    );
                    if (!device || device.expiresAt.getTime() <= Date.now())
                      return false;
                    trustedDeviceId = device.id;
                    if (state.persistentUntil)
                      state.persistentUntil = device.expiresAt.getTime();
                  }
                  await transaction
                    .update(session)
                    .set({
                      mfaVerifiedAt: new Date(),
                      trustedDeviceId,
                      persistent: Boolean(state.persistentUntil),
                      ...(state.persistentUntil
                        ? { expiresAt: new Date(state.persistentUntil) }
                        : {}),
                    })
                    .where(eq(session.id, created.id));
                  const acceptedVersion = state.sourceSessionId
                    ? await credentialVersion(transaction, captured.userId)
                    : captured;
                  await transaction
                    .update(verification)
                    .set({
                      value: serializeVersion({
                        ...acceptedVersion,
                        completedSessionId: created.id,
                      }),
                    })
                    .where(eq(verification.identifier, markerKey));
                  return true;
                }));
              if (!accepted) return rejectNewSession(ctx);
              await setSessionCookie(
                ctx,
                ctx.context.newSession!,
                !state.persistentUntil,
                state.persistentUntil
                  ? {
                      maxAge: Math.max(
                        0,
                        Math.ceil((state.persistentUntil - Date.now()) / 1000),
                      ),
                    }
                  : undefined,
              );
            } else if (
              REVOCATION_PATHS.has(ctx.path ?? '') &&
              state.userId &&
              (returned?.user || returned?.status === true)
            ) {
              const keep =
                ctx.path === '/change-password'
                  ? ctx.context.newSession?.session.id
                  : ctx.path === '/revoke-other-sessions'
                    ? ctx.context.session?.session.id
                    : undefined;
              await db.transaction(async (transaction) => {
                await lockUser(transaction, state.userId!);
                if (ctx.path === '/revoke-other-sessions' && keep)
                  await revokeOtherAdminCredentials(
                    transaction,
                    state.userId!,
                    keep,
                  );
                else await revokeCredentials(transaction, state.userId!, keep);
              });
              if (ctx.path === '/change-password' && ctx.context.newSession)
                await setSessionCookie(ctx, ctx.context.newSession, true);
              expireChallengeCookies(ctx);
            } else if (ctx.path === '/sign-out' && returned?.success === true) {
              if (state.sourceKey && state.userId)
                await db.transaction(async (transaction) => {
                  await lockUser(transaction, state.userId!);
                  await invalidateSource(transaction, state.sourceKey!);
                });
              if (state.challenge && state.credential)
                await db.transaction(async (transaction) => {
                  await lockUser(transaction, state.credential!.userId);
                  const marker = await storedChallenge(
                    transaction,
                    state.challenge!,
                  );
                  if (marker?.completedSessionId)
                    await transaction
                      .delete(session)
                      .where(
                        and(
                          eq(session.id, marker.completedSessionId),
                          eq(session.userId, marker.userId),
                        ),
                      );
                  await deleteChallenge(transaction, state.challenge!);
                });
              expireChallengeCookies(ctx);
            }
          }),
        },
      ],
    },
  };
}
