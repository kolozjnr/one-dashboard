import { Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable } from '@nestjs/common';
import type { Job } from 'bullmq';
import { PrismaService } from '../../database/prisma.service';

export interface WebsiteEventRow {
  workspaceId: string;
  websiteId: string;
  eventId: string;
  sessionId: string;
  visitorId: string | null;
  eventType: string;
  eventName: string | null;
  pagePath: string;
  pageTitle: string | null;
  referrerHost: string | null;
  deviceCategory: string;
  browser: string;
  operatingSystem: string;
  countryCode: string | null;
  customProperties: Record<string, string | number | boolean> | null;
  occurredAt: Date;
}

@Injectable()
@Processor('website-events', { concurrency: 8 })
export class WebsiteEventsProcessor extends WorkerHost {
  constructor(private readonly prisma: PrismaService) { super(); }

  async process(job: Job<{ events: WebsiteEventRow[] }>): Promise<{ received: number }> {
    const rows = job.data.events;
    if (!rows.length) return { received: 0 };
    const data = rows.map(({ customProperties, ...row }) => customProperties ? { ...row, customProperties } : row);
    const result = await this.prisma.websiteEvent.createMany({ data, skipDuplicates: true });
    return { received: result.count };
  }
}
