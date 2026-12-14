import { enqueueOwnerOrderEmail } from '@/server/notifications/email-outbox';
import {
  getDeliveryService,
  type DeliveryQuote,
} from '@/server/delivery/service';
import { orderWhatsAppConsents, outboxEvents } from '@/server/db/schema';
import {
  whatsappDestination,
  WHATSAPP_CONSENT_TEXT,
  WHATSAPP_CONSENT_VERSION,
} from '@/domain/whatsapp-consent';
import { createHmac, randomUUID, timingSafeEqual } from 'node:crypto';

import { priceProduct } from '@/domain/pricing';
import {
  paymentMethods,
  methodMatchesFulfillment,
} from '@/domain/payment-method';
import { acquireCatalogMutationLock } from '@/server/products/catalog-mutation-lock';
import { readPromotions } from '@/server/products/promotions';
import { reviewPricingInTransaction } from './review-pricing';
import { lockPublicOrderById } from './private-order-access';
import type { CreateOrderRequest } from '@/domain/order-contract';
import { createPublicOrderId, hashReceiptToken } from './identifiers';
import {
  acquireIdempotencyLock,
  CREATE_ORDER_OPERATION,
  decrementTrackedStock,
  findIdempotentOrder,
  insertIdempotencyRecord,
  insertOrder,
  insertOrderCreatedAuditLog,
  insertOrderCreatedOutboxEvent,
  insertOrderItems,
  lockRequestedProducts,
} from './repository';
import type { LockedProduct, PersistedOrder } from './repository';
import { hashCreateOrderRequest } from './request-hash';
import { consumeFixedWindowRateLimit } from '@/server/security/rate-limit';
import { createHmacSubject } from '@/server/security/client-subject';
import { getMinimumOrderDate } from '@/lib/date';
import type {
  CreateOrderInput,
  CreateOrderResult,
  OrdersDatabase,
} from './types';

const MAX_MINOR_UNITS = 2_147_483_647;
const IDEMPOTENCY_TTL_MS = 24 * 60 * 60 * 1000;
const MAX_IDENTIFIER_ATTEMPTS = 5;

type OrderErrorCode =
  | 'VALIDATION_ERROR'
  | 'PICKUP_UNAVAILABLE'
  | 'ORDER_DATE_TOO_SOON'
  | 'DELIVERY_QUOTE_STALE'
  | 'IDEMPOTENCY_CONFLICT'
  | 'INTERNAL_ERROR'
  | 'PRODUCT_OUT_OF_STOCK'
  | 'PRODUCT_UNAVAILABLE'
  | 'RATE_LIMITED';

type PricedItem = Readonly<{
  product: LockedProduct;
  quantity: number;
  lineTotalMinor: number;
}>;

type PricedOrder = Readonly<{
  items: readonly PricedItem[];
  subtotalMinor: number;
  shippingMinor: number | null;
  totalMinor: number | null;
  delivery?: DeliveryQuote;
}>;

type ResolvedDependencies = Readonly<{
  database: OrdersDatabase;
  now: Date;
  createOrderId: () => string;
  createPublicId: (now: Date) => string;
}>;

export class CreateOrderError extends Error {
  readonly code: OrderErrorCode;
  readonly retryAfterSeconds: number | undefined;

  constructor(code: OrderErrorCode, retryAfterSeconds?: number) {
    super(code);
    this.name = 'CreateOrderError';
    this.code = code;
    this.retryAfterSeconds = retryAfterSeconds;
  }
}

async function getDatabase(database?: OrdersDatabase) {
  return database ?? (await import('@/server/db/client')).db;
}

async function resolveDependencies(
  input: CreateOrderInput,
): Promise<ResolvedDependencies> {
  const now = input.now;
  if (Number.isNaN(now.getTime())) {
    throw new CreateOrderError('INTERNAL_ERROR');
  }

  return {
    database: await getDatabase(input.database),
    now,
    createOrderId: input.createOrderId ?? randomUUID,
    createPublicId: input.createPublicId ?? createPublicOrderId,
  };
}

function assertReceiptTokenSecret(secret: string) {
  if (Buffer.byteLength(secret, 'utf8') < 32) {
    throw new CreateOrderError('INTERNAL_ERROR');
  }
}

