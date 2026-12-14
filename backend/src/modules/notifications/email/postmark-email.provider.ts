import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PendingEmailProvider } from './pending-email.provider';

/**
 * Postmark placeholder. When POSTMARK_SERVER_TOKEN and EMAIL_FROM are supplied,
 * implement `send` against https://api.postmarkapp.com/email with the
 * X-Postmark-Server-Token header and a { From, To, Subject, TextBody } payload.
 */
@Injectable()
export class PostmarkEmailProvider extends PendingEmailProvider {
  readonly key = 'postmark';
  readonly name = 'Postmark';
  protected readonly credentialKeys = ['POSTMARK_SERVER_TOKEN', 'EMAIL_FROM'] as const;

  constructor(config: ConfigService) {
    super(config);
  }
}
