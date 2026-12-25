export interface OutboundEmail {
  to: string;
  subject: string;
  text: string;
  html?: string;
  replyTo?: string;
}

export interface EmailProviderStatus {
  key: string;
  name: string;
  /** True when every credential needed by the adapter is present. */
  configured: boolean;
  /** Configuration names still missing. Never credential values. */
  missing: string[];
  /** Adapter code is written and can send once credentials exist. */
  implemented: boolean;
}

export interface EmailProvider {
  readonly key: string;
  readonly name: string;
  readonly implemented: boolean;
  status(): EmailProviderStatus;
  send(message: OutboundEmail): Promise<void>;
}

/**
 * Normalized delivery failure. `retryable` drives outbox retry/backoff; permanent
 * failures (missing credentials, an adapter that has not been implemented yet) are
 * recorded once and not retried until an operator intervenes.
 */
export class EmailDeliveryError extends Error {
  constructor(
    readonly code: string,
    message: string,
    readonly retryable: boolean,
  ) {
    super(message);
    this.name = 'EmailDeliveryError';
  }
}

export const EMAIL_PROVIDER_KEYS = ['smtp', 'resend', 'postmark', 'amazon-ses'] as const;
export type EmailProviderKey = (typeof EMAIL_PROVIDER_KEYS)[number];

export function isEmailProviderKey(value: string): value is EmailProviderKey {
  return (EMAIL_PROVIDER_KEYS as readonly string[]).includes(value);
}
