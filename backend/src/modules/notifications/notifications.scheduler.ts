import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import { Queue } from 'bullmq';
import { NotificationDeliveryService } from './notification-delivery.service';
import {
  NOTIFICATION_MAINTENANCE_INTERVAL_MS,
  NOTIFICATION_MAINTENANCE_JOB,
  NOTIFICATION_QUEUE,
  NOTIFICATION_RELAY_INTERVAL_MS,
  NOTIFICATION_RELAY_JOB,
} from './notifications.constants';

/**
 * Registers the repeatable jobs and runs an in-process relay fallback. The BullMQ
 * scheduler is preferred when Redis is reachable; the timer keeps draining the
 * outbox when the broker is down so verification and reset emails are not stranded.
 */
@Injectable()
export class NotificationSchedulerService implements OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(NotificationSchedulerService.name);
  private relayTimer: NodeJS.Timeout | null = null;
  private relayBusy = false;

  constructor(
    @InjectQueue(NOTIFICATION_QUEUE) private readonly queue: Queue,
    private readonly delivery: NotificationDeliveryService,
  ) {}

  onModuleInit(): void {
    this.relayTimer = setInterval(() => void this.relayOnce(), NOTIFICATION_RELAY_INTERVAL_MS);
    this.relayTimer.unref?.();
    void this.registerSchedulers();
  }

  onModuleDestroy(): void {
    if (this.relayTimer) {
      clearInterval(this.relayTimer);
      this.relayTimer = null;
    }
  }

  private async relayOnce(): Promise<void> {
    if (this.relayBusy) return;
    this.relayBusy = true;
    try {
      await this.delivery.expireAuthLinks();
      await this.delivery.relay();
    } catch (error) {
      this.logger.warn(`Scheduled notification relay failed: ${error instanceof Error ? error.message : 'unknown error'}`);
    } finally {
      this.relayBusy = false;
    }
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
      // rows and the in-process relay keeps draining them until Redis is reachable.
      this.logger.warn(`Could not register notification schedules: ${error instanceof Error ? error.message : 'unknown error'}`);
    }
  }
}
