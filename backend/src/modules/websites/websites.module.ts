import { Module } from '@nestjs/common';
import { BullModule } from '@nestjs/bullmq';
import { BillingModule } from '../billing/billing.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { TrackingController } from './tracking.controller';
import { WebsiteEventsProcessor } from './website-events.processor';
import { WebsitesController } from './websites.controller';
import { WebsitesService } from './websites.service';

@Module({
  imports: [PermissionsModule, BillingModule, BullModule.registerQueue({ name: 'website-events' })],
  controllers: [WebsitesController, TrackingController],
  providers: [WebsitesService, WebsiteEventsProcessor],
  exports: [WebsitesService],
})
export class WebsitesModule {}
