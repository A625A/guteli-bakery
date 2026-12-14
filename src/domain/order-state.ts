export const orderStatuses = [
  'RECEIVED',
  'CONFIRMED',
  'PREPARING',
  'READY',
  'OUT_FOR_DELIVERY',
  'COMPLETED',
  'CANCELLED',
] as const;

export type OrderStatus = (typeof orderStatuses)[number];

const transitions: Readonly<Record<OrderStatus, readonly OrderStatus[]>> = {
  RECEIVED: ['CONFIRMED', 'CANCELLED'],
  CONFIRMED: ['PREPARING', 'CANCELLED'],
  PREPARING: ['READY', 'CANCELLED'],
  READY: ['OUT_FOR_DELIVERY', 'CANCELLED'],
  OUT_FOR_DELIVERY: ['COMPLETED', 'CANCELLED'],
  COMPLETED: [],
  CANCELLED: [],
};

const readyPickupTransitions: readonly OrderStatus[] = [
  'COMPLETED',
  'CANCELLED',
];

export function allowedOrderTransitions(
  status: OrderStatus,
  fulfillment: 'PICKUP' | 'DELIVERY',
): readonly OrderStatus[] {
  return status === 'READY' && fulfillment === 'PICKUP'
    ? readyPickupTransitions
    : transitions[status];
}
