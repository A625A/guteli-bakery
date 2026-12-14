import { describe, expect, it, vi } from 'vitest';

vi.mock('server-only', () => ({}));

import { MetaWhatsAppProvider } from '@/server/notifications/meta-whatsapp-provider';

const settings = {
  apiBaseUrl: 'https://graph.facebook.com',
  apiVersion: 'v99.0',
  phoneNumberId: '1234567890',
  accessToken: 'synthetic-access-token-never-live',
  ownerDestination: '50255550199',
  templateName: 'guteli_owner_order_created_v1',
  templateLanguage: 'es_GT',
  templateBodyMaxCharacters: 65_536,
};

const message = 'Pedido de prueba | Entrega por cotizar | Total pendiente';

function response(body: string, status: number) {
  return new Response(body, {
    status,
    headers: { 'content-type': 'application/json' },
  });
}

function acceptedFetch(messageId = 'wamid.unexpected-send') {
  return vi
    .fn<typeof fetch>()
    .mockResolvedValue(response(`{"messages":[{"id":"${messageId}"}]}`, 200));
}

describe('Meta WhatsApp transport', () => {
  it.each([
    ['missing', undefined],
    ['zero', 0],
    ['fractional', 1.5],
    ['above maximum', 65_537],
  ])(
    'fails closed for a %s direct-adapter template character ceiling',
    async (_label, templateBodyMaxCharacters) => {
      const fetchImpl = vi
        .fn<typeof fetch>()
        .mockResolvedValue(
          response('{"messages":[{"id":"wamid.must-not-send"}]}', 200),
        );
      const provider = new MetaWhatsAppProvider(
        {
          ...settings,
          templateBodyMaxCharacters: templateBodyMaxCharacters as never,
        },
        { fetchImpl },
      );

      await expect(provider.sendOrderSummary(message)).resolves.toEqual({
        kind: 'permanent_failure',
        code: 'PAYLOAD_UNREPRESENTABLE',
      });
      expect(fetchImpl).not.toHaveBeenCalled();
    },
  );

  it('accepts only a 2xx response with a documented wamid and uses the server destination', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response('{"messages":[{"id":"wamid.synthetic-accepted"}]}', 200),
      );
    const provider = new MetaWhatsAppProvider(settings, {
      fetchImpl,
    });

    await expect(provider.sendOrderSummary(message)).resolves.toEqual({
      kind: 'accepted',
      code: 'PROVIDER_ACCEPTED',
      providerMessageId: 'wamid.synthetic-accepted',
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    const [url, init] = fetchImpl.mock.calls[0];
    expect(url).toBe('https://graph.facebook.com/v99.0/1234567890/messages');
    expect(init?.redirect).toBe('manual');
    expect(init?.headers).toEqual({
      authorization: 'Bearer synthetic-access-token-never-live',
      'content-type': 'application/json',
    });
    const payload = JSON.parse(String(init?.body));
    expect(payload.to).toBe('50255550199');
    expect(payload.to).not.toBe('+502 4111 2233');
    expect(payload).toEqual({
      messaging_product: 'whatsapp',
      recipient_type: 'individual',
      to: '50255550199',
      type: 'template',
      template: {
        name: 'guteli_owner_order_created_v1',
        language: { code: 'es_GT' },
        components: [
          {
            type: 'body',
            parameters: [{ type: 'text', text: message }],
          },
        ],
      },
    });
  });

  it('accepts a body exactly at the externally configured character ceiling', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response('{"messages":[{"id":"wamid.exact-character-limit"}]}', 200),
      );
    const provider = new MetaWhatsAppProvider(
      {
        ...settings,
        templateBodyMaxCharacters: message.length,
      },
      { fetchImpl },
    );

    await expect(provider.sendOrderSummary(message)).resolves.toEqual({
      kind: 'accepted',
      code: 'PROVIDER_ACCEPTED',
      providerMessageId: 'wamid.exact-character-limit',
    });
    expect(fetchImpl).toHaveBeenCalledOnce();
    expect(
      new TextEncoder().encode(String(fetchImpl.mock.calls[0][1]?.body))
        .byteLength,
    ).toBeLessThanOrEqual(64 * 1024);
  });

  it('rejects a body above the configured character ceiling without truncating or calling HTTP', async () => {
    const fetchImpl = acceptedFetch();
    const provider = new MetaWhatsAppProvider(
      {
        ...settings,
        templateBodyMaxCharacters: message.length - 1,
      },
      { fetchImpl },
    );

    await expect(provider.sendOrderSummary(message)).resolves.toEqual({
      kind: 'permanent_failure',
      code: 'PAYLOAD_UNREPRESENTABLE',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it('rejects serialized JSON above 64 KiB with multibyte and escaped content before HTTP', async () => {
    const fetchImpl = acceptedFetch();
    const oversizedMessage = '😀"\\'.repeat(12_000);
    expect(oversizedMessage.length).toBeLessThanOrEqual(65_536);
    const provider = new MetaWhatsAppProvider(settings, {
      fetchImpl,
    });

    await expect(provider.sendOrderSummary(oversizedMessage)).resolves.toEqual({
      kind: 'permanent_failure',
      code: 'PAYLOAD_UNREPRESENTABLE',
    });
    expect(fetchImpl).not.toHaveBeenCalled();
  });

  it.each([
    [429, 'PROVIDER_RATE_LIMITED'],
    [500, 'PROVIDER_UNAVAILABLE'],
    [503, 'PROVIDER_UNAVAILABLE'],
  ])('maps HTTP %i to a retryable safe code', async (status, code) => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response('{"secret":"50255550199"}', status));
    const logs: unknown[] = [];
    const provider = new MetaWhatsAppProvider(settings, {
      fetchImpl,
      log: (entry) => logs.push(entry),
    });

    await expect(provider.sendOrderSummary(message)).resolves.toEqual({
      kind: 'retryable_failure',
      code,
    });
    expect(JSON.stringify(logs)).not.toContain('50255550199');
    expect(JSON.stringify(logs)).not.toContain('synthetic-access-token');
  });

  it('maps nonretryable 4xx without logging provider bodies or customer data', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(
        response(
          '{"error":{"message":"token synthetic-access-token-never-live for +502 4111 2233"}}',
          400,
        ),
      );
    const logs: unknown[] = [];
    const provider = new MetaWhatsAppProvider(settings, {
      fetchImpl,
      log: (entry) => logs.push(entry),
    });

    await expect(provider.sendOrderSummary(message)).resolves.toEqual({
      kind: 'permanent_failure',
      code: 'PROVIDER_REQUEST_REJECTED',
    });
    expect(logs).toEqual([
      {
        event: 'owner_whatsapp_send_failed',
        code: 'PROVIDER_REQUEST_REJECTED',
        status: 400,
      },
    ]);
    expect(JSON.stringify(logs)).not.toContain('+502 4111 2233');
    expect(JSON.stringify(logs)).not.toContain('synthetic-access-token');
  });

  it.each([
    ['not-json', 'PROVIDER_INVALID_RESPONSE'],
    ['{}', 'PROVIDER_INVALID_RESPONSE'],
    ['{"messages":[]}', 'PROVIDER_INVALID_RESPONSE'],
    ['{"messages":[{"id":"wamid."}]}', 'PROVIDER_INVALID_RESPONSE'],
    ['{"messages":[{"id":"not-a-wamid"}]}', 'PROVIDER_INVALID_RESPONSE'],
  ])('does not accept malformed or empty 2xx body %s', async (body, code) => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response(body, 200));
    const provider = new MetaWhatsAppProvider(settings, {
      fetchImpl,
    });

    await expect(provider.sendOrderSummary(message)).resolves.toEqual({
      kind: 'retryable_failure',
      code,
    });
  });

  it('bounds oversized response bodies', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response('x'.repeat(65), 200));
    const provider = new MetaWhatsAppProvider(settings, {
      fetchImpl,
      maxResponseBytes: 64,
    });

    await expect(provider.sendOrderSummary(message)).resolves.toEqual({
      kind: 'retryable_failure',
      code: 'PROVIDER_INVALID_RESPONSE',
    });
  });

  it('blocks redirects rather than forwarding credentials', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(response('', 302));
    const provider = new MetaWhatsAppProvider(settings, {
      fetchImpl,
    });

    await expect(provider.sendOrderSummary(message)).resolves.toEqual({
      kind: 'permanent_failure',
      code: 'PROVIDER_REDIRECT_BLOCKED',
    });
    expect(fetchImpl.mock.calls[0][1]?.redirect).toBe('manual');
  });

  it('bounds a connection timeout and redacts the raw exception', async () => {
    const fetchImpl = vi.fn<typeof fetch>((_url, init) => {
      return new Promise((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => {
          reject(
            new DOMException(
              'timeout for +502 4111 2233 with synthetic-access-token-never-live',
              'AbortError',
            ),
          );
        });
      });
    });
    const logs: unknown[] = [];
    const provider = new MetaWhatsAppProvider(settings, {
      fetchImpl,
      connectTimeoutMs: 5,
      log: (entry) => logs.push(entry),
    });

    await expect(provider.sendOrderSummary(message)).resolves.toEqual({
      kind: 'retryable_failure',
      code: 'PROVIDER_TIMEOUT',
    });
    expect(JSON.stringify(logs)).not.toContain('+502 4111 2233');
    expect(JSON.stringify(logs)).not.toContain('synthetic-access-token');
  });

  it('bounds a transport that ignores the abort signal', async () => {
    const fetchImpl = vi.fn<typeof fetch>(() => new Promise(() => undefined));
    const provider = new MetaWhatsAppProvider(settings, {
      fetchImpl,
      connectTimeoutMs: 5,
    });

    const result = await Promise.race([
      provider.sendOrderSummary(message),
      new Promise<'hung'>((resolve) => setTimeout(() => resolve('hung'), 30)),
    ]);
    expect(result).toEqual({
      kind: 'retryable_failure',
      code: 'PROVIDER_TIMEOUT',
    });
  });

  it('maps a network exception without retaining its sensitive text', async () => {
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockRejectedValue(
        new Error(
          'network for +502 4111 2233 with synthetic-access-token-never-live',
        ),
      );
    const logs: unknown[] = [];
    const provider = new MetaWhatsAppProvider(settings, {
      fetchImpl,
      log: (entry) => logs.push(entry),
    });

    await expect(provider.sendOrderSummary(message)).resolves.toEqual({
      kind: 'retryable_failure',
      code: 'PROVIDER_NETWORK_ERROR',
    });
    expect(logs).toEqual([
      {
        event: 'owner_whatsapp_send_failed',
        code: 'PROVIDER_NETWORK_ERROR',
      },
    ]);
    expect(JSON.stringify(logs)).not.toContain('+502 4111 2233');
    expect(JSON.stringify(logs)).not.toContain('synthetic-access-token');
  });

  it('bounds a stalled response body', async () => {
    const stalledBody = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise(() => undefined);
      },
    });
    const fetchImpl = vi
      .fn<typeof fetch>()
      .mockResolvedValue(new Response(stalledBody, { status: 200 }));
    const provider = new MetaWhatsAppProvider(settings, {
      fetchImpl,
      responseTimeoutMs: 5,
    });

    await expect(provider.sendOrderSummary(message)).resolves.toEqual({
      kind: 'retryable_failure',
      code: 'PROVIDER_TIMEOUT',
    });
  });
});
