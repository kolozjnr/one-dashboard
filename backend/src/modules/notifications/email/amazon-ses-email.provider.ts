import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PendingEmailProvider } from './pending-email.provider';

/**
 * Amazon SES placeholder. When the AWS credentials and EMAIL_FROM are supplied,
 * implement `send` with Signature V4 against the SES v2 API (SendEmail) or with the
 * AWS SDK if one is added to the backend dependencies. SES also requires the sender
 * identity/domain to be verified in the selected region.
 */
@Injectable()
export class AmazonSesEmailProvider extends PendingEmailProvider {
  readonly key = 'amazon-ses';
  readonly name = 'Amazon SES';
  protected readonly credentialKeys = [
    'AWS_REGION',
    'AWS_ACCESS_KEY_ID',
    'AWS_SECRET_ACCESS_KEY',
    'EMAIL_FROM',
  ] as const;

  constructor(config: ConfigService) {
    super(config);
  }
}
