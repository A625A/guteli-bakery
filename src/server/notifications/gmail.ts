import { createCipheriv, createDecipheriv, randomBytes } from 'node:crypto';
import { getStore } from '@netlify/blobs';
import { z } from 'zod';
import type { OwnerEmailRequest } from './email-message';
import type { Result } from './email-provider';
import {
  emailAddress,
  emailProviderFingerprint,
  type GmailSettings,
} from './email-settings';

export const gmailScope = 'https://www.googleapis.com/auth/gmail.send';
const tokenPath = 'owner/gmail-v1';
const store = () =>
  getStore({
    name: 'guteli-private-mail',
    consistency: 'strong',
    region: 'us-east-2',
    fetch: (input, init) =>
      fetch(input, {
        ...init,
        signal: AbortSignal.any([
          ...(init?.signal ? [init.signal] : []),
          AbortSignal.timeout(4000),
        ]),
      }),
  });
const binding = (settings: GmailSettings) =>
  Buffer.from(emailProviderFingerprint(settings));

export async function saveGmailGrant(
  settings: GmailSettings,
  refreshToken: string,
) {
  const iv = randomBytes(12);
  const cipher = createCipheriv(
    'aes-256-gcm',
    Buffer.from(settings.GMAIL_TOKEN_KEY, 'hex'),
    iv,
  );
  cipher.setAAD(binding(settings));
  const encrypted = Buffer.concat([
    cipher.update(refreshToken, 'utf8'),
    cipher.final(),
  ]);
  await store().set(
    tokenPath,
    Buffer.concat([iv, cipher.getAuthTag(), encrypted]).toString('base64'),
  );
}

async function readGrant(settings: GmailSettings) {
  const raw = await store().get(tokenPath, { type: 'text' });
  if (!raw) return null;
  const bytes = Buffer.from(raw, 'base64');
  const decipher = createDecipheriv(
    'aes-256-gcm',
    Buffer.from(settings.GMAIL_TOKEN_KEY, 'hex'),
    bytes.subarray(0, 12),
  );
  decipher.setAAD(binding(settings));
  decipher.setAuthTag(bytes.subarray(12, 28));
  return Buffer.concat([
    decipher.update(bytes.subarray(28)),
    decipher.final(),
  ]).toString('utf8');
}

export async function gmailConnected(settings: GmailSettings) {
  try {
    return Boolean(await readGrant(settings));
  } catch {
    return false;
  }
}

async function exchange(
  settings: GmailSettings,
  fields: Record<string, string>,
  transport: typeof fetch,
) {
  const response = await transport('https://oauth2.googleapis.com/token', {
    method: 'POST',
    redirect: 'error',
    cache: 'no-store',
    signal: AbortSignal.timeout(6000),
    body: new URLSearchParams({
      client_id: settings.GMAIL_CLIENT_ID,
      client_secret: settings.GMAIL_CLIENT_SECRET,
      ...fields,
    }),
  });
  if (!response.ok) throw new Error('Google authorization unavailable');
  return z
    .object({
      access_token: z.string().min(1),
      refresh_token: z.string().min(1).optional(),
      scope: z.string().optional(),
    })
    .parse(await response.json());
}

export async function authorizeGmail(
  settings: GmailSettings,
  code: string,
  verifier: string,
  redirectUri: string,
  transport = fetch,
) {
  const tokens = await exchange(
    settings,
    {
      grant_type: 'authorization_code',
      code,
      code_verifier: verifier,
      redirect_uri: redirectUri,
    },
    transport,
  );
  if (!tokens.refresh_token || !tokens.scope?.split(' ').includes(gmailScope))
    throw new Error('Missing Gmail permission');
  const identity = await transport(
    'https://openidconnect.googleapis.com/v1/userinfo',
    {
      headers: { Authorization: 'Bearer ' + tokens.access_token },
      cache: 'no-store',
      redirect: 'error',
      signal: AbortSignal.timeout(6000),
    },
  );
  if (!identity.ok) throw new Error('Unable to verify Google account');
  const profile = await identity.json();
  if (
    profile.email_verified !== true ||
    profile.email?.toLowerCase() !== settings.EMAIL_FROM.toLowerCase()
  )
    throw new Error('Wrong Google account');
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
  };
}

function encodeMessage(payload: OwnerEmailRequest) {
  const to = z.tuple([emailAddress]).parse(payload.to);
  const subject = Buffer.from(payload.subject).toString('base64');
  const body =
    Buffer.from(payload.text.replace(/\r?\n/g, '\r\n'))
      .toString('base64')
      .match(/.{1,76}/g)
      ?.join('\r\n') ?? '';
  const mime = [
    'From: ' + emailAddress.parse(payload.from),
    'To: ' + to[0],
    'Subject: =?UTF-8?B?' + subject + '?=',
    'MIME-Version: 1.0',
    'Content-Type: text/plain; charset=UTF-8',
    'Content-Transfer-Encoding: base64',
    '',
    body,
  ].join('\r\n');
  return Buffer.from(mime).toString('base64url');
}

export async function transmitGmail(
  payload: OwnerEmailRequest,
  accessToken: string,
  transport = fetch,
): Promise<Result> {
  const unknown = {
    kind: 'unknown',
    code: 'EMAIL_SEND_OUTCOME_UNKNOWN',
  } as const;
  try {
    const response = await transport(
      'https://gmail.googleapis.com/gmail/v1/users/me/messages/send',
      {
        method: 'POST',
        redirect: 'error',
        cache: 'no-store',
        signal: AbortSignal.timeout(8000),
        headers: {
          Authorization: 'Bearer ' + accessToken,
          'Content-Type': 'application/json',
        },
        body: JSON.stringify({ raw: encodeMessage(payload) }),
      },
    );
    if (response.status === 429)
      return { kind: 'retryable', code: 'EMAIL_RATE_LIMITED' };
    if (response.status === 401 || response.status === 403)
      return { kind: 'retryable', code: 'EMAIL_PROVIDER_UNAVAILABLE' };
    if (response.status === 400 || response.status === 422)
      return { kind: 'permanent_failure', code: 'EMAIL_PROVIDER_REJECTED' };
    if (!response.ok) return unknown;
    const { id } = await response.json();
    return typeof id === 'string' && /^[a-zA-Z0-9_-]{1,200}$/.test(id)
      ? { kind: 'accepted', providerMessageId: id }
      : unknown;
  } catch {
    return unknown;
  }
}

export async function sendGmail(
  settings: GmailSettings,
  payload: OwnerEmailRequest,
  transport = fetch,
): Promise<Result> {
  try {
    const refreshToken = await readGrant(settings);
    if (!refreshToken || payload.from !== settings.EMAIL_FROM)
      throw new Error('Reconnect Gmail');
    const tokens = await exchange(
      settings,
      { grant_type: 'refresh_token', refresh_token: refreshToken },
      transport,
    );
    return transmitGmail(payload, tokens.access_token, transport);
  } catch {
    return { kind: 'retryable', code: 'EMAIL_PROVIDER_UNAVAILABLE' };
  }
}
