import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { NotificationDeliveryService } from './notification-delivery.service';
import { NotificationMaintenanceService } from './notification-maintenance.service';
import {
  NOTIFICATION_MAINTENANCE_JOB,
  NOTIFICATION_QUEUE,
  NOTIFICATION_RELAY_JOB,
} from './notifications.constants';

@Injectable()
@Processor(NOTIFICATION_QUEUE, { concurrency: 2 })
export class NotificationProcessor extends WorkerHost {
  private readonly logger = new Logger(NotificationProcessor.name);

  constructor(
    private readonly delivery: NotificationDeliveryService,
    private readonly maintenance: NotificationMaintenanceService,
  ) {
    super();
  }

  async process(job: Job): Promise<unknown> {
    switch (job.name) {
      case NOTIFICATION_RELAY_JOB:
        await this.delivery.expireAuthLinks();
        return this.delivery.relay();
      case NOTIFICATION_MAINTENANCE_JOB:
        return this.maintenance.run();
      default:
        this.logger.warn(`Ignoring unknown notification job "${job.name}"`);
        return { skipped: true };
    }
  }
}
