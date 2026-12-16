import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it, vi } from 'vitest';

import { LoginForm } from '@/components/admin/LoginForm';
import { MfaChallenge } from '@/components/admin/MfaChallenge';
import { MfaEnrollment } from '@/components/admin/MfaEnrollment';
import { OwnerEmailForm } from '@/components/admin/OwnerEmailForm';
import { PasswordChangeForm } from '@/components/admin/PasswordChangeForm';
import { SecurityStepUp } from '@/components/admin/SecurityStepUp';

vi.mock('next/navigation', () => ({ useRouter: () => ({}) }));
vi.mock('@/components/admin/auth-client', () => ({ adminAuthClient: {} }));

describe('native submission of administrative authentication forms', () => {
  it.each([
    ['login', () => <LoginForm />],
    ['TOTP and backup code challenge', () => <MfaChallenge />],
    ['MFA enrollment', () => <MfaEnrollment />],
    ['password change', () => <PasswordChangeForm />],
    ['MFA step up', () => <SecurityStepUp />],
    [
      'owner backup email verification',
      () => (
        <OwnerEmailForm
          slot="backup"
          initial={{
            email: null,
            revision: '00000000-0000-4000-8000-000000000001',
            verification: 'pending',
            serviceAvailable: true,
            testsAvailable: true,
            enabled: false,
            receivingOrders: false,
          }}
        />
      ),
    ],
  ])(
    'uses a fixed POST target and serializes no credentials for %s',
    (_, render) => {
      const html = renderToStaticMarkup(render());
      const forms = [...html.matchAll(/<form\b([^>]*)>([\s\S]*?)<\/form>/g)];
      expect(forms.length).toBeGreaterThan(0);
      for (const [, attributes, content] of forms) {
        expect(attributes).toMatch(/\bmethod="post"/i);
        expect(attributes).toMatch(/\baction="\/admin\/login"/);
        // Controlled values are read by React. Native HTML submission has no
        // credential fields, including if the action fails or JS never loads.
        expect(content).not.toMatch(
          /<(?:input|button|select|textarea)\b[^>]*\s(?:name|formaction|formmethod)=/i,
        );
      }
    },
  );
});