function deriveReceiptToken(
  orderId: string,
  input: Pick<
    CreateOrderInput,
    'idempotencyKey' | 'idempotencySubject' | 'receiptTokenSecret'
  >,
) {
  assertReceiptTokenSecret(input.receiptTokenSecret);

  return createHmac('sha256', input.receiptTokenSecret)
    .update('guteli:receipt-token:v1\u0000')
    .update(orderId)
    .update('\u0000')
    .update(CREATE_ORDER_OPERATION)
    .update('\u0000')
    .update(input.idempotencySubject)
    .update('\u0000')
    .update(input.idempotencyKey)
    .digest('base64url');
}

function safeEquals(left: string, right: string) {
  const leftValue = Buffer.from(left);
  const rightValue = Buffer.from(right);

  return (
    leftValue.length === rightValue.length &&
    timingSafeEqual(leftValue, rightValue)
  );
}

function toFulfillment(value: CreateOrderRequest['fulfillment']) {
  return value === 'pickup' ? 'PICKUP' : 'DELIVERY';
}

function orderProductIds(request: CreateOrderRequest) {
  return [...request.items].map(({ productId }) => productId).sort();
}

function priceOrder(
  request: CreateOrderRequest,
  lockedProducts: readonly LockedProduct[],
): PricedOrder {
  const requestedProductIds = orderProductIds(request);
  if (lockedProducts.length !== requestedProductIds.length) {
    throw new CreateOrderError('PRODUCT_UNAVAILABLE');
  }

  const productsById = new Map(
    lockedProducts.map((product) => [product.id, product]),
  );
  let subtotalMinor = 0;
  const items = request.items.map((item) => {
    const product = productsById.get(item.productId);
    if (!product) {
      throw new CreateOrderError('PRODUCT_UNAVAILABLE');
    }
    if (
      product.stockQuantity !== null &&
      product.stockQuantity < item.quantity
    ) {
      throw new CreateOrderError('PRODUCT_OUT_OF_STOCK');
    }

    const lineTotalMinor = checkedMinorProduct(
      product.priceMinor,
      item.quantity,
    );
    subtotalMinor = checkedMinorSum(subtotalMinor, lineTotalMinor);
    return { product, quantity: item.quantity, lineTotalMinor };
  });

  if (request.fulfillment === 'pickup') {
    return {
      items,
      subtotalMinor,
      shippingMinor: 0,
      totalMinor: subtotalMinor,
    };
  }

  return {
    items,
    subtotalMinor,
    shippingMinor: null,
    totalMinor: null,
  };
}

function checkedMinorProduct(unitPriceMinor: number, quantity: number) {
  if (
    !Number.isSafeInteger(unitPriceMinor) ||
    !Number.isSafeInteger(quantity) ||
    unitPriceMinor < 0 ||
    quantity < 0
  ) {
    throw new CreateOrderError('INTERNAL_ERROR');
  }

  const result = unitPriceMinor * quantity;
  if (!Number.isSafeInteger(result) || result > MAX_MINOR_UNITS) {
    throw new CreateOrderError('INTERNAL_ERROR');
  }
  return result;
}

function checkedMinorSum(left: number, right: number) {
  const result = left + right;
  if (!Number.isSafeInteger(result) || result > MAX_MINOR_UNITS) {
    throw new CreateOrderError('INTERNAL_ERROR');
  }
  return result;
}

function postgresErrorDetails(error: unknown) {
  if (!error || typeof error !== 'object') return null;
  const cause = 'cause' in error ? error.cause : error;
  if (!cause || typeof cause !== 'object') return null;

  return {
    code: 'code' in cause ? cause.code : undefined,
    constraint: 'constraint' in cause ? cause.constraint : undefined,
  };
}

function isOrderIdentifierCollision(error: unknown) {
  const details = postgresErrorDetails(error);
  return (
    details?.code === '23505' &&
    (details.constraint === 'orders_public_id_idx' ||
      details.constraint === 'orders_receipt_token_hash_idx' ||
      details.constraint === 'orders_pkey')
  );
}

function isIdempotencyRace(error: unknown) {
  const details = postgresErrorDetails(error);
  return (
    details?.code === '23505' &&
    details.constraint === 'idempotency_records_operation_subject_key_idx'
  );
}

