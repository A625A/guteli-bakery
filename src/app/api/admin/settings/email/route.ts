import { AuthorizationError } from '@/server/auth/authorize';
import { readBoundedJson } from '@/server/http/read-bounded-json';
import { errorResponse } from '@/server/http/error-response';
import {
  ownerEmailMutation,
  updateOwnerEmail,
} from '@/server/notifications/manage-owner-email';
import { getRequestId } from '@/server/observability/request-id';
import { privateHeaders } from '@/server/privacy/headers';
import { InvalidMutationOriginError } from '@/server/security/origin';

const responseMessages = {
  SAVED: [200, 'Dirección guardada.'],
  DUPLICATE_EMAIL: [409, 'Elige una dirección distinta para cada correo.'],
  VERIFICATION_REQUESTED: [
    200,
    'Solicitamos el envío del código. Revisa tu bandeja y el correo no deseado.',
  ],
  VERIFIED: [
    200,
    'Correo verificado. Ya puedes activar los avisos de pedidos.',
  ],
  ENABLED: [
    200,
    'Los avisos de pedidos quedaron activados en tu configuración.',
  ],
  DISABLED: [200, 'Desactivaste los avisos de pedidos.'],
  TEST_ACCEPTED: [
    200,
    'El servicio aceptó el correo de prueba. Confirma que llegó a tu bandeja.',
  ],
  PROVIDER_ERROR: [
    502,
    'El servicio no confirmó el envío. Revisa tu bandeja antes de solicitar otro correo.',
  ],
  STALE_SETTINGS: [
    409,
    'La configuración cambió. Revisa el estado actualizado e intenta de nuevo.',
  ],
  VERIFICATION_INVALID: [
    400,
    'El código es incorrecto o venció. Verifica lo que copiaste o solicita otro código.',
  ],
  VERIFICATION_REQUIRED: [409, 'Verifica tu correo para continuar.'],
  SERVICE_UNAVAILABLE: [
    503,
    'El servicio de correo no está disponible en este entorno.',
  ],
} as const;

export async function POST(request: Request) {
  const requestId = getRequestId(request.headers);
  const invalid = () =>
    errorResponse(
      {
        code: 'VALIDATION_ERROR',
        message: 'Revisa el correo, el código o la acción que ingresaste.',
        requestId,
      },
      400,
    );

  if (
    request.headers
      .get('content-type')
      ?.split(';', 1)[0]
      ?.trim()
      .toLowerCase() !== 'application/json'
  )
    return invalid();
  let body: unknown;
  try {
    body = await readBoundedJson(request, 1024);
  } catch {
    return invalid();
  }
  const mutation = ownerEmailMutation.safeParse(body);
  if (!mutation.success) return invalid();

  try {
    const result = await updateOwnerEmail(
      request.headers,
      mutation.data,
      requestId,
    );
    if (result.code === 'RATE_LIMITED')
      return errorResponse(
        {
          code: result.code,
          message:
            'Alcanzaste el límite de intentos. Espera antes de intentarlo de nuevo.',
          requestId,
        },
        429,
        result.retryAfterSeconds,
      );
    const [status, message] = responseMessages[result.code];
    return Response.json(
      { code: result.code, message, settings: result.settings },
      {
        status,
        headers: { ...privateHeaders, 'x-request-id': requestId },
      },
    );
  } catch (error) {
    if (error instanceof InvalidMutationOriginError)
      return errorResponse(
        {
          code: error.code,
          message: 'El origen de la solicitud no es válido.',
          requestId,
        },
        403,
      );
    if (error instanceof AuthorizationError) {
      const message =
        error.code === 'REAUTHENTICATION_REQUIRED'
          ? 'Confirma tu identidad con tu autenticador antes de continuar.'
          : 'Necesitas acceso de propietario y una sesión verificada.';
      return errorResponse(
        { code: error.code, message, requestId },
        error.code === 'UNAUTHENTICATED' || error.code === 'MFA_REQUIRED'
          ? 401
          : 403,
      );
    }
    return errorResponse(
      {
        code: 'INTERNAL_ERROR',
        message:
          'No se pudo actualizar la configuración. Vuelve a cargar la página e intenta de nuevo.',
        requestId,
      },
      500,
    );
  }
}
