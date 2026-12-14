import 'server-only';

import { asc, desc, eq, sql } from 'drizzle-orm';

import { requireAdmin } from '@/server/auth/authorize';
import { db } from '@/server/db/client';
import {
  auditLogs,
  orderItems,
  orders,
  outboxEvents,
  orderPaymentEvents,
} from '@/server/db/schema';
import type { OrderStatus } from '@/domain/order-state';

import { reviewOrderPricing } from './review-pricing';
import { allowedOrderTransitions } from '@/domain/order-state';

type SafeStatusHistory = Readonly<{
  action: 'ORDER_STATUS_CHANGED';
  from: OrderStatus;
  to: OrderStatus;
  createdAt: string;
}>;

function readStatus(value: unknown): OrderStatus | null {
  if (typeof value !== 'string') return null;
  const statuses: readonly string[] = [
    'RECEIVED',
    'CONFIRMED',
    'PREPARING',
    'READY',
    'OUT_FOR_DELIVERY',
    'COMPLETED',
    'CANCELLED',
  ];
  return statuses.includes(value) ? (value as OrderStatus) : null;
}

function safeHistoryEntry(candidate: {
  action: string;
  metadata: unknown;
  createdAt: Date;
}): SafeStatusHistory | null {
  if (
    candidate.action !== 'ORDER_STATUS_CHANGED' ||
    !candidate.metadata ||
    typeof candidate.metadata !== 'object'
  ) {
    return null;
  }
  const metadata = candidate.metadata as {
    before?: { orderStatus?: unknown };
    after?: { orderStatus?: unknown };
  };
  const from = readStatus(metadata.before?.orderStatus);
  const to = readStatus(metadata.after?.orderStatus);
  if (!from || !to) return null;
  return {
    action: 'ORDER_STATUS_CHANGED',
    from,
    to,
    createdAt: candidate.createdAt.toISOString(),
  };
}

