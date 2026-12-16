import { createHash, randomUUID } from 'node:crypto';
import { and, asc, eq, isNull, lte, or, sql } from 'drizzle-orm';
import { outboxEvents } from '../db/schema';
import type { OrdersDatabase } from '../orders/types';
import {
  activeEmailDestination,
  readOwnerEmailDestination,
} from './email-destination';
import { buildOwnerOrderEmail } from './email-message';
import type { EmailSettings } from './email-settings';
import { OWNER_EMAIL_EVENT } from './email-outbox';
import { sendConfiguredEmail } from './email-provider';

const MAX_ATTEMPTS = 5;
// Stop conservatively before Resend's 24h key expiry. A late ambiguous retry could duplicate mail.
const SAFE_RETRY_WINDOW_MS = 23 * 60 * 60 * 1000;
const fingerprint = (settings: EmailSettings, email: string) =>
  createHash('sha256')
    .update(
      JSON.stringify([
        settings.EMAIL_FROM,
        email,
        settings.EMAIL_ADMIN_ORIGIN,
        settings.EMAIL_PROVIDER === 'gmail'
          ? settings.GMAIL_CLIENT_ID
          : settings.RESEND_API_KEY,
      ]),
    )
    .digest('hex');

type Options = {
  database: OrdersDatabase;
  settings: EmailSettings | null;
  fetchImpl?: typeof fetch;
  now?: () => Date;
};

