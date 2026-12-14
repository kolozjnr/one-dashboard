import type { ConfigService } from '@nestjs/config';
import {
  EmailDeliveryError,
  type EmailProvider,
  type EmailProviderStatus,
  type OutboundEmail,
} from './email-provider.types';

/**
 * Base for providers whose adapter is intentionally not implemented yet.
 *
 * The credential placeholders and status reporting exist so operators can see what
 * is missing from the admin Email Notifications page. `send` fails permanently with
 * EMAIL_PROVIDER_ADAPTER_PENDING instead of retrying forever; implementing the
 * adapter is a deliberate follow-up once real credentials and a provider account
 * are supplied. See backend/docs/notifications.md for the steps.
 */
export abstract class PendingEmailProvider implements EmailProvider {
  readonly implemented = false;
  readonly abstract key: string;
  readonly abstract name: string;
  protected abstract readonly credentialKeys: readonly string[];

  constructor(protected readonly config: ConfigService) {}

  status(): EmailProviderStatus {
    const missing = this.credentialKeys.filter((key) => !this.config.get<string>(key));
    return { key: this.key, name: this.name, configured: missing.length === 0, missing, implemented: false };
  }

  async send(_message: OutboundEmail): Promise<void> {
    throw new EmailDeliveryError(
      'EMAIL_PROVIDER_ADAPTER_PENDING',
      `${this.name} credentials ${this.status().configured ? 'are present' : 'are missing'} and the adapter has not been implemented yet`,
      false,
    );
  }
}