function createResult(
  kind: CreateOrderResult['kind'],
  order: PersistedOrder,
  input: Pick<
    CreateOrderInput,
    'idempotencyKey' | 'idempotencySubject' | 'receiptTokenSecret'
  >,
): CreateOrderResult {
  const receiptToken = deriveReceiptToken(order.id, input);
  if (!safeEquals(hashReceiptToken(receiptToken), order.receiptTokenHash)) {
    throw new CreateOrderError('INTERNAL_ERROR');
  }

  return {
    kind,
    order: {
      publicId: order.publicId,
      receiptToken,
      orderStatus: order.orderStatus,
      paymentStatus: order.paymentStatus,
      paymentMethod: order.paymentMethod,
      subtotalMinor: order.subtotalMinor,
      shippingMinor: order.shippingMinor,
      totalMinor: order.totalMinor,
    },
  };
}

/** Recovery requires a verified checkout cookie; never expose this by a public ID. */
export async function recoverCreatedOrder(
  idempotencyKey: string,
  receiptTokenSecret: string,
  database?: OrdersDatabase,
): Promise<CreateOrderResult['order'] | null> {
  const idempotencySubject = createHmacSubject(
    receiptTokenSecret,
    'public-order-idempotency',
    'public-storefront',
  );
  const connection = await getDatabase(database);
  const candidate = await findIdempotentOrder(
    connection,
    CREATE_ORDER_OPERATION,
    idempotencySubject,
    idempotencyKey,
  );
  if (!candidate || candidate.anonymizedAt) return null;
  return connection.transaction(async (transaction) => {
    await acquireCatalogMutationLock(transaction);
    const existing = await findIdempotentOrder(
      transaction,
      CREATE_ORDER_OPERATION,
      idempotencySubject,
      idempotencyKey,
    );
    if (!existing || !(await lockPublicOrderById(transaction, existing.id)))
      return null;
    const review = await reviewPricingInTransaction(transaction, existing.id);
    return createResult(
      'replayed',
      {
        ...existing,
        subtotalMinor: review!.subtotalMinor,
        totalMinor: review!.totalMinor,
        shippingMinor: review!.shippingMinor,
      },
      { idempotencyKey, idempotencySubject, receiptTokenSecret },
    ).order;
  });
}

