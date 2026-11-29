import 'server-only';

import { APIError, createAuthMiddleware } from 'better-auth/api';
import { requestTrustDigest, validSessionDevice } from './trusted-device';
import { deleteSessionCookie } from 'better-auth/cookies';
import type { BetterAuthPlugin } from 'better-auth';

import {
  getAdminAuthSessionState,
  isAdminAuthPathAllowed,
  type AdminAuthSessionState,
} from './admin-auth-route-policy';

function passwordChangeRequired() {
  return new APIError('FORBIDDEN', {
    code: 'PASSWORD_CHANGE_REQUIRED',
    message: 'Password change required',
  });
}

function invalidCredentials() {
  return APIError.from('UNAUTHORIZED', {
    code: 'INVALID_EMAIL_OR_PASSWORD',
    message: 'Invalid email or password',
  });
}

function mfaEnrollmentRequired() {
  return new APIError('FORBIDDEN', {
    code: 'MFA_ENROLLMENT_REQUIRED',
    message: 'MFA enrollment required',
  });
}

function operationNotAllowed() {
  return new APIError('FORBIDDEN', {
    code: 'AUTH_OPERATION_NOT_ALLOWED',
    message: 'Authentication operation not allowed',
  });
}

function deniedForState(state: AdminAuthSessionState) {
  switch (state) {
    case 'PASSWORD_CHANGE_REQUIRED':
      return passwordChangeRequired();
    case 'MFA_ENROLLMENT_REQUIRED':
      return mfaEnrollmentRequired();
    case 'MFA_VERIFIED':
      return operationNotAllowed();
    case 'UNAUTHENTICATED_OR_MFA_CHALLENGE':
    case 'PERSISTENT_MFA_REQUIRED':
    case 'MFA_REQUIRED':
    case 'ACCOUNT_INACTIVE':
    case 'SETUP_CREDENTIAL_EXPIRED':
      return invalidCredentials();
  }
}

/** Enforces fail-closed account and session policy on every HTTP auth route. */
export function adminSessionPolicyPlugin(): BetterAuthPlugin {
  return {
    id: 'guteli-admin-session-policy',
    hooks: {
      before: [
        {
          // Pathless endpoints are Better Auth server-only helpers, not HTTP.
          matcher: (ctx) => ctx.path !== undefined,
          handler: createAuthMiddleware(async (ctx) => {
            const path = ctx.path;
            const secret = ctx.context.secret;
            if (!secret) throw new Error('Missing Better Auth secret.');
            const token = await ctx.getSignedCookie(
              ctx.context.authCookies.sessionToken.name,
              secret,
            );
            if (!token) {
              const state = 'UNAUTHENTICATED_OR_MFA_CHALLENGE';
              if (isAdminAuthPathAllowed(state, path)) return;
              throw deniedForState(state);
            }

            const current =
              await ctx.context.internalAdapter.findSession(token);
            if (!current || current.session.expiresAt <= new Date()) {
              deleteSessionCookie(ctx);
              const state = 'UNAUTHENTICATED_OR_MFA_CHALLENGE';
              if (isAdminAuthPathAllowed(state, path)) return;
              throw deniedForState(state);
            }

            const deviceId = current.session.trustedDeviceId as string | null;
            const deviceValid = await validSessionDevice(
              current.user.id,
              deviceId,
              requestTrustDigest(
                ctx.headers,
                ctx.context.createAuthCookie('trust_device').name,
              ),
            );
            const state = getAdminAuthSessionState({
              active: current.user.active,
              role: current.user.role,
              twoFactorEnabled: current.user.twoFactorEnabled,
              mustChangePassword: current.user.mustChangePassword,
              setupCredentialExpiresAt: current.user.setupCredentialExpiresAt,
              mfaVerifiedAt: current.session.mfaVerifiedAt,
              trustedDeviceValid: deviceValid,
              persistent: current.session.persistent === true,
            });
            if (
              state === 'ACCOUNT_INACTIVE' ||
              state === 'SETUP_CREDENTIAL_EXPIRED'
            ) {
              await ctx.context.internalAdapter.deleteUserSessions(
                current.user.id,
              );
              deleteSessionCookie(ctx);
            }
            if (state === 'MFA_REQUIRED') {
              await ctx.context.internalAdapter.deleteSession(
                current.session.token,
              );
              deleteSessionCookie(ctx);
            }

            if (
              state === 'MFA_VERIFIED' &&
              [
                '/change-password',
                '/revoke-session',
                '/revoke-sessions',
                '/revoke-other-sessions',
                '/update-user',
                '/update-session',
              ].includes(path)
            ) {
              const stamp = current.session.mfaVerifiedAt as Date | null;
              const age = stamp ? Date.now() - stamp.getTime() : Number.NaN;
              if (!Number.isFinite(age) || age < 0 || age > 600_000)
                throw new APIError('FORBIDDEN', {
                  code: 'REAUTHENTICATION_REQUIRED',
                  message: 'Confirma tu identidad con un código reciente.',
                });
            }
            if (isAdminAuthPathAllowed(state, path)) return;
            throw deniedForState(state);
          }),
        },
      ],
      after: [
        {
          matcher: (ctx) => ctx.path === '/list-sessions',
          handler: createAuthMiddleware(async (ctx) => {
            const rows: unknown = ctx.context.returned;
            if (Array.isArray(rows))
              return ctx.json(
                rows.map(({ id, createdAt, expiresAt, userAgent }) => ({
                  id,
                  createdAt,
                  expiresAt,
                  userAgent,
                })),
              );
          }),
        },
      ],
    },
  };
}
