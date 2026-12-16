import { eq } from 'drizzle-orm';

import { ownerEmailSettings } from '../db/schema';
import type { OrdersDatabase, OrdersTransaction } from '../orders/types';
import {
  emailProviderFingerprint,
  type EmailProviderSettings,
  type EmailSettings,
} from './email-settings';

export const OWNER_EMAIL_SETTINGS_ID = '00000000-0000-4000-8000-000000000001';
export const BACKUP_EMAIL_SETTINGS_ID = '00000000-0000-4000-8000-000000000002';
export type EmailSlot = 'primary' | 'backup';
export type OwnerEmailDestination = typeof ownerEmailSettings.$inferSelect;

export async function readOwnerEmailDestination(
  database: OrdersDatabase | OrdersTransaction,
  lock?: 'share' | 'update',
  slot: EmailSlot = 'primary',
) {
  const query = database
    .select()
    .from(ownerEmailSettings)
    .where(
      eq(
        ownerEmailSettings.id,
        slot === 'primary' ? OWNER_EMAIL_SETTINGS_ID : BACKUP_EMAIL_SETTINGS_ID,
      ),
    );
  const [destination] = await (lock ? query.for(lock) : query);
  return destination;
}

export function verifiedDestinationEmail(
  destination: OwnerEmailDestination | undefined,
  settings: EmailProviderSettings | null,
) {
  return settings &&
    destination?.verifiedAt &&
    destination.providerFingerprint === emailProviderFingerprint(settings)
    ? destination.email
    : null;
}

export function activeEmailDestination(
  destination: OwnerEmailDestination | undefined,
  settings: EmailSettings | null,
) {
  if (!settings || !destination?.enabled) return null;
  const email = verifiedDestinationEmail(destination, settings);
  return email ? { email, revision: destination.revision } : null;
}
