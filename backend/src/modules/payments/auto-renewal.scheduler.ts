import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, OnModuleDestroy, OnModuleInit } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { PaymentsService } from './payments.service';
import { AUTO_RENEWAL_INTERVAL_MS, AUTO_RENEWAL_JOB, AUTO_RENEWAL_QUEUE } from './auto-renewal.constants';
import { logPaymentOperation } from './payment-operations.logger';

@Injectable()
export class AutoRenewalSchedulerService implements OnModuleInit, OnModuleDestroy {
  private timer: NodeJS.Timeout | null = null;
  private busy = false;

  constructor(
    @InjectQueue(AUTO_RENEWAL_QUEUE) private readonly queue: Queue,
    private readonly payments: PaymentsService,
  ) {}

  onModuleInit(): void {
    this.timer = setInterval(() => void this.runOnce(), AUTO_RENEWAL_INTERVAL_MS);
    this.timer.unref?.();
    void this.registerScheduler();
  }

  onModuleDestroy(): void {
    if (this.timer) clearInterval(this.timer);
    this.timer = null;
  }

  private async runOnce(): Promise<void> {
    if (this.busy) return;
    this.busy = true;
    try {
      await this.payments.processDueAutoRenewals();
    } catch {
      logPaymentOperation('subscription.automatic_renewal_poll_failed', {
        processingResult: 'FAILED',
        diagnosticCode: 'RENEWAL_POLL_ERROR',
      });
    } finally {
      this.busy = false;
    }
  }

  private async registerScheduler(): Promise<void> {
    try {
      await this.queue.upsertJobScheduler(
        'subscription-auto-renewal',
        { every: AUTO_RENEWAL_INTERVAL_MS },
        { name: AUTO_RENEWAL_JOB, data: {} },
      );
    } catch {
      logPaymentOperation('subscription.automatic_renewal_scheduler_registration_failed', {
        processingResult: 'FAILED',
        diagnosticCode: 'SCHEDULER_REGISTRATION_ERROR',
      });
    }
  }
}
