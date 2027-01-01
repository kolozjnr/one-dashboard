import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { BillingModule } from '../billing/billing.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { AdminPaymentsController } from './admin-payments.controller';
import { PaymentGatewaysService } from './payment-gateways.service';
import { PaymentProcessingService } from './payment-processing.service';
import { PaymentWebhooksController } from './payment-webhooks.controller';
import { PaymentWebhooksService } from './payment-webhooks.service';
import { PaymentsController } from './payments.controller';
import { PaymentsService } from './payments.service';
import { SecretVaultService } from './secret-vault.service';
import { AutoRenewalProcessor } from './auto-renewal.processor';
import { AutoRenewalSchedulerService } from './auto-renewal.scheduler';
import { AUTO_RENEWAL_QUEUE } from './auto-renewal.constants';

/**
 * Provider-independent payment layer. Everything above this module (controllers,
 * admin actions) sees one vocabulary — initialize, verify, refund, activate — and only
 * the adapters inside know provider names.
 *
 * Import graph: BillingModule (subscription transitions), PermissionsModule (tenant +
 * admin checks), AuditModule (money actions are always attributable), NotificationsModule
 * (transactional outbox; payment state changes never perform direct email delivery).
 */
@Module({
  imports: [
    BillingModule,
    PermissionsModule,
    AuditModule,
    NotificationsModule,
    BullModule.registerQueue({ name: AUTO_RENEWAL_QUEUE }),
  ],
  controllers: [PaymentsController, PaymentWebhooksController, AdminPaymentsController],
  providers: [
    SecretVaultService,
    PaymentGatewaysService,
    PaymentProcessingService,
    PaymentWebhooksService,
    PaymentsService,
    AutoRenewalProcessor,
    AutoRenewalSchedulerService,
  ],
  exports: [PaymentGatewaysService, PaymentProcessingService, PaymentsService],
})
export class PaymentsModule {}
