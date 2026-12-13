import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import {
  captureProviderResponses,
  type CapturedProviderResponse,
  type ProviderCaptureContext,
} from './provider-response-capture';

/**
 * Persists sanitized provider responses captured around an insights sync.
 *
 * Debug storage is best-effort: a failure here is logged and never fails the
 * sync or hides a successfully persisted metric. Payloads have already been
 * sanitized and size-capped by `provider-response-capture`.
 */
@Injectable()
export class ProviderResponseService {
  private readonly logger = new Logger(ProviderResponseService.name);

  constructor(private readonly prisma: PrismaService) {}

  /**
   * Run provider calls in a capture window and persist whatever the policy
   * selected. The original error is rethrown unchanged after diagnostics are
   * saved.
   */
  async capture<T>(context: ProviderCaptureContext, fn: () => Promise<T>): Promise<T> {
    const outcome = await captureProviderResponses(context, fn);
    await this.persist(outcome.entries);
    if (outcome.error !== undefined) throw outcome.error;
    return outcome.result as T;
  }

  async persist(entries: CapturedProviderResponse[]): Promise<void> {
    if (!entries.length) return;
    try {
      await this.prisma.providerResponse.createMany({
        data: entries.map((entry) => ({
          workspaceId: entry.workspaceId,
          accountId: entry.accountId ?? null,
          providerKey: entry.providerKey,
          product: entry.product,
          method: entry.method,
          endpoint: entry.endpoint,
          httpStatus: entry.httpStatus,
          durationMs: entry.durationMs,
          errorKind: entry.errorKind,
          payload: entry.payload === undefined ? Prisma.JsonNull : (entry.payload as Prisma.InputJsonValue),
          payloadSize: entry.payloadSize,
          truncated: entry.truncated,
          collectedAt: entry.collectedAt,
        })),
      });
    } catch (error) {
      this.logger.warn(
        `provider response persistence failed: ${error instanceof Error ? error.message.slice(0, 200) : 'unknown error'}`,
      );
    }
  }

  /** Recent sanitized responses for one account, for a debug/diagnostics view. */
  async list(workspaceId: string, options: { accountId?: string; limit?: number } = {}) {
    const limit = Math.min(Math.max(options.limit ?? 20, 1), 100);
    return this.prisma.providerResponse.findMany({
      where: { workspaceId, ...(options.accountId ? { accountId: options.accountId } : {}) },
      orderBy: { collectedAt: 'desc' },
      take: limit,
      select: {
        id: true,
        accountId: true,
        providerKey: true,
        product: true,
        method: true,
        endpoint: true,
        httpStatus: true,
        durationMs: true,
        errorKind: true,
        payload: true,
        payloadSize: true,
        truncated: true,
        collectedAt: true,
      },
    });
  }

  /** Retention hook for scheduled cleanup. Defaults to 14 days. */
  async prune(olderThanDays = 14): Promise<number> {
    const cutoff = new Date(Date.now() - Math.max(olderThanDays, 1) * 86_400_000);
    const result = await this.prisma.providerResponse.deleteMany({ where: { collectedAt: { lt: cutoff } } });
    return result.count;
  }

}
