import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { AdminNotificationsController } from './admin-notifications.controller';
import { AmazonSesEmailProvider } from './email/amazon-ses-email.provider';
import { EmailProviderRegistry } from './email/email-provider.registry';
import { PostmarkEmailProvider } from './email/postmark-email.provider';
import { ResendEmailProvider } from './email/resend-email.provider';
import { SmtpEmailProvider } from './email/smtp-email.provider';
import { NotificationDeliveryService } from './notification-delivery.service';
import { NotificationMaintenanceService } from './notification-maintenance.service';
import { NotificationProcessor } from './notification.processor';
import { NotificationSettingsService } from './notification-settings.service';
import { NOTIFICATION_QUEUE } from './notifications.constants';
import { NotificationsController } from './notifications.controller';
import { NotificationSchedulerService } from './notifications.scheduler';
import { NotificationsService } from './notifications.service';

/**
 * Central notification system: event catalog, templates, provider adapters, the
 * transactional outbox and its worker, in-app inbox, preferences and delivery logs.
 *
 * Other feature modules depend on this one only through NotificationsService.emit();
 * they never import an email provider or send mail themselves. This module deliberately
 * does not import feature modules, which keeps the dependency graph acyclic.
 */
@Module({
  imports: [PermissionsModule, AuditModule, BullModule.registerQueue({ name: NOTIFICATION_QUEUE })],
  controllers: [NotificationsController, AdminNotificationsController],
  providers: [
    SmtpEmailProvider,
    ResendEmailProvider,
    PostmarkEmailProvider,
    AmazonSesEmailProvider,
    EmailProviderRegistry,
    NotificationDeliveryService,
    NotificationsService,
    NotificationSettingsService,
    NotificationMaintenanceService,
    NotificationProcessor,
    NotificationSchedulerService,
  ],
  exports: [
    NotificationsService,
    NotificationSettingsService,
    NotificationDeliveryService,
    EmailProviderRegistry,
  ],
})
export class NotificationsModule {}
