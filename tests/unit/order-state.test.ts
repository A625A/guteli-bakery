import { describe, expect, it } from 'vitest';

import { allowedOrderTransitions, orderStatuses } from '@/domain/order-state';
import type { OrderStatus } from '@/domain/order-state';

const expectedTransitions: Readonly<
  Record<OrderStatus, readonly OrderStatus[]>
> = {
  RECEIVED: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['READY', 'CANCELLED'],
  READY: ['OUT_FOR_DELIVERY', 'CANCELLED'],
  OUT_FOR_DELIVERY: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

describe('order state policy', () => {
  it.each(orderStatuses)('allows only approved transitions from %s', (from) => {
    expect(allowedOrderTransitions(from, 'DELIVERY')).toEqual(
      expectedTransitions[from],
    );
    expect(allowedOrderTransitions(from, 'PICKUP')).toEqual(
      from === 'READY' ? ['COMPLETED', 'CANCELLED'] : expectedTransitions[from],
    );
  });
});
