import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import nodemailer, { type Transporter } from 'nodemailer';
import { EmailDeliveryError, type EmailProvider, type EmailProviderStatus, type OutboundEmail } from './email-provider.types';

/**
 * SMTP transport (Mailpit locally, any SMTP relay in production). This is the
 * default provider and the only one enabled out of the box.
 */
@Injectable()
export class SmtpEmailProvider implements EmailProvider {
  readonly key = 'smtp';
  readonly name = 'SMTP';
  readonly implemented = true;
  private readonly logger = new Logger(SmtpEmailProvider.name);
  private readonly transport: Transporter | null;
  private readonly from: string | null;

  constructor(private readonly config: ConfigService) {
    const url = config.get<string>('SMTP_URL');
    this.from = config.get<string>('EMAIL_FROM') ?? null;
    this.transport = url ? nodemailer.createTransport(url) : null;
  }

  status(): EmailProviderStatus {
    const missing: string[] = [];
    if (!this.config.get<string>('SMTP_URL')) missing.push('SMTP_URL');
    if (!this.from) missing.push('EMAIL_FROM');
    return { key: this.key, name: this.name, configured: missing.length === 0, missing, implemented: this.implemented };
  }

  async send(message: OutboundEmail): Promise<void> {
    const status = this.status();
    if (!status.configured || !this.transport || !this.from) {
      throw new EmailDeliveryError(
        'EMAIL_PROVIDER_NOT_CONFIGURED',
        `SMTP is not configured (missing ${status.missing.join(', ')})`,
        false,
      );
    }
    try {
      await this.transport.sendMail({
        from: this.from,
        to: message.to,
        subject: message.subject,
        text: message.text,
        ...(message.html ? { html: message.html } : {}),
        ...(message.replyTo ? { replyTo: message.replyTo } : {}),
      });
    } catch (error) {
      this.logger.warn(`SMTP delivery to ${redactAddress(message.to)} failed: ${messageOf(error)}`);
      throw new EmailDeliveryError('EMAIL_DELIVERY_FAILED', 'The SMTP server did not accept the message', true);
    }
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 200) : 'unknown error';
}

export function redactAddress(address: string): string {
  const [local, domain] = address.split('@');
  if (!domain) return '***';
  return `${local?.slice(0, 2) ?? '**'}***@${domain}`;
}
