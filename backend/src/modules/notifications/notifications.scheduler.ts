import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import {
  NOTIFICATION_MAINTENANCE_INTERVAL_MS,
  NOTIFICATION_MAINTENANCE_JOB,
  NOTIFICATION_QUEUE,
  NOTIFICATION_RELAY_INTERVAL_MS,
  NOTIFICATION_RELAY_JOB,
} from './notifications.constants';

/**
 * Registers the repeatable jobs. The relay is the safety net for outbox rows whose
 * producer did not (or could not) enqueue an immediate wake-up; maintenance scans
 * subscription expiry and trims delivery history.
 */
@Injectable()
export class NotificationSchedulerService implements OnModuleInit {
  private readonly logger = new Logger(NotificationSchedulerService.name);

  constructor(@InjectQueue(NOTIFICATION_QUEUE) private readonly queue: Queue) {}

  onModuleInit(): void {
    void this.registerSchedulers();
  }

  private async registerSchedulers(): Promise<void> {
    try {
      await this.queue.upsertJobScheduler(
        'notifications-outbox-relay',
        { every: NOTIFICATION_RELAY_INTERVAL_MS },
        { name: NOTIFICATION_RELAY_JOB, data: {} },
      );
      await this.queue.upsertJobScheduler(
        'notifications-maintenance',
        { every: NOTIFICATION_MAINTENANCE_INTERVAL_MS },
        { name: NOTIFICATION_MAINTENANCE_JOB, data: {} },
      );
    } catch (error) {
      // A broker outage must not stop the API from booting; the outbox keeps the
      // rows and the relay resumes as soon as Redis is reachable.
      this.logger.warn(`Could not register notification schedules: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }
}
