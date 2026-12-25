import { Injectable, Logger, OnModuleDestroy } from '@nestjs/common';
import { PrismaClient } from '@prisma/client';
import type { Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';

@Injectable()
export class PrismaService
  extends PrismaClient<Prisma.PrismaClientOptions, 'query'>
  implements OnModuleDestroy
{
  private readonly logger = new Logger(PrismaService.name);

  constructor() {
    super({ log: [{ emit: 'event', level: 'query' }] });
    const threshold = Number(process.env.PRISMA_SLOW_QUERY_THRESHOLD_MS ?? 1000);
    this.$on('query', (event) => {
      if (event.duration < threshold) return;
      const fingerprint = createHash('sha256').update(event.query).digest('hex').slice(0, 12);
      this.logger.warn(`Slow database query durationMs=${event.duration} fingerprint=${fingerprint}`);
    });
  }

  async onModuleDestroy(): Promise<void> {
    await this.$disconnect();
  }
}
