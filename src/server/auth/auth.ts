import 'server-only';

import { drizzleAdapter } from 'better-auth/adapters/drizzle';
import { betterAuth } from 'better-auth';
import { twoFactor } from 'better-auth/plugins';

import { safeAuthLog } from '@/server/observability/safe-log';
import { isNetlify } from '@/server/config/platform';
import { db } from '@/server/db/client';
import * as schema from '@/server/db/schema';

import {
  PERSISTENT_SESSION_SECONDS,
  SHORT_SESSION_SECONDS,
  TRUST_DEVICE_SECONDS,
} from './trusted-device';
import { adminSessionPolicyPlugin } from './admin-session-policy';
import { loginProtectionPlugin } from './login-protection';
import { authRateLimitStorage } from './rate-limit-storage';
import { credentialRevocationPlugin } from './credential-revocation';

const isProduction = process.env.NODE_ENV === 'production';

function requiredProductionAuthValue(
  value: string | undefined,
  name: 'BETTER_AUTH_SECRET' | 'BETTER_AUTH_URL',
) {
  if (isProduction && !value) {
    throw new Error(`${name} is required in production.`);
  }

  return value;
}

const applicationOrigin =
  requiredProductionAuthValue(process.env.BETTER_AUTH_URL, 'BETTER_AUTH_URL') ??
  'http://localhost:3000';
const authSecret = requiredProductionAuthValue(
  process.env.BETTER_AUTH_SECRET,
  'BETTER_AUTH_SECRET',
);

export const auth = betterAuth({
  logger: { level: 'warn', log: safeAuthLog },
  // Let our HTTP boundary handle unexpected errors before Better Call logs them.
  onAPIError: { throw: true },
  database: drizzleAdapter(db, { provider: 'pg', schema }),
  baseURL: applicationOrigin,
  secret: authSecret,
  trustedOrigins: [applicationOrigin],
  emailAndPassword: {
    enabled: true,
    disableSignUp: true,
    minPasswordLength: 14,
  },
  // Preserve the existing credential-only schema after Better Auth 1.7.7
  // stopped declaring issuer as a core account field. No schema rewrite needed.
  account: {
    additionalFields: {
      issuer: {
        type: 'string',
        required: true,
        defaultValue: 'local:credential',
        input: false,
      },
    },
  },
  rateLimit: { customStorage: authRateLimitStorage },
  session: {
    expiresIn: PERSISTENT_SESSION_SECONDS,
    disableSessionRefresh: true,
    additionalFields: {
      persistent: { type: 'boolean', defaultValue: false, input: false },
      trustedDeviceId: { type: 'string', required: false, input: false },
      mfaVerifiedAt: {
        type: 'date',
        required: false,
        input: false,
      },
    },
  },
  databaseHooks: {
    session: {
      create: {
        // Better Auth's browser-only default lasts 24 hours. Issue every session short
        // until our credential finalizer binds an explicit opt-in to its password login.
        before: async (created) => ({
          data: {
            ...created,
            expiresAt: new Date(Date.now() + SHORT_SESSION_SECONDS * 1000),
          },
        }),
      },
    },
  },
  user: {
    additionalFields: {
      role: {
        type: 'string',
        required: true,
        defaultValue: 'ADMIN',
        input: false,
      },
      active: {
        type: 'boolean',
        required: true,
        defaultValue: true,
        input: false,
      },
      mustChangePassword: {
        type: 'boolean',
        required: true,
        defaultValue: false,
        input: false,
      },
      setupCredentialExpiresAt: {
        type: 'date',
        required: false,
        input: false,
      },
    },
  },
  advanced: {
    useSecureCookies: isProduction,
    ipAddress: {
      ipAddressHeaders: isNetlify()
        ? ['x-nf-client-connection-ip']
        : ['x-forwarded-for'],
    },
    database: {
      generateId: 'uuid',
    },
  },
  plugins: [
    adminSessionPolicyPlugin(),
    twoFactor({
      issuer: 'Guteli Bakery',
      trustDeviceMaxAge: TRUST_DEVICE_SECONDS,
      accountLockout: { enabled: true },
    }),
    loginProtectionPlugin(),
    credentialRevocationPlugin(),
  ],
});
