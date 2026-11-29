import {
  revokeAccountAccess,
  securityMutationSchema,
} from '@/server/auth/account-security';
import { AuthorizationError } from '@/server/auth/authorize';
import { errorResponse } from '@/server/http/error-response';
import { readBoundedJson } from '@/server/http/read-bounded-json';
import { getRequestId } from '@/server/observability/request-id';
import { privateHeaders } from '@/server/privacy/headers';
import { InvalidMutationOriginError } from '@/server/security/origin';

export async function POST(request: Request) {
  const requestId = getRequestId(request.headers);
  const invalid = () =>
    errorResponse(
      {
        code: 'VALIDATION_ERROR',
        message: 'Elige una acción de seguridad válida.',
        requestId,
      },
      400,
    );
  try {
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
    const change = securityMutationSchema.safeParse(body);
    if (!change.success) return invalid();
    await revokeAccountAccess(request.headers, change.data, requestId);
    return Response.json(
      { ok: true },
      { headers: { ...privateHeaders, 'x-request-id': requestId } },
    );
  } catch (error) {
    if (error instanceof RangeError) return invalid();
    if (error instanceof InvalidMutationOriginError)
      return errorResponse(
        {
          code: error.code,
          message: 'El origen de la solicitud no es válido.',
          requestId,
        },
        403,
      );
    if (error instanceof AuthorizationError)
      return errorResponse(
        {
          code: error.code,
          message:
            error.code === 'REAUTHENTICATION_REQUIRED'
              ? 'Confirma tu identidad con el autenticador antes de cambiar los accesos.'
              : 'Inicia sesión y completa la verificación para continuar.',
          requestId,
        },
        401,
      );
    return errorResponse(
      {
        code: 'INTERNAL_ERROR',
        message: 'No se pudo actualizar el acceso.',
        requestId,
      },
      500,
    );
  }
}