async function persistOrder(
  transaction: Parameters<OrdersDatabase['transaction']>[0] extends (
    transaction: infer Transaction,
  ) => unknown
    ? Transaction
    : never,
  input: CreateOrderInput,
  dependencies: ResolvedDependencies,
  pricedOrder: PricedOrder,
) {
  const fulfillment = toFulfillment(input.request.fulfillment);
  let order: PersistedOrder | null = null;
  let receiptToken: string | null = null;

  for (let attempt = 0; attempt < MAX_IDENTIFIER_ATTEMPTS; attempt += 1) {
    const id = dependencies.createOrderId();
    const candidateReceiptToken = deriveReceiptToken(id, input);
    try {
      order = await transaction.transaction((savepoint) =>
        insertOrder(savepoint, {
          id,
          publicId: dependencies.createPublicId(dependencies.now),
          customerName: input.request.customerName,
          phone: input.request.phone,
          fulfillment,
          paymentMethod: input.request.paymentMethod,
          requestedDate: input.request.requestedDate,
          deliveryLocation:
            input.request.fulfillment === 'delivery'
              ? (input.request.deliveryLocation ?? null)
              : null,
          deliveryLatitude: input.request.deliveryPoint?.lat ?? null,
          deliveryLongitude: input.request.deliveryPoint?.lng ?? null,
          deliveryAreaId: pricedOrder.delivery?.areaId ?? null,
          deliveryCoverageVersion: pricedOrder.delivery?.version ?? null,
          deliveryPricingSource:
            fulfillment === 'DELIVERY'
              ? pricedOrder.delivery?.kind === 'automatic'
                ? 'AUTOMATIC'
                : 'MANUAL_PENDING'
              : null,
          notes: input.request.notes ?? null,
          subtotalMinor: pricedOrder.subtotalMinor,
          shippingMinor: pricedOrder.shippingMinor,
          totalMinor: pricedOrder.totalMinor,
          receiptTokenHash: hashReceiptToken(candidateReceiptToken),
        }),
      );
      receiptToken = candidateReceiptToken;
      break;
    } catch (error) {
      if (isOrderIdentifierCollision(error)) continue;
      throw error;
    }
  }

  if (!order || !receiptToken) {
    throw new CreateOrderError('INTERNAL_ERROR');
  }

  await insertOrderItems(
    transaction,
    pricedOrder.items.map(({ product, quantity, lineTotalMinor }) => ({
      orderId: order.id,
      sourceProductId: product.id,
      productName: product.name,
      categoryLabel: product.categoryLabel,
      saleUnit: product.saleUnit,
      unitPriceMinor: product.priceMinor,
      quantity,
      lineTotalMinor,
    })),
  );

  for (const { product, quantity } of pricedOrder.items) {
    if (product.stockQuantity === null) continue;
    const decremented = await decrementTrackedStock(
      transaction,
      product.id,
      quantity,
      dependencies.now,
    );
    if (decremented.length !== 1) {
      throw new CreateOrderError('PRODUCT_OUT_OF_STOCK');
    }
  }

  await insertIdempotencyRecord(transaction, {
    subject: input.idempotencySubject,
    key: input.idempotencyKey,
    requestHash: hashCreateOrderRequest(input.request),
    orderId: order.id,
    expiresAt: new Date(dependencies.now.getTime() + IDEMPOTENCY_TTL_MS),
  });
  await insertOrderCreatedOutboxEvent(
    transaction,
    { orderId: order.id, requestId: input.requestId },
    dependencies.now,
  );
  if (input.request.whatsappOptIn) {
    const destination = whatsappDestination(input.request.phone);
    if (!destination) throw new CreateOrderError('INTERNAL_ERROR');
    await transaction.insert(orderWhatsAppConsents).values({
      orderId: order.id,
      destination,
      consentVersion: WHATSAPP_CONSENT_VERSION,
      consentText: WHATSAPP_CONSENT_TEXT,
      optedInAt: dependencies.now,
    });
    await transaction.insert(outboxEvents).values({
      eventType: 'CUSTOMER_ORDER_CREATED',
      dedupeKey: `customer-order:${order.id}`,
      payload: { orderId: order.id, requestId: input.requestId },
      nextAttemptAt: dependencies.now,
      createdAt: dependencies.now,
      updatedAt: dependencies.now,
    });
  }
  await insertOrderCreatedAuditLog(transaction, {
    orderId: order.id,
    requestId: input.requestId,
    fulfillment,
    itemCount: pricedOrder.items.length,
  });

  const review = await reviewPricingInTransaction(
    transaction,
    order.id,
    input.clock,
  );
  await enqueueOwnerOrderEmail(
    transaction,
    { orderId: order.id, requestId: input.requestId },
    dependencies.now,
  );
  return createResult(
    'created',
    {
      ...order,
      subtotalMinor: review!.subtotalMinor,
      totalMinor: review!.totalMinor,
    },
    input,
  );
}

