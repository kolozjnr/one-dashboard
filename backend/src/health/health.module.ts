import { BullModule } from '@nestjs/bullmq';
import { Module } from '@nestjs/common';
import { IntegrationsModule } from '../modules/integrations/integrations.module';
import { NotificationsModule } from '../modules/notifications/notifications.module';
import { NOTIFICATION_QUEUE } from '../modules/notifications/notifications.constants';
import { PaymentsModule } from '../modules/payments/payments.module';
import { PermissionsModule } from '../modules/permissions/permissions.module';
import { AdminHealthController } from './admin-health.controller';
import { HealthController } from './health.controller';
import { HealthService } from './health.service';

@Module({
  imports: [
    PermissionsModule,
    NotificationsModule,
    PaymentsModule,
    IntegrationsModule,
    BullModule.registerQueue(
      { name: NOTIFICATION_QUEUE },
      { name: 'reports' },
      { name: 'website-events' },
    ),
  ],
  controllers: [HealthController, AdminHealthController],
  providers: [HealthService],
})
export class HealthModule {}