export async function adminGetOrder(publicId: string, requestHeaders: Headers) {
  const actor = await requireAdmin(requestHeaders);
  const [identity] = await db
    .select({ id: orders.id })
    .from(orders)
    .where(eq(orders.publicId, publicId));
  const review = identity ? await reviewOrderPricing(identity.id, db) : null;
  const [order] = await db
    .select({
      id: orders.id,
      publicId: orders.publicId,
      customerName: orders.customerName,
      phone: orders.phone,
      fulfillment: orders.fulfillment,
      requestedDate: orders.requestedDate,
      deliveryLocation: orders.deliveryLocation,
      deliveryLatitude: orders.deliveryLatitude,
      deliveryLongitude: orders.deliveryLongitude,
      deliveryPricingSource: orders.deliveryPricingSource,
      deliveryAreaId: orders.deliveryAreaId,
      deliveryCoverageVersion: orders.deliveryCoverageVersion,
      notes: orders.notes,
      subtotalMinor: orders.subtotalMinor,
      shippingMinor: orders.shippingMinor,
      totalMinor: orders.totalMinor,
      orderStatus: orders.orderStatus,
      paymentStatus: orders.paymentStatus,
      paymentMethod: orders.paymentMethod,
      paymentInstructionsDraft: orders.paymentInstructionsDraft,
      paymentMethodUpdatedAt: orders.paymentMethodUpdatedAt,
      version: orders.version,
      terminalAt: orders.terminalAt,
      createdAt: orders.createdAt,
      updatedAt: orders.updatedAt,
    })
    .from(orders)
    .where(eq(orders.publicId, publicId))
    .limit(1);
  if (!order) return null;

  const [items, historyRows, notifications, paymentHistory] = await Promise.all(
    [
      db
        .select({
          productName: orderItems.productName,
          categoryLabel: orderItems.categoryLabel,
          saleUnit: orderItems.saleUnit,
          unitPriceMinor: orderItems.unitPriceMinor,
          quantity: orderItems.quantity,
          lineTotalMinor: orderItems.lineTotalMinor,
        })
        .from(orderItems)
        .where(eq(orderItems.orderId, order.id))
        .orderBy(asc(orderItems.createdAt), asc(orderItems.id)),
      db
        .select({
          action: auditLogs.action,
          metadata: auditLogs.metadata,
          createdAt: auditLogs.createdAt,
        })
        .from(auditLogs)
        .where(eq(auditLogs.entityId, order.id))
        .orderBy(asc(auditLogs.createdAt), asc(auditLogs.id)),
      db
        .select({
          eventType: outboxEvents.eventType,
          state: outboxEvents.state,
          deliveryStatus: outboxEvents.deliveryStatus,
          attempts: outboxEvents.attempts,
          lastErrorCode: outboxEvents.lastErrorCode,
          createdAt: outboxEvents.createdAt,
          updatedAt: outboxEvents.updatedAt,
          sentAt: outboxEvents.sentAt,
        })
        .from(outboxEvents)
        .where(sql`${outboxEvents.payload}->>'orderId' = ${order.id}`)
        .orderBy(desc(outboxEvents.createdAt), desc(outboxEvents.id)),
      db
        .select({
          kind: orderPaymentEvents.kind,
          amountMinor: orderPaymentEvents.amountMinor,
          currency: orderPaymentEvents.currency,
          paymentMethod: orderPaymentEvents.paymentMethod,
          verifiedAt: orderPaymentEvents.verifiedAt,
          actorId: orderPaymentEvents.actorId,
          note: orderPaymentEvents.note,
          previousStatus: orderPaymentEvents.previousStatus,
          newStatus: orderPaymentEvents.newStatus,
        })
        .from(orderPaymentEvents)
        .where(eq(orderPaymentEvents.orderId, order.id))
        .orderBy(asc(orderPaymentEvents.verifiedAt)),
    ],
  );
  return {
    publicId: order.publicId,
    customerName: order.customerName,
    phone: order.phone,
    fulfillment: order.fulfillment,
    requestedDate: order.requestedDate,
    deliveryLocation: order.deliveryLocation,
    deliveryPoint:
      order.deliveryLatitude !== null && order.deliveryLongitude !== null
        ? { lat: order.deliveryLatitude, lng: order.deliveryLongitude }
        : null,
    deliveryPricingSource: order.deliveryPricingSource,
    deliveryAreaId: order.deliveryAreaId,
    deliveryCoverageVersion: order.deliveryCoverageVersion,
    notes: order.notes,
    subtotalMinor: order.subtotalMinor,
    shippingMinor: order.shippingMinor,
    totalMinor: order.totalMinor,
    orderStatus: order.orderStatus,
    paymentStatus: order.paymentStatus,
    paymentVerified: review?.paymentVerified ?? false,
    refundVerified: review?.refundVerified ?? false,
    pricingRevisionId: review?.revisionId ?? null,
    paymentHistory: paymentHistory.map((event) => ({
      ...event,
      note: actor.role === 'OWNER' ? event.note : null,
      verifiedAt: event.verifiedAt.toISOString(),
    })),
    canVerifyPayment:
      actor.role === 'OWNER' &&
      Boolean(review?.accepted) &&
      Boolean(order.paymentMethod) &&
      ['UNPAID', 'FAILED'].includes(order.paymentStatus) &&
      !['RECEIVED', 'CANCELLED'].includes(order.orderStatus) &&
      (order.paymentMethod === 'BANK_TRANSFER' ||
        (order.paymentMethod === 'CASH_PICKUP'
          ? ['READY', 'COMPLETED']
          : ['OUT_FOR_DELIVERY', 'COMPLETED']
        ).includes(order.orderStatus)),
    refundRequired:
      order.orderStatus === 'CANCELLED' &&
      Boolean(review?.paymentVerified) &&
      order.paymentStatus === 'PAID',
    canRecordRefund:
      actor.role === 'OWNER' &&
      order.orderStatus === 'CANCELLED' &&
      Boolean(review?.paymentVerified) &&
      order.paymentStatus === 'PAID',
    paymentMethod: order.paymentMethod,
    paymentInstructionsDraft:
      actor.role === 'OWNER' ? order.paymentInstructionsDraft : null,
    paymentMethodUpdatedAt: order.paymentMethodUpdatedAt?.toISOString() ?? null,
    canAssignPaymentMethod:
      actor.role === 'OWNER' &&
      !['PAID', 'PENDING', 'REFUNDED'].includes(order.paymentStatus) &&
      !order.terminalAt,
    totalAccepted: review?.accepted ?? false,
    version: order.version,
    terminalAt: order.terminalAt?.toISOString() ?? null,
    createdAt: order.createdAt.toISOString(),
    updatedAt: order.updatedAt.toISOString(),
    allowedTransitions: allowedOrderTransitions(
      order.orderStatus,
      order.fulfillment,
    ),
    items:
      review?.items.map(
        ({
          productName,
          categoryLabel,
          saleUnit,
          unitPriceMinor,
          quantity,
          lineTotalMinor,
        }) => ({
          productName,
          categoryLabel,
          saleUnit,
          unitPriceMinor,
          quantity,
          lineTotalMinor,
        }),
      ) ?? items,
    statusHistory: historyRows
      .map(safeHistoryEntry)
      .filter((entry): entry is SafeStatusHistory => entry !== null),
    notifications: notifications.map((notification) => ({
      ...notification,
      createdAt: notification.createdAt.toISOString(),
      updatedAt: notification.updatedAt.toISOString(),
      sentAt: notification.sentAt?.toISOString() ?? null,
    })),
  } as const;
}
