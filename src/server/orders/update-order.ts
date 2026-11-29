import 'server-only';

import { revalidateActorAfterLock as revalidateAdminActorAfterOrderLock } from '@/server/auth/revalidate-actor';
export { revalidateAdminActorAfterOrderLock };

import { requireAdmin } from '@/server/auth/authorize';
import { assertRecentReauthentication } from '@/server/auth/reauth';
import { db } from '@/server/db/client';
import type { OrderStatus } from '@/domain/order-state';
import { requireTrustedMutationOrigin } from '@/server/security/origin';

import {
  insertAdminOrderAudit,
  lockAdminOrderByPublicId,
  persistAdminOrderStatus,
} from './repository';

export type AdminOrderErrorCode =
  | 'VALIDATION_ERROR'
  | 'PAYMENT_AMOUNT_MISMATCH'
  | 'PAYMENT_ACCEPTANCE_REQUIRED'
  | 'PAYMENT_ALREADY_RECORDED'
  | 'PAYMENT_IDEMPOTENCY_CONFLICT'
  | 'PAYMENT_CONFIRMATION_REQUIRED'
  | 'CASH_COLLECTION_REQUIRED'
  | 'REFUND_NOT_ALLOWED'
  | 'INVALID_PAYMENT_METHOD'
  | 'PAYMENT_METHOD_LOCKED'
  | 'ORDER_NOT_FOUND'
  | 'STALE_ORDER'
  | 'PAID_PRICING_IMMUTABLE'
  | 'INVALID_STATUS_TRANSITION'
  | 'PICKUP_QUOTE_FORBIDDEN'
  | 'TERMINAL_ORDER'
  | 'DELIVERY_QUOTE_OVERFLOW';

export class AdminOrderError extends Error {
  readonly code: AdminOrderErrorCode;

  constructor(code: AdminOrderErrorCode) {
    super(code);
    this.name = 'AdminOrderError';
    this.code = code;
  }
}

export type UpdateOrderStatusInput = Readonly<{
  orderId: string;
  status: OrderStatus;
  expectedVersion: number;
}>;

const terminalStatuses = new Set<OrderStatus>(['COMPLETED', 'CANCELLED']);

export function allowedOrderTransitions(
  status: OrderStatus,
  fulfillment: 'PICKUP' | 'DELIVERY',
): readonly OrderStatus[] {
  if (terminalStatuses.has(status)) return [];
  if (status === 'RECEIVED') return ['CONFIRMED', 'CANCELLED'];
  if (status === 'CONFIRMED') return ['PREPARING', 'CANCELLED'];
  if (status === 'PREPARING') return ['READY', 'CANCELLED'];
  if (status === 'READY') {
    return fulfillment === 'PICKUP'
      ? ['COMPLETED', 'CANCELLED']
      : ['OUT_FOR_DELIVERY', 'CANCELLED'];
  }
  return ['COMPLETED', 'CANCELLED'];
}

export async function updateOrderStatus(
  input: UpdateOrderStatusInput,
  requestHeaders: Headers,
  requestId: string,
) {
  requireTrustedMutationOrigin(requestHeaders);
  const initialActor = await requireAdmin(requestHeaders);
  return db.transaction(async (transaction) => {
    const order = await lockAdminOrderByPublicId(transaction, input.orderId);
    if (!order) throw new AdminOrderError('ORDER_NOT_FOUND');
    const { actor, now } = await revalidateAdminActorAfterOrderLock(
      transaction,
      initialActor,
    );
    if (order.version !== input.expectedVersion) {
      throw new AdminOrderError('STALE_ORDER');
    }
    if (
      !allowedOrderTransitions(order.orderStatus, order.fulfillment).includes(
        input.status,
      )
    ) {
      throw new AdminOrderError('INVALID_STATUS_TRANSITION');
    }
    if (input.status === 'CANCELLED' && order.orderStatus !== 'RECEIVED') {
      assertRecentReauthentication(actor, 600, now);
    }
    const updated = await persistAdminOrderStatus(
      transaction,
      order.id,
      input.status,
      now,
    );
    await insertAdminOrderAudit(transaction, {
      actorId: actor.userId,
      orderId: order.id,
      action: 'ORDER_STATUS_CHANGED',
      requestId,
      before: { orderStatus: order.orderStatus },
      after: { orderStatus: updated.orderStatus },
    });
    return {
      order: {
        ...updated,
        updatedAt: updated.updatedAt.toISOString(),
        terminalAt: updated.terminalAt?.toISOString() ?? null,
        allowedTransitions: allowedOrderTransitions(
          updated.orderStatus,
          updated.fulfillment,
        ),
      },
    } as const;
  });
}
