import { createHash, createHmac, randomBytes, randomUUID } from 'node:crypto';
import { NextRequest, NextResponse } from 'next/server';
import { eq } from 'drizzle-orm';
import { requireOwner, authorizeOwnerAccess } from '@/server/auth/authorize';
import {
  assertRecentReauthentication,
  MAX_REAUTHENTICATION_AGE_SECONDS,
} from '@/server/auth/reauth';
import { revalidateActorAfterLock } from '@/server/auth/revalidate-actor';
import { db } from '@/server/db/client';
import { auditLogs, ownerEmailSettings } from '@/server/db/schema';
import { getRequestId } from '@/server/observability/request-id';
import { readOwnerEmailDestination } from '@/server/notifications/email-destination';
import {
  emailProviderFingerprint,
  readEmailProviderSettings,
} from '@/server/notifications/email-settings';
import {
  authorizeGmail,
  gmailScope,
  saveGmailGrant,
  transmitGmail,
} from '@/server/notifications/gmail';
import { privateHeaders } from '@/server/privacy/headers';
import { requireTrustedMutationOrigin } from '@/server/security/origin';

const cookie = '__Host-guteli-gmail';
const cookieOptions = {
  httpOnly: true,
  secure: true,
  sameSite: 'lax' as const,
  path: '/',
};
const path = '/api/admin/settings/gmail';
function config() {
  const provider = readEmailProviderSettings();
  const origin = process.env.BETTER_AUTH_URL;
  if (
    provider?.EMAIL_PROVIDER !== 'gmail' ||
    !origin?.startsWith('https://') ||
    new URL(origin).origin !== origin
  )
    throw new Error('Unavailable');
  return { provider, origin, redirectUri: origin + path };
}
async function owner(request: NextRequest) {
  const actor = await requireOwner(request.headers);
  return assertRecentReauthentication(actor, MAX_REAUTHENTICATION_AGE_SECONDS);
}
function state(
  secret: string,
  sessionId: string,
  revision: string,
  nonce: string,
) {
  return createHmac('sha256', secret)
    .update(JSON.stringify([sessionId, revision, nonce]))
    .digest('base64url');
}

export async function POST(request: NextRequest) {
  try {
    requireTrustedMutationOrigin(request.headers);
    const actor = await owner(request);
    const { provider, redirectUri } = config();
    const primary = await readOwnerEmailDestination(db);
    if (!primary) throw new Error('Missing settings');
    const verifier = randomBytes(32).toString('base64url');
    const nonce = Date.now() + '.' + verifier;
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.search = new URLSearchParams({
      client_id: provider.GMAIL_CLIENT_ID,
      redirect_uri: redirectUri,
      response_type: 'code',
      scope: 'openid email ' + gmailScope,
      access_type: 'offline',
      prompt: 'consent',
      login_hint: provider.EMAIL_FROM,
      state: state(
        provider.GMAIL_CLIENT_SECRET,
        actor.sessionId,
        primary.revision,
        nonce,
      ),
      code_challenge: createHash('sha256').update(verifier).digest('base64url'),
      code_challenge_method: 'S256',
    }).toString();
    const response = NextResponse.json(
      { url: url.href },
      { headers: privateHeaders },
    );
    response.cookies.set(cookie, nonce, { ...cookieOptions, maxAge: 600 });
    return response;
  } catch {
    return NextResponse.json(
      { error: 'GMAIL_UNAVAILABLE' },
      { status: 403, headers: privateHeaders },
    );
  }
}

export async function GET(request: NextRequest) {
  const settings = readEmailProviderSettings();
  if (settings?.EMAIL_PROVIDER !== 'gmail')
    return new Response(null, { status: 404, headers: privateHeaders });
  const { provider, origin, redirectUri } = config();
  function finish(status: string) {
    const response = NextResponse.redirect(
      new URL('/admin/settings?gmail=' + status, origin),
      { status: 303, headers: privateHeaders },
    );
    response.cookies.set(cookie, '', { ...cookieOptions, maxAge: 0 });
    return response;
  }
  try {
    const actor = await owner(request);
    const nonce = request.cookies.get(cookie)?.value ?? '';
    const [issued, verifier] = nonce.split('.');
    const age = Date.now() - Number(issued);
    const params = request.nextUrl.searchParams;
    const code = params.get('code');
    if (
      !/^\d{13}\.[\w-]{43}$/.test(nonce) ||
      age < 0 ||
      age > 600000 ||
      !code ||
      code.length > 4096
    )
      return finish('invalid');
    const initial = await readOwnerEmailDestination(db);
    if (
      !initial ||
      params.get('state') !==
        state(
          provider.GMAIL_CLIENT_SECRET,
          actor.sessionId,
          initial.revision,
          nonce,
        )
    )
      return finish('invalid');
    const tokens = await authorizeGmail(provider, code, verifier, redirectUri);
    const test = await transmitGmail(
      {
        from: provider.EMAIL_FROM,
        to: [provider.EMAIL_FROM],
        subject: 'Güteli · Gmail conectado',
        text: 'Tu cuenta autorizó el envío de avisos de pedidos de Güteli. Revisa el estado en Configuración.',
      },
      tokens.accessToken,
    );
    if (test.kind !== 'accepted') return finish('failed');
    await db.transaction(async (tx) => {
      const primary = await readOwnerEmailDestination(tx, 'update');
      const { actor: current, now } = await revalidateActorAfterLock(tx, actor);
      assertRecentReauthentication(
        authorizeOwnerAccess(current),
        MAX_REAUTHENTICATION_AGE_SECONDS,
        now,
      );
      if (!primary || primary.revision !== initial.revision)
        throw new Error('Stale authorization');
      await saveGmailGrant(provider, tokens.refreshToken);
      // Google has proved ownership only of the exact Gmail address that consented.
      if (primary.email?.toLowerCase() === provider.EMAIL_FROM.toLowerCase()) {
        await tx
          .update(ownerEmailSettings)
          .set({
            verifiedAt: now,
            enabled: true,
            providerFingerprint: emailProviderFingerprint(provider),
            challengeDigest: null,
            challengeExpiresAt: null,
            revision: randomUUID(),
          })
          .where(eq(ownerEmailSettings.id, primary.id));
      }
      await tx
        .insert(auditLogs)
        .values({
          actorId: current.userId,
          entityType: 'OWNER_EMAIL_SETTINGS',
          entityId: primary.id,
          action: 'GMAIL_CONNECTED',
          requestId: getRequestId(request.headers),
        });
    });
    return finish('connected');
  } catch {
    return finish('failed');
  }
}
