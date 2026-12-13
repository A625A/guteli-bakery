import { privateHeaders } from '@/server/privacy/headers';
import { logOperationalEvent } from '@/server/observability/safe-log';
import {
  BoundedJsonBodyError,
  readBoundedBytes,
} from '@/server/http/read-bounded-json';
import { splitSetCookieHeader } from 'better-auth/cookies';
import { toNextJsHandler } from 'better-auth/next-js';

import { auth } from '@/server/auth/auth';
import {
  InvalidMutationOriginError,
  requireTrustedMutationOrigin,
} from '@/server/security/origin';

const handlers = toNextJsHandler(auth);

const jsonCredentials = new Set([
  'token',
  'sessionToken',
  'accessToken',
  'refreshToken',
  'idToken',
  'password',
  'currentPassword',
  'newPassword',
]);

async function browserAuthResponse(response: Response) {
  if (!response.headers.get('content-type')?.includes('application/json')) {
    return response;
  }

  const headers = new Headers(response.headers);
  headers.delete('content-length');
  headers.delete('content-encoding');
  headers.set('cache-control', 'private, no-store');
  // Better Auth uses these values internally. Only its HttpOnly cookie carries
  // the session to the browser. Enrollment still needs its one-time artifacts.
  const body = JSON.stringify(await response.json(), (key, value: unknown) =>
    jsonCredentials.has(key) ? undefined : value,
  );
  return new Response(body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

function hasCookie(cookieHeader: string | null, name: string) {
  if (!cookieHeader) return false;

  return cookieHeader.split(';').some((segment) => {
    const separator = segment.indexOf('=');
    return separator > 0 && segment.slice(0, separator).trim() === name;
  });
}

function unavailableAuthResponse() {
  logOperationalEvent('AUTH_FAILURE');
  return Response.json(
    {
      code: 'AUTH_UNAVAILABLE',
      message:
        'No se pudo completar el acceso. Intenta de nuevo en un momento.',
    },
    { status: 503, headers: privateHeaders },
  );
}
export async function GET(request: Request) {
  try {
    return await browserAuthResponse(await handlers.GET(request));
  } catch {
    return unavailableAuthResponse();
  }
}

async function post(request: Request) {
  const sessionCookieName = (await auth.$context).authCookies.sessionToken.name;
  if (hasCookie(request.headers.get('cookie'), sessionCookieName)) {
    try {
      requireTrustedMutationOrigin(request.headers);
    } catch (error) {
      if (!(error instanceof InvalidMutationOriginError)) throw error;
      return Response.json(
        { code: error.code, message: 'Invalid request origin' },
        { status: 403, headers: { 'cache-control': 'private, no-store' } },
      );
    }
  }

  const body = await readBoundedBytes(request, 16 * 1024);
  // Next.js can wrap the incoming Request in a proxy whose internal slots
  // are inaccessible to the native Request constructor.
  const authRequest = new Request(request.url, {
    method: request.method,
    headers: request.headers,
    body,
    signal: request.signal,
  });
  const response = await handlers.POST(authRequest);
  // Native issuance and our finalizer can set the same root-scoped cookie. Emit
  // only its authoritative final value, including deletion, across server adapters.
  const raw = response.headers.get('set-cookie');
  if (!raw) return response;
  const cookies = new Map<string, string>();
  for (const cookie of splitSetCookieHeader(raw)) {
    cookies.set(cookie.slice(0, cookie.indexOf('=')), cookie);
  }
  const headers = new Headers(response.headers);
  headers.delete('set-cookie');
  for (const cookie of cookies.values()) headers.append('set-cookie', cookie);
  return new Response(response.body, {
    status: response.status,
    statusText: response.statusText,
    headers,
  });
}

export async function POST(request: Request) {
  try {
    return await browserAuthResponse(await post(request));
  } catch (error) {
    if (error instanceof BoundedJsonBodyError && error.kind === 'too_large') {
      return Response.json(
        {
          code: 'AUTH_REQUEST_TOO_LARGE',
          message: 'La solicitud de acceso excede el tamaño permitido.',
        },
        { status: 413, headers: privateHeaders },
      );
    }
    return unavailableAuthResponse();
  }
}
