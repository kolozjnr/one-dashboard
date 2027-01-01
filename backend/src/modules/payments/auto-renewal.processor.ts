import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';
import { PaymentsService } from './payments.service';
import { AUTO_RENEWAL_JOB, AUTO_RENEWAL_QUEUE } from './auto-renewal.constants';

@Injectable()
@Processor(AUTO_RENEWAL_QUEUE, { concurrency: 1 })
export class AutoRenewalProcessor extends WorkerHost {
  constructor(private readonly payments: PaymentsService) {
    super();
  }

  async process(job: Job): Promise<void> {
    if (job.name !== AUTO_RENEWAL_JOB) return;
    await this.payments.processDueAutoRenewals();
  }
}