async function createOrderInTransaction(
  input: CreateOrderInput,
  dependencies: ResolvedDependencies,
  validateNewOrder?: () => void,
) {
  const requestHash = hashCreateOrderRequest(input.request);
  const deliveryService = input.deliveryService ?? getDeliveryService();
  const deliveryInput = {
    fulfillment: input.request.fulfillment,
    address: input.request.deliveryLocation,
    point: input.request.deliveryPoint,
    confirmed: input.request.deliveryConfirmed,
  };
  // Pure verification: no provider I/O, before inventory locks. Replay is resolved first.
  let delivery: DeliveryQuote | undefined;
  let invalidQuote = false;
  if (input.request.deliveryQuote) {
    try {
      delivery = deliveryService.verify(
        deliveryInput,
        input.request.deliveryQuote,
        input.clock?.() ?? new Date(),
      );
    } catch {
      invalidQuote = true;
    }
  }
  return dependencies.database.transaction(async (transaction) => {
    await acquireIdempotencyLock(
      transaction,
      CREATE_ORDER_OPERATION,
      input.idempotencySubject,
      input.idempotencyKey,
    );
    await acquireCatalogMutationLock(transaction);
    const existing = await findIdempotentOrder(
      transaction,
      CREATE_ORDER_OPERATION,
      input.idempotencySubject,
      input.idempotencyKey,
    );
    if (existing) {
      // Keep the original idempotency binding, but never restore revoked access
      // or create a replacement order with this key.
      if (!(await lockPublicOrderById(transaction, existing.id))) {
        throw new CreateOrderError('IDEMPOTENCY_CONFLICT');
      }
      if (!safeEquals(existing.requestHash, requestHash)) {
        throw new CreateOrderError('IDEMPOTENCY_CONFLICT');
      }
      const review = await reviewPricingInTransaction(
        transaction,
        existing.id,
        input.clock,
      );
      return createResult(
        'replayed',
        {
          ...existing,
          subtotalMinor: review!.subtotalMinor,
          shippingMinor: review!.shippingMinor,
          totalMinor: review!.totalMinor,
        },
        input,
      );
    }

    validateNewOrder?.();
    if (invalidQuote) throw new CreateOrderError('DELIVERY_QUOTE_STALE');
    if (input.request.deliveryQuote) {
      // A quote can expire while waiting for idempotency/catalog locks.
      try {
        delivery = deliveryService.verify(
          deliveryInput,
          input.request.deliveryQuote,
          input.clock?.() ?? new Date(),
        );
      } catch {
        throw new CreateOrderError('DELIVERY_QUOTE_STALE');
      }
    }
    const lockedProducts = await lockRequestedProducts(
      transaction,
      orderProductIds(input.request),
    );
    const promotions = await readPromotions(transaction);
    const pricingTime = input.clock?.() ?? new Date();
    const pricedOrder = priceOrder(
      input.request,
      lockedProducts.map((product) => ({
        ...product,
        priceMinor: priceProduct(
          product.id,
          product.priceMinor,
          promotions,
          pricingTime,
        ).unitPriceMinor,
      })),
    );

    const pricedWithDelivery: PricedOrder =
      delivery?.kind === 'automatic'
        ? {
            ...pricedOrder,
            delivery,
            shippingMinor: delivery.shippingMinor,
            totalMinor: checkedMinorSum(
              pricedOrder.subtotalMinor,
              delivery.shippingMinor!,
            ),
          }
        : pricedOrder;

    if (input.successfulOrderRateLimitSubject) {
      const rateLimit = await consumeFixedWindowRateLimit(transaction, {
        policy: 'ORDER_SUCCESS_PHONE',
        subject: input.successfulOrderRateLimitSubject,
        limit: 5,
        windowMs: 30 * 60 * 1000,
        now: dependencies.now,
      });
      if (!rateLimit.allowed) {
        throw new CreateOrderError('RATE_LIMITED', rateLimit.retryAfterSeconds);
      }
    }

    return persistOrder(transaction, input, dependencies, pricedWithDelivery);
  });
}

export async function createOrder(
  input: CreateOrderInput,
  validateNewOrder?: () => void,
): Promise<CreateOrderResult> {
  if (
    !paymentMethods.includes(input.request.paymentMethod) ||
    !methodMatchesFulfillment(
      input.request.paymentMethod,
      toFulfillment(input.request.fulfillment),
    )
  ) {
    throw new CreateOrderError('VALIDATION_ERROR');
  }
  const dependencies = await resolveDependencies(input);

  for (let attempt = 0; attempt < 2; attempt += 1) {
    try {
      return await createOrderInTransaction(
        input,
        dependencies,
        validateNewOrder,
      );
    } catch (error) {
      if (isIdempotencyRace(error) && attempt === 0) continue;
      throw error;
    }
  }

  throw new CreateOrderError('INTERNAL_ERROR');
}

export function createCustomerOrder(input: CreateOrderInput) {
  return createOrder(input, () => {
    if (input.request.fulfillment !== 'delivery') {
      throw new CreateOrderError('PICKUP_UNAVAILABLE');
    }
    if (
      input.request.requestedDate <
      getMinimumOrderDate(input.clock?.() ?? new Date())
    ) {
      throw new CreateOrderError('ORDER_DATE_TOO_SOON');
    }
  });
}
