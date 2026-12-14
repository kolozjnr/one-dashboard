import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PendingEmailProvider } from './pending-email.provider';

/**
 * Resend placeholder. Its presence, credentials, and admin selection are scaffolded.
 * When RESEND_API_KEY and EMAIL_FROM are supplied, implement
 * `send` by POSTing to https://api.resend.com/emails with a Bearer token:
 *   { from: EMAIL_FROM, to: message.to, subject, text, reply_to? }
 * until then the registry reports it as configured-but-not-implemented and refuses
 * to make it the active provider. Never send with incomplete credentials.
 */
@Injectable()
export class ResendEmailProvider extends PendingEmailProvider {
  readonly key = 'resend';
  readonly name = 'Resend';
  protected readonly credentialKeys = ['RESEND_API_KEY', 'EMAIL_FROM'] as const;

  constructor(config: ConfigService) {
    super(config);
  }
}
