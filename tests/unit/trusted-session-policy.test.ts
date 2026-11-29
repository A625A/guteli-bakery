import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));
vi.mock('@/server/auth/session', () => ({ getAdminSession: vi.fn() }));

import { getAdminAuthSessionState } from '@/server/auth/admin-auth-route-policy';
import {
  AuthorizationError,
  type AuthorizedActor,
} from '@/server/auth/authorize';
import { assertRecentReauthentication } from '@/server/auth/reauth';

const now = new Date('2026-11-12T12:00:00.000Z');
const account = {
  active: true,
  role: 'OWNER' as const,
  twoFactorEnabled: true,
  mustChangePassword: false,
  setupCredentialExpiresAt: null,
};

describe('ordinary trusted access and actual recent MFA remain separate', () => {
  it.each([null, new Date(now.getTime() - 9 * 60 * 60 * 1000)])(
    'accepts server-validated device trust for ordinary access with factor timestamp %s',
    (mfaVerifiedAt) => {
      expect(
        getAdminAuthSessionState(
          {
            ...account,
            mfaVerifiedAt,
            trustedDeviceValid: true,
          },
          now,
        ),
      ).toBe('MFA_VERIFIED');
      expect(
        getAdminAuthSessionState(
          {
            ...account,
            mfaVerifiedAt,
            trustedDeviceValid: false,
          },
          now,
        ),
      ).toBe('MFA_REQUIRED');
    },
  );

  it('retains the absolute eight-hour ordinary factor ceiling without current device trust', () => {
    const boundary = new Date(now.getTime() - 8 * 60 * 60 * 1000);
    expect(
      getAdminAuthSessionState(
        {
          ...account,
          mfaVerifiedAt: new Date(boundary.getTime() + 1),
          trustedDeviceValid: false,
        },
        now,
      ),
    ).toBe('MFA_VERIFIED');
    expect(
      getAdminAuthSessionState(
        {
          ...account,
          mfaVerifiedAt: boundary,
          trustedDeviceValid: false,
        },
        now,
      ),
    ).toBe('MFA_REQUIRED');
  });

  it('never lets device trust override an inactive account or mandatory credential replacement', () => {
    expect(
      getAdminAuthSessionState(
        {
          ...account,
          active: false,
          mfaVerifiedAt: now,
          trustedDeviceValid: true,
        },
        now,
      ),
    ).toBe('ACCOUNT_INACTIVE');
    expect(
      getAdminAuthSessionState(
        {
          ...account,
          mustChangePassword: true,
          mfaVerifiedAt: now,
          trustedDeviceValid: true,
        },
        now,
      ),
    ).toBe('PASSWORD_CHANGE_REQUIRED');
  });

  it.each([
    null,
    new Date(NaN),
    new Date(now.getTime() + 1),
    new Date(now.getTime() - 600_001),
  ])(
    'does not treat trust as sensitive-action reauthentication for factor timestamp %s',
    (mfaVerifiedAt) => {
      const actor: AuthorizedActor = {
        sessionId: '11111111-1111-4111-8111-111111111111',
        userId: '22222222-2222-4222-8222-222222222222',
        role: 'OWNER',
        mfaVerifiedAt,
        trustedDeviceId: '33333333-3333-4333-8333-333333333333',
      };
      expect(() => assertRecentReauthentication(actor, 600, now)).toThrowError(
        new AuthorizationError('REAUTHENTICATION_REQUIRED'),
      );
    },
  );
});
