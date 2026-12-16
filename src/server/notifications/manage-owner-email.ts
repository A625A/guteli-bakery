import 'server-only';

import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from 'node:crypto';
import { eq } from 'drizzle-orm';
import { z } from 'zod';

import {
  authorizeOwnerAccess,
  requireOwner,
  type AuthorizedActor,
} from '@/server/auth/authorize';
import { revalidateActorAfterLock } from '@/server/auth/revalidate-actor';
import {
  assertRecentReauthentication,
  MAX_REAUTHENTICATION_AGE_SECONDS,
} from '@/server/auth/reauth';
import { db } from '@/server/db/client';
import { auditLogs, ownerEmailSettings } from '@/server/db/schema';
import { consumeFixedWindowRateLimit } from '@/server/security/rate-limit';
import { requireTrustedMutationOrigin } from '@/server/security/origin';

import {
  activeEmailDestination,
  OWNER_EMAIL_SETTINGS_ID,
  readOwnerEmailDestination,
  verifiedDestinationEmail,
  type OwnerEmailDestination,
  type EmailSlot,
} from './email-destination';
import { gmailConnected } from './gmail';
import { sendConfiguredEmail } from './email-provider';
import {
  emailAddress,
  emailProviderFingerprint,
  readEmailProviderSettings,
  readEmailSettings,
} from './email-settings';

const MINUTE_MS = 60_000;
const revision = z.uuid();
const slot = z.enum(['primary', 'backup']).optional();
export const ownerEmailMutation = z.discriminatedUnion('action', [
  z.strictObject({
    action: z.literal('save'),
    slot,
    revision,
    email: emailAddress,
  }),
  z.strictObject({
    slot,
    action: z.literal('request-verification'),
    revision,
    email: emailAddress,
  }),
  z.strictObject({
    slot,
    action: z.literal('verify'),
    revision,
    code: z
      .string()
      .trim()
      .regex(/^[A-Za-z0-9_-]{22}$/),
  }),
  z.strictObject({ slot, action: z.literal('enable'), revision }),
  z.strictObject({ slot, action: z.literal('disable'), revision }),
  z.strictObject({ slot, action: z.literal('test'), revision }),
]);
export type OwnerEmailMutation = z.infer<typeof ownerEmailMutation>;

const limits = {
  'request-verification': { limit: 5, windowMs: 60 * MINUTE_MS },
  verify: { limit: 10, windowMs: 15 * MINUTE_MS },
  test: { limit: 3, windowMs: 60 * MINUTE_MS },
} as const;

const digest = (value: string) => createHash('sha256').update(value).digest();

function describeDestination(
  destination: OwnerEmailDestination,
  env: Record<string, string | undefined>,
  now: Date,
) {
  const provider = readEmailProviderSettings(env);
  const orderSettings = readEmailSettings(env);
  const providerChanged =
    provider &&
    destination.providerFingerprint !== emailProviderFingerprint(provider);
  const verified = Boolean(destination.verifiedAt && !providerChanged);
  const pending = Boolean(
    destination.challengeExpiresAt &&
    destination.challengeExpiresAt > now &&
    !providerChanged,
  );
  return {
    email: destination.email,
    revision: destination.revision,
    verification: verified ? 'verified' : pending ? 'pending' : 'unverified',
    serviceAvailable: Boolean(provider),
    testsAvailable: Boolean(
      provider && env.EMAIL_SETTINGS_TEST_ENABLED === 'true',
    ),
    enabled: destination.enabled,
    receivingOrders: Boolean(
      orderSettings &&
      now >= new Date(orderSettings.EMAIL_SEND_AFTER) &&
      activeEmailDestination(destination, orderSettings),
    ),
  } as const;
}

export type OwnerEmailStatus = ReturnType<typeof describeDestination>;

export async function getOwnerEmailStatus(
  actor: AuthorizedActor,
  slot: EmailSlot = 'primary',
) {
  authorizeOwnerAccess(actor);
  const destination = await readOwnerEmailDestination(db, undefined, slot);
  if (!destination) throw new Error('Owner email settings are missing');
  return describeDestination(destination, process.env, new Date());
}

type Outcome =
  | {
      code:
        | 'SAVED'
        | 'DUPLICATE_EMAIL'
        | 'VERIFICATION_REQUESTED'
        | 'VERIFIED'
        | 'ENABLED'
        | 'DISABLED'
        | 'TEST_ACCEPTED'
        | 'PROVIDER_ERROR'
        | 'STALE_SETTINGS'
        | 'VERIFICATION_INVALID'
        | 'VERIFICATION_REQUIRED'
        | 'SERVICE_UNAVAILABLE';
      settings: OwnerEmailStatus;
    }
  | { code: 'RATE_LIMITED'; retryAfterSeconds: number };

