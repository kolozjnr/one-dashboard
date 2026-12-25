import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma } from '@prisma/client';
import { PrismaService } from '../../../database/prisma.service';
import { AuditService } from '../../audit/audit.service';
import { AmazonSesEmailProvider } from './amazon-ses-email.provider';
import {
  EmailDeliveryError,
  isEmailProviderKey,
  type EmailProvider,
  type EmailProviderStatus,
  type OutboundEmail,
} from './email-provider.types';
import { PostmarkEmailProvider } from './postmark-email.provider';
import { ResendEmailProvider } from './resend-email.provider';
import { SmtpEmailProvider, redactAddress } from './smtp-email.provider';

export const EMAIL_PROVIDER_SETTING_KEY = 'notifications.email_provider';

/**
 * Resolves which email adapter is active. The admin page saves its choice in
 * SystemSetting; EMAIL_PROVIDER is the deployment-level fallback and 'smtp' the
 * final default. Credentials are read from the environment only — never stored in
 * the database by this service.
 */
@Injectable()
export class EmailProviderRegistry {
  private readonly logger = new Logger(EmailProviderRegistry.name);
  private readonly providers: Map<string, EmailProvider>;

  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    smtp: SmtpEmailProvider,
    resend: ResendEmailProvider,
    postmark: PostmarkEmailProvider,
    amazonSes: AmazonSesEmailProvider,
  ) {
    this.providers = new Map([smtp, resend, postmark, amazonSes].map((provider) => [provider.key, provider]));
  }

  statuses(): EmailProviderStatus[] {
    return [...this.providers.values()].map((provider) => provider.status());
  }

  status(key: string): EmailProviderStatus | null {
    return this.providers.get(key)?.status() ?? null;
  }

  async activeKey(): Promise<string> {
    const setting = await this.prisma.systemSetting.findUnique({ where: { key: EMAIL_PROVIDER_SETTING_KEY }, select: { value: true } });
    const stored = typeof setting?.value === 'string' ? setting.value : null;
    const configured = stored ?? this.config.get<string>('EMAIL_PROVIDER') ?? 'smtp';
    return this.providers.has(configured) ? configured : 'smtp';
  }

  async activeStatus(): Promise<EmailProviderStatus> {
    const key = await this.activeKey();
    return this.providers.get(key)!.status();
  }

  async saveActiveKey(key: string, actorId: string | null): Promise<void> {
    if (!isEmailProviderKey(key) || !this.providers.has(key)) throw new EmailDeliveryError('EMAIL_PROVIDER_UNKNOWN', 'Unknown email provider', false);
    const value = key as Prisma.InputJsonValue;
    await this.prisma.$transaction(async (tx) => {
      await tx.systemSetting.upsert({
        where: { key: EMAIL_PROVIDER_SETTING_KEY },
        update: { value },
        create: { key: EMAIL_PROVIDER_SETTING_KEY, value },
      });
      await this.audit.record(
        {
          actorId,
          action: 'notifications.email_provider_changed',
          targetType: 'system_setting',
          targetId: EMAIL_PROVIDER_SETTING_KEY,
          metadata: { provider: key },
        },
        tx,
      );
    });
    const failed = await this.prisma.notificationOutbox.findMany({
      where: { status: 'FAILED', lastError: { startsWith: 'EMAIL_PROVIDER_' } },
      select: { id: true },
      take: 500,
    });
    if (failed.length) {
      await this.prisma.notificationOutbox.updateMany({
        where: { id: { in: failed.map((row) => row.id) }, status: 'FAILED' },
        data: { status: 'PENDING', attempts: 0, availableAt: new Date(), lastError: null },
      });
    }
  }

  async send(message: OutboundEmail): Promise<{ provider: string; durationMs: number }> {
    const key = await this.activeKey();
    const provider = this.providers.get(key)!;
    const status = provider.status();
    if (!status.configured) {
      throw new EmailDeliveryError(
        'EMAIL_PROVIDER_NOT_CONFIGURED',
        `${status.name} is not configured (missing ${status.missing.join(', ')})`,
        false,
      );
    }
    if (!provider.implemented) {
      throw new EmailDeliveryError(
        'EMAIL_PROVIDER_ADAPTER_PENDING',
        `${status.name} credentials are present but the adapter has not been implemented yet`,
        false,
      );
    }
    const started = Date.now();
    const replyTo = this.config.get<string>('EMAIL_REPLY_TO') ?? undefined;
    try {
      await provider.send({ ...message, replyTo });
      return { provider: provider.key, durationMs: Date.now() - started };
    } catch (error) {
      if (error instanceof EmailDeliveryError) throw error;
      this.logger.warn(`Email delivery through ${provider.key} to ${redactAddress(message.to)} failed`);
      throw new EmailDeliveryError('EMAIL_DELIVERY_FAILED', 'The email provider rejected the message', true);
    }
  }
}
