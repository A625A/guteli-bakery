import { createHash } from 'node:crypto';
import { z } from 'zod';
import { commercialOrdersEnabled } from '../config/commerce';

export const emailAddress = z.string().trim().max(254).pipe(z.email());

const providerSchema = z.object({
  DEPLOYMENT_PLATFORM: z.literal('netlify'),
  EMAIL_NOTIFICATIONS_ENABLED: z.literal('true'),
  EMAIL_PROVIDER_READY: z.literal('true'),
  EMAIL_PROVIDER: z.literal('resend'),
  RESEND_API_KEY: z.string().regex(/^re_[a-zA-Z0-9_-]{21,509}$/),
  EMAIL_FROM: emailAddress.refine(
    (value) => !value.toLowerCase().endsWith('@resend.dev'),
  ),
});
const orderSchema = z.object({
  EMAIL_TEST_CONFIRMED: z.literal('true'),
  EMAIL_ADMIN_ORIGIN: z.url().refine((value) => {
    const url = new URL(value);
    return (
      url.protocol === 'https:' &&
      (value === url.origin || value === url.origin + '/')
    );
  }),
  EMAIL_SEND_AFTER: z.iso.datetime({ offset: true }),
});
export type EmailProviderSettings = z.infer<typeof providerSchema>;
export type EmailSettings = EmailProviderSettings & z.infer<typeof orderSchema>;

// Next inlines this value from the build's Netlify context. The scheduled
// function supplies the context of its published deploy from the platform.
function nextDeployContext(env: Record<string, string | undefined>) {
  return env === process.env
    ? process.env.GUTELI_DEPLOY_CONTEXT
    : env.GUTELI_DEPLOY_CONTEXT;
}

/** Verification and test messages have no order data and can run before commerce opens. */
export function readEmailProviderSettings(
  env: Record<string, string | undefined> = process.env,
  deployContext = nextDeployContext(env),
): EmailProviderSettings | null {
  if (deployContext !== 'production') return null;
  const parsed = providerSchema.safeParse(env);
  return parsed.success ? parsed.data : null;
}

export function readEmailSettings(
  env: Record<string, string | undefined> = process.env,
  deployContext = nextDeployContext(env),
): EmailSettings | null {
  if (!commercialOrdersEnabled(env)) return null;
  const provider = readEmailProviderSettings(env, deployContext);
  const order = orderSchema.safeParse(env);
  return provider && order.success ? { ...provider, ...order.data } : null;
}

export function emailProviderFingerprint(settings: EmailProviderSettings) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        settings.EMAIL_PROVIDER,
        settings.EMAIL_FROM,
        settings.RESEND_API_KEY,
      ]),
    )
    .digest('hex');
}