/** One durable, leased claim. Safe across scheduled/serverless restarts and concurrent runs. */
export async function processNextOwnerEmail({
  database,
  settings,
  fetchImpl,
  now = () => new Date(),
}: Options) {
  if (!settings) return 'DISABLED';
  const prepared = await database.transaction(async (transaction) => {
    const primary = activeEmailDestination(
      await readOwnerEmailDestination(transaction, 'share'),
      settings,
    );
    if (!primary) return { disabled: true as const };
    const [event] = await transaction
      .select()
      .from(outboxEvents)
      .where(
        and(
          eq(outboxEvents.eventType, OWNER_EMAIL_EVENT),
          eq(outboxEvents.state, 'PENDING'),
          lte(outboxEvents.nextAttemptAt, now()),
          or(
            isNull(outboxEvents.leaseExpiresAt),
            lte(outboxEvents.leaseExpiresAt, now()),
          ),
        ),
      )
      .orderBy(
        sql`CASE WHEN ${outboxEvents.payload}->'ownerEmail'->>'destinationRevision' = ${primary.revision} THEN 0 ELSE 1 END`,
        asc(outboxEvents.createdAt),
        asc(outboxEvents.id),
      )
      .limit(1)
      .for('update', { skipLocked: true });
    if (!event) return null;
    const block = async (code: string, unknown = false) => {
      await transaction
        .update(outboxEvents)
        .set({
          state: 'BLOCKED',
          deliveryStatus: unknown ? 'UNKNOWN' : 'BLOCKED',
          lastErrorCode: code,
          attemptToken: null,
          leaseExpiresAt: null,
          updatedAt: now(),
        })
        .where(eq(outboxEvents.id, event.id));
      return { blocked: true as const, disabled: false as const };
    };
    if (event.createdAt < new Date(settings.EMAIL_SEND_AFTER))
      return block('EMAIL_BEFORE_ACTIVATION');
    if (!event.payload.ownerEmail || !event.dedupeKey)
      return block('EMAIL_INVALID_EVENT');
    // Gmail has no idempotency key. A worker lost after transmission cannot safely replay it.
    if (
      settings.EMAIL_PROVIDER === 'gmail' &&
      event.deliveryStatus === 'SENDING'
    )
      return block('EMAIL_SEND_OUTCOME_UNKNOWN', true);
    const data = event.payload.ownerEmail;
    if (data.destinationRevision !== primary.revision)
      return block('EMAIL_DESTINATION_CHANGED', event.attempts > 0);
    let destination = primary;
    if (data.usingBackup) {
      const backup = activeEmailDestination(
        await readOwnerEmailDestination(transaction, 'share', 'backup'),
        settings,
      );
      if (!backup || backup.revision !== data.backupRevision)
        return block('EMAIL_DESTINATION_CHANGED', event.attempts > 0);
      destination = backup;
    }
    const configurationFingerprint = fingerprint(settings, destination.email);
    if (
      data.frozen &&
      (data.frozen.configurationFingerprint !== configurationFingerprint ||
        data.frozen.request.to.length !== 1 ||
        data.frozen.request.to[0] !== destination.email)
    )
      return block('EMAIL_CONFIGURATION_CHANGED', true);
    const frozen = data.frozen ?? {
      firstAttemptAt: now().toISOString(),
      configurationFingerprint,
      request: {
        from: settings.EMAIL_FROM,
        to: [destination.email],
        ...buildOwnerOrderEmail(data.snapshot, settings.EMAIL_ADMIN_ORIGIN),
      },
    };
    const age = now().getTime() - Date.parse(frozen.firstAttemptAt);
    if (!Number.isFinite(age) || age < 0 || age >= SAFE_RETRY_WINDOW_MS)
      return block('EMAIL_IDEMPOTENCY_EXPIRED', true);
    if (event.attempts >= MAX_ATTEMPTS) return block('EMAIL_RETRY_LIMIT', true);
    const attemptToken = randomUUID();
    await transaction
      .update(outboxEvents)
      .set({
        payload: { ...event.payload, ownerEmail: { ...data, frozen } },
        deliveryStatus: 'SENDING',
        attemptToken,
        attempts: event.attempts + 1,
        leaseExpiresAt: new Date(now().getTime() + 60_000),
        updatedAt: now(),
      })
      .where(eq(outboxEvents.id, event.id));
    return {
      blocked: false as const,
      disabled: false as const,
      event,
      frozen,
      attemptToken,
    };
  });
  if (!prepared) return 'IDLE';
  if (prepared.disabled) return 'DISABLED';
  if (prepared.blocked) return 'BLOCKED';
  const result = await sendConfiguredEmail(
    settings,
    prepared.frozen.request,
    prepared.event.payload.ownerEmail?.usingBackup
      ? prepared.event.dedupeKey + ':backup'
      : prepared.event.dedupeKey!,
    fetchImpl,
  );
  const claim = and(
    eq(outboxEvents.id, prepared.event.id),
    eq(outboxEvents.attemptToken, prepared.attemptToken),
  );
  if (result.kind === 'accepted') {
    await database
      .update(outboxEvents)
      .set({
        state: 'SENT',
        deliveryStatus: 'ACCEPTED',
        providerMessageId: `${settings.EMAIL_PROVIDER}:${result.providerMessageId}`,
        lastErrorCode: null,
        leaseExpiresAt: null,
        updatedAt: now(),
      })
      .where(claim);
    return 'ACCEPTED';
  }
  const data = prepared.event.payload.ownerEmail;
  // A timeout can still mean acceptance. Only a definitive rejection switches inboxes.
  if (
    result.kind === 'permanent_failure' &&
    data?.backupRevision &&
    !data.usingBackup
  ) {
    await database
      .update(outboxEvents)
      .set({
        payload: {
          ...prepared.event.payload,
          ownerEmail: { ...data, usingBackup: true, frozen: undefined },
        },
        attempts: 0,
        attemptToken: null,
        leaseExpiresAt: null,
        deliveryStatus: 'QUEUED',
        lastErrorCode: result.code,
        nextAttemptAt: now(),
        updatedAt: now(),
      })
      .where(claim);
    return 'RETRY';
  }
  const retry =
    result.kind === 'retryable' && prepared.event.attempts + 1 < MAX_ATTEMPTS;
  await database
    .update(outboxEvents)
    .set({
      state: retry
        ? 'PENDING'
        : result.kind === 'permanent_failure'
          ? 'FAILED'
          : 'BLOCKED',
      deliveryStatus: retry
        ? 'QUEUED'
        : result.kind === 'permanent_failure'
          ? 'FAILED'
          : 'UNKNOWN',
      lastErrorCode:
        retry || result.kind !== 'retryable'
          ? result.code
          : 'EMAIL_RETRY_LIMIT',
      leaseExpiresAt: null,
      nextAttemptAt: new Date(
        now().getTime() +
          Math.min(3600, 60 * 2 ** prepared.event.attempts) * 1000,
      ),
      updatedAt: now(),
    })
    .where(claim);
  return retry
    ? 'RETRY'
    : result.kind === 'permanent_failure'
      ? 'FAILED'
      : 'BLOCKED';
}
