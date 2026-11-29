import 'server-only';

import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import {
  activeEmailDestination,
  readOwnerEmailDestination,
} from '@/server/notifications/email-destination';
import {
  LEGACY_OWNER_EMAIL_EVENT,
  OWNER_EMAIL_EVENT,
} from '@/server/notifications/email-outbox';
import { readEmailSettings } from '@/server/notifications/email-settings';

import { requireAdmin } from '@/server/auth/authorize';
import { db } from '@/server/db/client';
import {
  categories,
  orders,
  orderStatusEnum,
  outboxEvents,
  products,
} from '@/server/db/schema';

type OrderStatus = (typeof orderStatusEnum.enumValues)[number];

export const LOW_STOCK_THRESHOLD = 5;
const GUATEMALA_TIME_ZONE = 'America/Guatemala';
const ACTIONABLE_STATUSES: readonly OrderStatus[] = [
  'RECEIVED',
  'CONFIRMED',
  'PREPARING',
  'READY',
  'OUT_FOR_DELIVERY',
];

export type AdminDashboardDTO = Readonly<{
  orderCounts: Readonly<Record<OrderStatus, number>>;
  ordersReceivedTodayCount: number;
  completedTodayCount: number;
  actionableOrderCount: number;
  activeProductCount: number;
  unavailableProductCount: number;
  lowStockProductCount: number;
  pendingNotificationCount: number;
  failedNotificationCount: number;
  emailConfigured: boolean;
  failedEmailOrders: readonly {
    publicId: string;
    deliveryStatus: string;
    lastErrorCode: string | null;
  }[];
  recentOrders: readonly Readonly<{
    publicId: string;
    orderStatus: OrderStatus;
    fulfillment: 'PICKUP' | 'DELIVERY';
    requestedDate: string;
    createdAt: Date;
  }>[];
}>;

export async function getAdminDashboard(
  requestHeaders?: Headers,
  now = new Date(),
): Promise<AdminDashboardDTO> {
  await requireAdmin(requestHeaders);

  const emailSettings = readEmailSettings();
  const [
    emailDestination,
    counts,
    todayRows,
    notificationRows,
    productRows,
    recentOrders,
    failedEmailOrders,
  ] = await Promise.all([
    emailSettings ? readOwnerEmailDestination(db) : undefined,
    db
      .select({
        orderStatus: orders.orderStatus,
        count: sql<number>`count(*)::integer`,
      })
      .from(orders)
      .groupBy(orders.orderStatus),
    db
      .select({
        completed: sql<number>`count(*) filter (where ${orders.orderStatus}='COMPLETED' AND (${orders.terminalAt} at time zone ${GUATEMALA_TIME_ZONE})::date = (${now}::timestamptz at time zone ${GUATEMALA_TIME_ZONE})::date)::integer`,
        count: sql<number>`count(*) filter (
          where ${orders.createdAt} >= (
            date_trunc('day', ${now}::timestamptz at time zone ${GUATEMALA_TIME_ZONE})
            at time zone ${GUATEMALA_TIME_ZONE}
          )
          and ${orders.createdAt} < (
            date_trunc('day', ${now}::timestamptz at time zone ${GUATEMALA_TIME_ZONE})
            + interval '1 day'
          ) at time zone ${GUATEMALA_TIME_ZONE}
        )::integer`,
      })
      .from(orders),
    db
      .select({
        pendingCount: sql<number>`count(*) filter (
            where ${outboxEvents.state} = 'PENDING'
          )::integer`,
        failedCount: sql<number>`count(*) filter (
            where ${outboxEvents.state} IN ('FAILED', 'BLOCKED')
          )::integer`,
      })
      .from(outboxEvents)
      .where(
        inArray(outboxEvents.eventType, [
          'OWNER_ORDER_CREATED',
          LEGACY_OWNER_EMAIL_EVENT,
          OWNER_EMAIL_EVENT,
        ]),
      ),
    db
      .select({
        activeCount: sql<number>`count(*)::integer`,
        unavailableCount: sql<number>`count(*) filter (
            where ${products.stockQuantity} = 0
          )::integer`,
        lowStockCount: sql<number>`count(*) filter (
            where ${products.stockQuantity} between 1 and ${LOW_STOCK_THRESHOLD}
          )::integer`,
      })
      .from(products)
      .innerJoin(categories, eq(products.categoryId, categories.id))
      .where(
        and(
          eq(products.active, true),
          isNull(products.deletedAt),
          eq(categories.active, true),
        ),
      ),
    db
      .select({
        publicId: orders.publicId,
        orderStatus: orders.orderStatus,
        fulfillment: orders.fulfillment,
        requestedDate: orders.requestedDate,
        createdAt: orders.createdAt,
      })
      .from(orders)
      .orderBy(desc(orders.createdAt), desc(orders.id))
      .limit(10),
    db
      .select({
        publicId: orders.publicId,
        deliveryStatus: outboxEvents.deliveryStatus,
        lastErrorCode: outboxEvents.lastErrorCode,
      })
      .from(outboxEvents)
      .innerJoin(
        orders,
        sql`${outboxEvents.payload}->>'orderId' = ${orders.id}::text`,
      )
      .where(
        and(
          inArray(outboxEvents.eventType, [
            LEGACY_OWNER_EMAIL_EVENT,
            OWNER_EMAIL_EVENT,
          ]),
          inArray(outboxEvents.state, ['FAILED', 'BLOCKED']),
        ),
      )
      .orderBy(desc(outboxEvents.updatedAt))
      .limit(10),
  ]);

  const orderCounts = Object.fromEntries(
    orderStatusEnum.enumValues.map((status) => [status, 0]),
  ) as Record<OrderStatus, number>;
  for (const row of counts) orderCounts[row.orderStatus] = row.count;

  return {
    emailConfigured: Boolean(
      emailSettings &&
      now >= new Date(emailSettings.EMAIL_SEND_AFTER) &&
      activeEmailDestination(emailDestination, emailSettings),
    ),
    failedEmailOrders,
    orderCounts,
    ordersReceivedTodayCount: todayRows[0]?.count ?? 0,
    completedTodayCount: todayRows[0]?.completed ?? 0,
    actionableOrderCount: ACTIONABLE_STATUSES.reduce(
      (total, status) => total + orderCounts[status],
      0,
    ),
    activeProductCount: productRows[0]?.activeCount ?? 0,
    unavailableProductCount: productRows[0]?.unavailableCount ?? 0,
    lowStockProductCount: productRows[0]?.lowStockCount ?? 0,
    pendingNotificationCount: notificationRows[0]?.pendingCount ?? 0,
    failedNotificationCount: notificationRows[0]?.failedCount ?? 0,
    recentOrders,
  };
}
