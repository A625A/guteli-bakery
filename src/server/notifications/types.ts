import 'server-only';

export type NotificationResult =
  | Readonly<{
      kind: 'accepted';
      code: 'PROVIDER_ACCEPTED';
      providerMessageId: string;
    }>
  | Readonly<{
      kind: 'retryable_failure';
      code:
        | 'PROVIDER_INVALID_RESPONSE'
        | 'PROVIDER_NETWORK_ERROR'
        | 'PROVIDER_RATE_LIMITED'
        | 'PROVIDER_TIMEOUT'
        | 'PROVIDER_UNAVAILABLE';
    }>
  | Readonly<{
      kind: 'permanent_failure';
      code:
        | 'PAYLOAD_UNREPRESENTABLE'
        | 'PROVIDER_REDIRECT_BLOCKED'
        | 'PROVIDER_REQUEST_REJECTED';
    }>;
