import { createHash } from 'node:crypto';
import { z } from 'zod';
import { commercialOrdersEnabled } from '../config/commerce';

export const emailAddress = z.string().trim().max(254).pipe(z.email());

const resendSchema = z.object({
  DEPLOYMENT_PLATFORM: z.literal('netlify'),
  EMAIL_PROVIDER_READY: z.literal('true'),
  EMAIL_PROVIDER: z.literal('resend'),
  RESEND_API_KEY: z.string().regex(/^re_[a-zA-Z0-9_-]{21,509}$/),
  EMAIL_FROM: emailAddress.refine(
    (value) => !value.toLowerCase().endsWith('@resend.dev'),
  ),
});
const gmailSchema = z.object({
  DEPLOYMENT_PLATFORM: z.literal('netlify'),
  EMAIL_PROVIDER_READY: z.literal('true'),
  EMAIL_PROVIDER: z.literal('gmail'),
  EMAIL_FROM: emailAddress.refine((value) => value.endsWith('@gmail.com')),
  GMAIL_CLIENT_ID: z
    .string()
    .regex(/^[a-zA-Z0-9_-]+\.apps\.googleusercontent\.com$/),
  GMAIL_CLIENT_SECRET: z.string().min(20),
  GMAIL_TOKEN_KEY: z.string().regex(/^[a-f0-9]{64}$/),
});
export type GmailSettings = z.infer<typeof gmailSchema>;
const providerSchema = z.discriminatedUnion('EMAIL_PROVIDER', [
  resendSchema,
  gmailSchema,
]);
const orderSchema = z.object({
  EMAIL_NOTIFICATIONS_ENABLED: z.literal('true'),
  EMAIL_TEST_CONFIRMED: z.literal('true').optional(),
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

/** Shared provider readiness. Each sending path also has its own authorization. */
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
  // The Gmail callback performs its own test send before storing the grant.
  if (
    provider?.EMAIL_PROVIDER === 'resend' &&
    env.EMAIL_TEST_CONFIRMED !== 'true'
  )
    return null;
  const order = orderSchema.safeParse(env);
  return provider && order.success ? { ...provider, ...order.data } : null;
}

export function emailProviderFingerprint(settings: EmailProviderSettings) {
  return createHash('sha256')
    .update(
      JSON.stringify([
        settings.EMAIL_PROVIDER,
        settings.EMAIL_FROM,
        settings.EMAIL_PROVIDER === 'gmail'
          ? settings.GMAIL_CLIENT_ID
          : settings.RESEND_API_KEY,
      ]),
    )
    .digest('hex');
}
