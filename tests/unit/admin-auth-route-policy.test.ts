import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import {
  ADMIN_AUTH_HTTP_ENDPOINT_POLICY,
  getAdminAuthSessionState,
  isAdminAuthPathAllowed,
  type AdminAuthSessionState,
} from '@/server/auth/admin-auth-route-policy';

describe('admin auth route policy', () => {
  it.each([
    ['UNAUTHENTICATED_OR_MFA_CHALLENGE', '/sign-in/email'],
    ['UNAUTHENTICATED_OR_MFA_CHALLENGE', '/sign-up/email'],
    ['UNAUTHENTICATED_OR_MFA_CHALLENGE', '/get-session'],
    ['UNAUTHENTICATED_OR_MFA_CHALLENGE', '/sign-out'],
    ['UNAUTHENTICATED_OR_MFA_CHALLENGE', '/two-factor/verify-totp'],
    ['UNAUTHENTICATED_OR_MFA_CHALLENGE', '/two-factor/verify-backup-code'],
    ['PASSWORD_CHANGE_REQUIRED', '/change-password'],
    ['PASSWORD_CHANGE_REQUIRED', '/sign-out'],
    ['MFA_ENROLLMENT_REQUIRED', '/two-factor/enable'],
    ['MFA_ENROLLMENT_REQUIRED', '/two-factor/verify-totp'],
    ['MFA_ENROLLMENT_REQUIRED', '/revoke-sessions'],
    ['MFA_VERIFIED', '/update-user'],
    ['MFA_VERIFIED', '/list-sessions'],
    ['MFA_VERIFIED', '/change-password'],
    ['MFA_VERIFIED', '/revoke-sessions'],
    ['MFA_VERIFIED', '/two-factor/verify-totp'],
    ['PERSISTENT_MFA_REQUIRED', '/two-factor/verify-totp'],
    ['PERSISTENT_MFA_REQUIRED', '/get-session'],
    ['PERSISTENT_MFA_REQUIRED', '/sign-out'],
  ] as const)('allows %s to call %s', (state, path) => {
    expect(isAdminAuthPathAllowed(state, path)).toBe(true);
  });

  it.each([
    ['PASSWORD_CHANGE_REQUIRED', '/update-user'],
    ['PASSWORD_CHANGE_REQUIRED', '/two-factor/enable'],
    ['MFA_ENROLLMENT_REQUIRED', '/update-user'],
    ['MFA_ENROLLMENT_REQUIRED', '/list-sessions'],
    ['MFA_REQUIRED', '/update-user'],
    ['ACCOUNT_INACTIVE', '/list-sessions'],
    ['SETUP_CREDENTIAL_EXPIRED', '/update-user'],
    ['MFA_VERIFIED', '/delete-user'],
    ['MFA_VERIFIED', '/two-factor/disable'],
    ['PERSISTENT_MFA_REQUIRED', '/change-password'],
    ['PERSISTENT_MFA_REQUIRED', '/list-sessions'],
    ['PERSISTENT_MFA_REQUIRED', '/update-user'],
    ['PERSISTENT_MFA_REQUIRED', '/two-factor/verify-backup-code'],
  ] as const)('denies %s from calling %s', (state, path) => {
    expect(isAdminAuthPathAllowed(state, path)).toBe(false);
  });

  it('fails closed for an endpoint absent from the installed inventory', () => {
    const states: AdminAuthSessionState[] = [
      'UNAUTHENTICATED_OR_MFA_CHALLENGE',
      'PASSWORD_CHANGE_REQUIRED',
      'MFA_ENROLLMENT_REQUIRED',
      'MFA_REQUIRED',
      'PERSISTENT_MFA_REQUIRED',
      'MFA_VERIFIED',
      'ACCOUNT_INACTIVE',
      'SETUP_CREDENTIAL_EXPIRED',
    ];

    for (const state of states) {
      expect(isAdminAuthPathAllowed(state, '/future-protected-endpoint')).toBe(
        false,
      );
    }
    expect(ADMIN_AUTH_HTTP_ENDPOINT_POLICY).not.toHaveProperty(
      '/future-protected-endpoint',
    );
  });

  it('allows factor-only renewal only for explicitly persistent sessions', () => {
    const stored = {
      active: true,
      role: 'OWNER' as const,
      twoFactorEnabled: true,
      mustChangePassword: false,
      setupCredentialExpiresAt: null,
      mfaVerifiedAt: new Date('2026-11-12T00:00:00.000Z'),
    };
    const now = new Date('2026-11-12T08:00:00.000Z');
    expect(getAdminAuthSessionState({ ...stored, persistent: true }, now)).toBe(
      'PERSISTENT_MFA_REQUIRED',
    );
    expect(
      getAdminAuthSessionState({ ...stored, persistent: false }, now),
    ).toBe('MFA_REQUIRED');
  });

  it('derives an authoritative session state from user policy and MFA marker', () => {
    const base = {
      active: true,
      mustChangePassword: false,
      role: 'OWNER',
      setupCredentialExpiresAt: null,
      twoFactorEnabled: true,
    } as const;

    expect(
      getAdminAuthSessionState({ ...base, mfaVerifiedAt: new Date() }),
    ).toBe('MFA_VERIFIED');
    expect(getAdminAuthSessionState({ ...base, mfaVerifiedAt: null })).toBe(
      'MFA_REQUIRED',
    );
    expect(
      getAdminAuthSessionState({
        ...base,
        active: false,
        mfaVerifiedAt: new Date(),
      }),
    ).toBe('ACCOUNT_INACTIVE');
    expect(
      getAdminAuthSessionState({
        ...base,
        mustChangePassword: true,
        setupCredentialExpiresAt: new Date(0),
        mfaVerifiedAt: null,
      }),
    ).toBe('SETUP_CREDENTIAL_EXPIRED');
    expect(
      getAdminAuthSessionState({
        ...base,
        mustChangePassword: true,
        mfaVerifiedAt: null,
      }),
    ).toBe('PASSWORD_CHANGE_REQUIRED');
    expect(
      getAdminAuthSessionState({
        ...base,
        twoFactorEnabled: false,
        mfaVerifiedAt: null,
      }),
    ).toBe('MFA_ENROLLMENT_REQUIRED');
  });

  it.each([
    [
      'one millisecond before eight hours',
      new Date('2026-11-10T04:00:00.001Z'),
      'MFA_VERIFIED',
    ],
    [
      'exactly eight hours',
      new Date('2026-11-10T04:00:00.000Z'),
      'MFA_REQUIRED',
    ],
    [
      'more than eight hours',
      new Date('2026-11-10T03:59:59.999Z'),
      'MFA_REQUIRED',
    ],
    ['future timestamp', new Date('2026-11-10T12:00:00.001Z'), 'MFA_REQUIRED'],
    ['invalid timestamp', new Date(Number.NaN), 'MFA_REQUIRED'],
  ] as const)(
    'enforces the absolute MFA lifetime for %s',
    (_label, mfaVerifiedAt, expected) => {
      expect(
        getAdminAuthSessionState(
          {
            active: true,
            mustChangePassword: false,
            role: 'OWNER',
            setupCredentialExpiresAt: null,
            twoFactorEnabled: true,
            mfaVerifiedAt,
          },
          new Date('2026-11-10T12:00:00.000Z'),
        ),
      ).toBe(expected);
    },
  );
});
