import { AuthorizationError } from '@/server/auth/authorize';
import { InvalidMutationOriginError } from '@/server/security/origin';

import { AdminCategoryError } from './admin-categories';
import { AdminProductError } from './admin-products';
import { ProductImageError } from './add-product-image';
import { ProductImageValidationError } from '@/server/storage/image-validation';

export const privateAdminCatalogHeaders = (requestId: string) => ({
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
    { status, headers: privateAdminCatalogHeaders(requestId) },
  );
}

export function adminCatalogValidationError(requestId: string) {
  return responseError(
    requestId,
    'VALIDATION_ERROR',
    'Los datos del catálogo no son válidos.',
    400,
  );
}

export function adminCatalogErrorResponse(error: unknown, requestId: string) {
  if (
    error instanceof ProductImageValidationError ||
    error instanceof RangeError
  ) {
    return adminCatalogValidationError(requestId);
  }
  if (error instanceof AuthorizationError) {
    const status = error.code === 'FORBIDDEN' ? 403 : 401;
    const message =
      error.code === 'REAUTHENTICATION_REQUIRED'
        ? 'Confirma tu código de autenticación en Seguridad para continuar.'
        : error.code === 'FORBIDDEN'
          ? 'Esta cuenta no puede administrar el catálogo.'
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
  if (error instanceof AdminProductError) {
    const response: Record<
      AdminProductError['code'],
      readonly [number, string]
    > = {
      PRODUCT_NOT_FOUND: [404, 'No se encontró el producto.'],
      PRODUCT_SLUG_EXISTS: [409, 'Ya existe un producto con ese slug.'],
      STALE_PRODUCT: [
        409,
        'El producto cambió. Actualiza la página antes de continuar.',
      ],
      INACTIVE_CATEGORY: [
        409,
        'Un producto activo requiere una categoría activa.',
      ],
    };
    const [status, message] = response[error.code];
    return responseError(requestId, error.code, message, status);
  }
  if (error instanceof ProductImageError) {
    if (error.code === 'RATE_LIMITED') {
      return Response.json(
        {
          error: {
            code: error.code,
            message: 'Demasiados intentos. Intenta de nuevo más tarde.',
            requestId,
          },
        },
        {
          status: 429,
          headers: {
            ...privateAdminCatalogHeaders(requestId),
            'retry-after': String(error.retryAfterSeconds ?? 1),
          },
        },
      );
    }
    if (error.code === 'PRODUCT_IMAGE_NOT_FOUND') {
      return responseError(
        requestId,
        error.code,
        'No se encontró la imagen del producto.',
        404,
      );
    }
  }
  if (error instanceof AdminCategoryError) {
    const response: Record<
      AdminCategoryError['code'],
      readonly [number, string]
    > = {
      CATEGORY_NOT_FOUND: [404, 'No se encontró la categoría.'],
      CATEGORY_SLUG_EXISTS: [409, 'Ya existe una categoría con ese slug.'],
      STALE_CATEGORY: [
        409,
        'La categoría cambió. Actualiza la página antes de continuar.',
      ],
      CATEGORY_CONFIRMATION_REQUIRED: [
        400,
        'Confirma el impacto antes de desactivar la categoría.',
      ],
    };
    const [status, message] = response[error.code];
    return responseError(requestId, error.code, message, status);
  }
  return responseError(
    requestId,
    'INTERNAL_ERROR',
    'No se pudo completar la operación del catálogo.',
    500,
  );
}

export function hasJsonContentType(request: Request) {
  return (
    request.headers
      .get('content-type')
      ?.split(';', 1)[0]
      ?.trim()
      .toLowerCase() === 'application/json'
  );
}

export function paginationFromRequest(request: Request) {
  const parameters = new URL(request.url).searchParams;
  for (const key of parameters.keys()) {
    if (
      (key !== 'page' && key !== 'pageSize') ||
      parameters.getAll(key).length !== 1
    ) {
      throw new RangeError('Invalid catalog pagination.');
    }
  }
  return {
    page: parameters.get('page'),
    pageSize: parameters.get('pageSize'),
  };
}

export function categoryListFromRequest(request: Request) {
  const parameters = new URL(request.url).searchParams;
  for (const key of parameters.keys()) {
    if (
      (key !== 'page' && key !== 'pageSize' && key !== 'search') ||
      parameters.getAll(key).length !== 1
    ) {
      throw new RangeError('Invalid category list parameters.');
    }
  }
  return {
    page: parameters.get('page'),
    pageSize: parameters.get('pageSize'),
    search: parameters.get('search'),
  };
}