export async function updateOwnerEmail(
  headers: Headers,
  change: OwnerEmailMutation,
  requestId: string,
  {
    env = process.env,
    fetchImpl,
  }: {
    env?: Record<string, string | undefined>;
    fetchImpl?: typeof fetch;
  } = {},
): Promise<Outcome> {
  requireTrustedMutationOrigin(headers);
  const actor = await requireOwner(headers);
  const provider = readEmailProviderSettings(env);

  const awaitingGrant =
    provider?.EMAIL_PROVIDER === 'gmail' && !(await gmailConnected(provider));
  const prepared = await db.transaction(async (tx) => {
    // Always lock in the same order, including concurrent changes to both addresses.
    const primary = await readOwnerEmailDestination(tx, 'update');
    const backup = await readOwnerEmailDestination(tx, 'update', 'backup');
    const destination = change.slot === 'backup' ? backup : primary;
    const other = change.slot === 'backup' ? primary : backup;
    if (!destination) throw new Error('Owner email settings are missing');
    const destinationId = destination.id;
    const { actor: current, now } = await revalidateActorAfterLock(tx, actor);
    authorizeOwnerAccess(current);
    if (change.action !== 'disable')
      assertRecentReauthentication(
        current,
        MAX_REAUTHENTICATION_AGE_SECONDS,
        now,
      );

    const outcome = (
      code: Exclude<Outcome['code'], 'RATE_LIMITED'>,
      row = destination,
    ) => ({
      code,
      settings: describeDestination(
        row,
        awaitingGrant ? { ...env, EMAIL_PROVIDER_READY: 'false' } : env,
        now,
      ),
    });
    if (change.revision !== destination.revision)
      return outcome('STALE_SETTINGS');
    async function audit(action: string) {
      await tx.insert(auditLogs).values({
        actorId: current.userId,
        entityType: 'OWNER_EMAIL_SETTINGS',
        entityId: destinationId,
        action,
        requestId,
      });
    }

    async function update(
      values: Partial<OwnerEmailDestination>,
      action: string,
    ) {
      const [saved] = await tx
        .update(ownerEmailSettings)
        .set({ ...values, revision: randomUUID() })
        .where(eq(ownerEmailSettings.id, destinationId))
        .returning();
      await audit(action);
      return saved;
    }

    if (
      'email' in change &&
      other?.email?.toLowerCase() === change.email.toLowerCase()
    )
      return outcome('DUPLICATE_EMAIL');
    if (change.action === 'save') {
      if (destination.email === change.email) return outcome('SAVED');
      return outcome(
        'SAVED',
        await update(
          {
            email: change.email,
            enabled: false,
            verifiedAt: null,
            providerFingerprint: null,
            challengeDigest: null,
            challengeExpiresAt: null,
          },
          'OWNER_EMAIL_SAVED',
        ),
      );
    }
    if (change.action === 'disable') {
      if (!destination.enabled) return outcome('DISABLED');
      return outcome(
        'DISABLED',
        await update({ enabled: false }, 'OWNER_EMAIL_DISABLED'),
      );
    }

    if (
      awaitingGrant ||
      !provider ||
      (change.action !== 'enable' && env.EMAIL_SETTINGS_TEST_ENABLED !== 'true')
    )
      return outcome('SERVICE_UNAVAILABLE');
    if (change.action in limits) {
      const budget = await consumeFixedWindowRateLimit(tx, {
        ...limits[change.action as keyof typeof limits],
        policy: `owner-email-${change.action}`,
        subject: OWNER_EMAIL_SETTINGS_ID,
        now,
      });
      if (!budget.allowed)
        return {
          code: 'RATE_LIMITED' as const,
          retryAfterSeconds: budget.retryAfterSeconds,
        };
    }

    const fingerprint = emailProviderFingerprint(provider);

    if (change.action === 'request-verification') {
      const code = randomBytes(16).toString('base64url');
      const saved = await update(
        {
          email: change.email,
          providerFingerprint: fingerprint,
          enabled: false,
          verifiedAt: null,
          challengeDigest: digest(code).toString('hex'),
          challengeExpiresAt: new Date(now.getTime() + 15 * MINUTE_MS),
        },
        'OWNER_EMAIL_VERIFICATION_REQUESTED',
      );
      return {
        ...outcome('VERIFICATION_REQUESTED', saved),
        message: {
          to: change.email,
          key: saved.revision,
          subject: 'Verifica tu correo para pedidos — Güteli',
          text: `Copia este código en Configuración de la tienda: ${code}\n\nEl código vence en 15 minutos y solo se puede usar una vez.`,
        },
      };
    }

    if (change.action === 'verify') {
      if (
        !destination.challengeDigest ||
        !destination.challengeExpiresAt ||
        destination.challengeExpiresAt <= now ||
        destination.providerFingerprint !== fingerprint ||
        !timingSafeEqual(
          Buffer.from(destination.challengeDigest, 'hex'),
          digest(change.code),
        )
      ) {
        return outcome('VERIFICATION_INVALID');
      }
      return outcome(
        'VERIFIED',
        await update(
          {
            verifiedAt: now,
            challengeDigest: null,
            challengeExpiresAt: null,
          },
          'OWNER_EMAIL_VERIFIED',
        ),
      );
    }

    const to = verifiedDestinationEmail(destination, provider);
    if (!to) return outcome('VERIFICATION_REQUIRED');

    if (change.action === 'enable') {
      if (destination.enabled) return outcome('ENABLED');
      return outcome(
        'ENABLED',
        await update({ enabled: true }, 'OWNER_EMAIL_ENABLED'),
      );
    }

    await audit('OWNER_EMAIL_TEST_REQUESTED');
    return {
      ...outcome('TEST_ACCEPTED'),
      message: {
        to,
        key: randomUUID(),
        subject: 'Prueba de correo para pedidos — Güteli',
        text: 'Este mensaje comprueba el correo configurado en tu panel de Güteli.',
      },
    };
  });

  if (!('message' in prepared) || !prepared.message || !provider)
    return prepared;
  const { message, code, settings } = prepared;
  const sent = await sendConfiguredEmail(
    provider,
    {
      from: provider.EMAIL_FROM,
      to: [message.to],
      subject: message.subject,
      text: message.text,
    },
    `email:settings:${message.key}`,
    fetchImpl,
  );
  return { code: sent.kind === 'accepted' ? code : 'PROVIDER_ERROR', settings };
}
