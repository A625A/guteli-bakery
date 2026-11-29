import { AuthorizationError } from '@/server/auth/authorize';
import {
  adminListOrders,
  parseAdminOrderFilters,
} from '@/server/orders/admin-list-orders';
import { AdminOrderError } from '@/server/orders/update-order';
import { getRequestId } from '@/server/observability/request-id';
import { InvalidMutationOriginError } from '@/server/security/origin';

export const dynamic = 'force-dynamic';
export const revalidate = 0;

export const privateAdminOrderHeaders = (requestId: string) => ({
  'cache-control': 'private, no-store',
  'referrer-policy': 'no-referrer',
  'x-content-type-options': 'nosniff',
  'x-request-id': requestId,
  'x-robots-tag': 'noindex, nofollow',
});

function responseError(
  requestId: string,
  code: string,
  message: string,
  status: number,
) {
  return Response.json(
    { error: { code, message, requestId } },
    { status, headers: privateAdminOrderHeaders(requestId) },
  );
}

export function adminOrderErrorResponse(error: unknown, requestId: string) {
  if (error instanceof AuthorizationError) {
    const status = error.code === 'FORBIDDEN' ? 403 : 401;
    const message =
      error.code === 'REAUTHENTICATION_REQUIRED'
        ? 'Confirma tu código de autenticación en Seguridad para continuar.'
        : error.code === 'FORBIDDEN'
          ? 'Esta cuenta no puede administrar pedidos.'
          : 'Inicia sesión y completa MFA para continuar.';
    return responseError(requestId, error.code, message, status);
  }
  if (error instanceof InvalidMutationOriginError) {
    return responseError(
      requestId,
      error.code,
      'El origen de la solicitud no es válido.',
      403,
    );
  }
  if (error instanceof AdminOrderError) {
    const responses: Record<
      AdminOrderError['code'],
      readonly [number, string]
    > = {
      VALIDATION_ERROR: [400, 'Los datos del pago no son válidos.'],
      PAYMENT_AMOUNT_MISMATCH: [
        409,
        'El importe recibido debe coincidir con el total vigente en GTQ.',
      ],
      PAYMENT_ACCEPTANCE_REQUIRED: [
        409,
        'El cliente debe aceptar el método y el total vigentes antes de verificar el pago.',
      ],
      PAYMENT_ALREADY_RECORDED: [
        409,
        'Este pago ya fue registrado o su estado requiere revisión manual.',
      ],
      PAYMENT_IDEMPOTENCY_CONFLICT: [
        409,
        'Este intento corresponde a otros datos de pago. Actualiza el pedido.',
      ],
      PAYMENT_CONFIRMATION_REQUIRED: [
        409,
        'Confirma el pedido antes de verificar el pago.',
      ],
      CASH_COLLECTION_REQUIRED: [
        409,
        'Registra el efectivo solamente al cobrar durante la recogida o entrega.',
      ],
      REFUND_NOT_ALLOWED: [
        409,
        'Solo se registra una devolución completa ya realizada de un pedido cancelado con cobro verificado.',
      ],
      INVALID_PAYMENT_METHOD: [
        400,
        'El método no corresponde a la modalidad del pedido.',
      ],
      PAYMENT_METHOD_LOCKED: [
        409,
        'No se puede cambiar el método de un pago en proceso, pagado o reembolsado.',
      ],
      ORDER_NOT_FOUND: [404, 'No se encontró el pedido.'],
      PAID_PRICING_IMMUTABLE: [
        409,
        'El precio de un pedido pagado no puede cambiar, incluso después de un reembolso.',
      ],
      STALE_ORDER: [
        409,
        'El pedido cambió. Actualiza la página antes de intentar de nuevo.',
      ],
      INVALID_STATUS_TRANSITION: [
        409,
        'Ese cambio de estado no está permitido.',
      ],
      PICKUP_QUOTE_FORBIDDEN: [
        409,
        'Los pedidos para recoger no admiten cotización de envío.',
      ],
      TERMINAL_ORDER: [409, 'Un pedido finalizado ya no puede cambiar.'],
      DELIVERY_QUOTE_OVERFLOW: [
        400,
        'La cotización excede el monto permitido.',
      ],
    };
    const [status, message] = responses[error.code];
    return responseError(requestId, error.code, message, status);
  }
  return responseError(
    requestId,
    'INTERNAL_ERROR',
    'No se pudo completar la operación del pedido.',
    500,
  );
}

export function adminOrderValidationError(requestId: string) {
  return responseError(
    requestId,
    'VALIDATION_ERROR',
    'Los datos del pedido no son válidos.',
    400,
  );
}

function filtersFrom(request: Request) {
  const parameters = new URL(request.url).searchParams;
  const allowed = new Set([
    'page',
    'pageSize',
    'status',
    'fulfillment',
    'date',
    'reference',
    'from',
    'to',
    'sort',
  ]);
  for (const key of parameters.keys()) {
    if (!allowed.has(key) || parameters.getAll(key).length !== 1) {
      throw new RangeError('Invalid order filters.');
    }
  }
  return parseAdminOrderFilters({
    page: parameters.get('page'),
    pageSize: parameters.get('pageSize'),
    status: parameters.get('status') ?? undefined,
    fulfillment: parameters.get('fulfillment') ?? undefined,
    date: parameters.get('date') ?? undefined,
    reference: parameters.get('reference') ?? undefined,
    from: parameters.get('from') ?? undefined,
    to: parameters.get('to') ?? undefined,
    sort: parameters.get('sort') ?? undefined,
  });
}

export async function GET(request: Request) {
  const requestId = getRequestId(request.headers);
  try {
    const result = await adminListOrders(request.headers, filtersFrom(request));
    return Response.json(result, {
      status: 200,
      headers: privateAdminOrderHeaders(requestId),
    });
  } catch (error) {
    if (error instanceof RangeError)
      return adminOrderValidationError(requestId);
    return adminOrderErrorResponse(error, requestId);
  }
}
