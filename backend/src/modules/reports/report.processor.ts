import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import type { Job } from 'bullmq';
import { ReportsService } from './reports.service';

export interface ReportJobData {
  reportId: string;
  workspaceId: string;
}

@Injectable()
@Processor('reports', { concurrency: 2 })
export class ReportProcessor extends WorkerHost {
  private readonly logger = new Logger(ReportProcessor.name);

  constructor(private readonly reports: ReportsService) {
    super();
  }

  async process(job: Job<ReportJobData>): Promise<{ reportId: string }> {
    const { reportId, workspaceId } = job.data;
    await this.reports.process(reportId, workspaceId);
    this.logger.log(`Processed report ${reportId} for workspace ${workspaceId}`);
    return { reportId };
  }
}
