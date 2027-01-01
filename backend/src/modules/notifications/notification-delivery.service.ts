import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Logger } from '@nestjs/common';
import { NotificationChannel, NotificationDeliveryStatus, NotificationOutboxStatus, Prisma } from '@prisma/client';
import { Queue } from 'bullmq';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { EmailProviderRegistry } from './email/email-provider.registry';
import { EmailDeliveryError } from './email/email-provider.types';
import { renderVerificationEmailHtml } from './email/verification-email.template';
import {
  NOTIFICATION_OUTBOX_BATCH,
  NOTIFICATION_QUEUE,
  NOTIFICATION_RELAY_JOB,
  NOTIFICATION_STALE_CLAIM_MS,
} from './notifications.constants';
import type { NotificationEventKey } from './notification-catalog';

export interface QueuedEmail {
  eventKey: NotificationEventKey;
  userId?: string | null;
  workspaceId?: string | null;
  notificationId?: string | null;
  dedupeKey?: string | null;
  recipient: string;
  subject: string;
  body: string;
  payload?: Prisma.InputJsonValue;
}

type Db = Prisma.TransactionClient | PrismaService;

/**
 * Durable email delivery. Producers only insert outbox rows (inside their own
 * transaction); this service claims rows with a conditional update, sends them
 * through the active provider and records the outcome. No provider call ever runs
 * inside the business transaction that produced the notification.
 */
@Injectable()
export class NotificationDeliveryService {
  private readonly logger = new Logger(NotificationDeliveryService.name);
  private directRelayInFlight: Promise<void> | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly providers: EmailProviderRegistry,
    @InjectQueue(NOTIFICATION_QUEUE) private readonly queue: Queue,
  ) {}

  /** Inserts an outbox row in the caller's transaction (or immediately when omitted). */
  async enqueue(email: QueuedEmail, client?: Prisma.TransactionClient): Promise<string | null> {
    const db: Db = client ?? this.prisma;
    try {
      const row = await db.notificationOutbox.create({
        data: {
          eventKey: email.eventKey,
          channel: NotificationChannel.EMAIL,
          status: NotificationOutboxStatus.PENDING,
          userId: email.userId ?? null,
          workspaceId: email.workspaceId ?? null,
          notificationId: email.notificationId ?? null,
          dedupeKey: email.dedupeKey ?? null,
          recipient: email.recipient.slice(0, 320),
          subject: email.subject.slice(0, 300),
          body: email.body,
          payload: email.payload,
        },
        select: { id: true },
      });
      // Transactional rows are picked up by the periodic outbox relay after commit.
      // Only standalone admin/test sends can safely wake the queue immediately.
      return row.id;
    } catch (error) {
      if (isUniqueViolation(error)) return null;
      throw error;
    }
  }

  async recordInApp(input: {
    eventKey: NotificationEventKey;
    recipientUserId: string;
    reason?: string;
  }, client?: Prisma.TransactionClient): Promise<void> {
    const db: Db = client ?? this.prisma;
    await db.notificationDeliveryLog.create({
      data: {
        eventKey: input.eventKey,
        channel: NotificationChannel.IN_APP,
        provider: 'in_app',
        recipient: input.recipientUserId,
        status: NotificationDeliveryStatus.SENT,
        reason: input.reason ?? null,
      },
    });
  }

  /**
   * Best-effort immediate wake-up. Never waits on Redis: adding the BullMQ job is
   * fire-and-forget and an in-process relay runs as a fallback so transactional
   * outbox rows (registration verification, resets, invitations) are delivered even
   * when the queue broker is unavailable or the repeatable scheduler is not set up.
   */
  async kick(): Promise<void> {
    void this.queue
      .add(
        NOTIFICATION_RELAY_JOB,
        {},
        {
          jobId: `relay:${randomUUID()}`,
          removeOnComplete: true,
          removeOnFail: 100,
          attempts: 1,
        },
      )
      .catch((error) => {
        this.logger.warn(`Could not enqueue the notification relay (${messageOf(error)})`);
      });
    this.scheduleDirectRelay();
  }

  private scheduleDirectRelay(): void {
    if (this.directRelayInFlight) return;
    this.directRelayInFlight = (async () => {
      try {
        await this.expireAuthLinks();
        await this.relay();
      } catch (error) {
        this.logger.warn(`In-process notification relay failed (${messageOf(error)})`);
      } finally {
        this.directRelayInFlight = null;
      }
    })();
  }

  /** Drains due outbox rows. Safe to run concurrently thanks to the claim update. */
  async relay(limit = NOTIFICATION_OUTBOX_BATCH): Promise<{ sent: number; failed: number; retried: number }> {
    const staleBefore = new Date(Date.now() - NOTIFICATION_STALE_CLAIM_MS);
    await this.prisma.notificationOutbox.updateMany({
      where: { status: NotificationOutboxStatus.PROCESSING, processingStartedAt: { lt: staleBefore } },
      data: { status: NotificationOutboxStatus.PENDING, processingStartedAt: null, lastError: 'Delivery attempt timed out' },
    });

    const due = await this.prisma.notificationOutbox.findMany({
      where: { status: NotificationOutboxStatus.PENDING, availableAt: { lte: new Date() } },
      orderBy: { createdAt: 'asc' },
      take: limit,
    });

    let sent = 0;
    let failed = 0;
    let retried = 0;
    for (const row of due) {
      const claim = await this.prisma.notificationOutbox.updateMany({
        where: { id: row.id, status: NotificationOutboxStatus.PENDING, availableAt: { lte: new Date() } },
        data: { status: NotificationOutboxStatus.PROCESSING, processingStartedAt: new Date() },
      });
      if (claim.count !== 1) continue;
      const outcome = await this.deliver(row);
      if (outcome === 'SENT') sent += 1;
      else if (outcome === 'RETRIED') retried += 1;
      else failed += 1;
    }
    return { sent, failed, retried };
  }

  private async deliver(row: {
    id: string;
    eventKey: string;
    userId: string | null;
    recipient: string;
    subject: string;
    body: string;
    payload: Prisma.JsonValue | null;
    attempts: number;
    maxAttempts: number;
  }): Promise<'SENT' | 'FAILED' | 'RETRIED'> {
    const started = Date.now();
    const providerKey = await this.providers.activeKey().catch(() => 'unknown');
    try {
      const html = row.eventKey === 'auth.email_verification'
        ? renderVerificationEmailHtml({
            subject: row.subject,
            body: row.body,
            recipientEmail: row.recipient,
            payload: row.payload,
          })
        : undefined;
      const result = await this.providers.send({
        to: row.recipient,
        subject: row.subject,
        text: row.body,
        ...(html ? { html } : {}),
      });
      await this.prisma.$transaction([
        this.prisma.notificationOutbox.update({
          where: { id: row.id },
          data: {
            status: NotificationOutboxStatus.SENT,
            sentAt: new Date(),
            processingStartedAt: null,
            lastError: null,
            attempts: { increment: 1 },
          },
        }),
        this.prisma.notificationDeliveryLog.create({
          data: {
            outboxId: row.id,
            eventKey: row.eventKey,
            channel: NotificationChannel.EMAIL,
            provider: result.provider,
            recipient: row.recipient,
            status: NotificationDeliveryStatus.SENT,
            durationMs: result.durationMs,
          },
        }),
      ]);
      return 'SENT';
    } catch (error) {
      const failure = error instanceof EmailDeliveryError
        ? error
        : new EmailDeliveryError('EMAIL_DELIVERY_FAILED', messageOf(error), true);
      const attempts = row.attempts + 1;
      const retry = failure.retryable && attempts < row.maxAttempts;
      const backoffMs = Math.min(60_000 * 2 ** Math.max(attempts - 1, 0), 6 * 3600_000);
      const reason = `${failure.code}: ${failure.message}`.slice(0, 500);
      await this.prisma.$transaction([
        this.prisma.notificationOutbox.update({
          where: { id: row.id },
          data: {
            status: retry ? NotificationOutboxStatus.PENDING : NotificationOutboxStatus.FAILED,
            attempts,
            processingStartedAt: null,
            lastError: reason,
            ...(retry ? { availableAt: new Date(Date.now() + backoffMs) } : {}),
          },
        }),
        this.prisma.notificationDeliveryLog.create({
          data: {
            outboxId: row.id,
            eventKey: row.eventKey,
            channel: NotificationChannel.EMAIL,
            provider: providerKey,
            recipient: row.recipient,
            status: NotificationDeliveryStatus.FAILED,
            reason: `${failure.code}${retry ? ' (will retry)' : ' (permanent)'}`.slice(0, 300),
            durationMs: Date.now() - started,
          },
        }),
      ]);
      this.logger.warn(`Email ${row.id} (${row.eventKey}) ${retry ? 'scheduled for retry' : 'failed permanently'}: ${failure.code}`);
      return retry ? 'RETRIED' : 'FAILED';
    }
  }

  async listLogs(query: { eventKey?: string; status?: NotificationDeliveryStatus; page: number; limit: number }) {
    const where: Prisma.NotificationDeliveryLogWhereInput = {
      ...(query.eventKey ? { eventKey: query.eventKey } : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const [items, total] = await Promise.all([
      this.prisma.notificationDeliveryLog.findMany({
        where,
        orderBy: { attemptedAt: 'desc' },
        skip: (query.page - 1) * query.limit,
        take: query.limit,
      }),
      this.prisma.notificationDeliveryLog.count({ where }),
    ]);
    return { items, total, page: query.page, limit: query.limit };
  }

  async expireAuthLinks(now = new Date()): Promise<number> {
    const rows = await this.prisma.notificationOutbox.findMany({
      where: {
        status: NotificationOutboxStatus.PENDING,
        eventKey: { in: ['auth.email_verification', 'auth.password_reset'] },
      },
      select: { id: true, eventKey: true, userId: true, payload: true },
      take: NOTIFICATION_OUTBOX_BATCH * 4,
    });
    let expired = 0;
    for (const row of rows) {
      const authTokenId = row.payload && typeof row.payload === 'object' && !Array.isArray(row.payload)
        ? row.payload.authTokenId
        : null;
      const token = typeof authTokenId === 'string'
        ? await this.prisma.authToken.findUnique({ where: { id: authTokenId }, select: { expiresAt: true, consumedAt: true } })
        : null;
      if (!token) continue;
      if (token && (token.consumedAt || token.expiresAt <= now)) {
        const result = await this.prisma.notificationOutbox.updateMany({
          where: { id: row.id, status: NotificationOutboxStatus.PENDING },
          data: { status: NotificationOutboxStatus.FAILED, lastError: 'Authentication link expired before delivery' },
        });
        expired += result.count;
      }
    }
    return expired;
  }

  /** Removes expired operational history. Called by the maintenance job. */
  async purgeHistory(now = new Date()): Promise<{ logs: number; outbox: number }> {
    const logCutoff = new Date(now.getTime() - 90 * 86_400_000);
    const sentCutoff = new Date(now.getTime() - 30 * 86_400_000);
    const failedCutoff = new Date(now.getTime() - 180 * 86_400_000);
    const [logs, sent, failed] = await Promise.all([
      this.prisma.notificationDeliveryLog.deleteMany({ where: { attemptedAt: { lt: logCutoff } } }),
      this.prisma.notificationOutbox.deleteMany({ where: { status: NotificationOutboxStatus.SENT, sentAt: { lt: sentCutoff } } }),
      this.prisma.notificationOutbox.deleteMany({ where: { status: NotificationOutboxStatus.FAILED, updatedAt: { lt: failedCutoff } } }),
    ]);
    return { logs: logs.count, outbox: sent.count + failed.count };
  }
}

function isUniqueViolation(error: unknown): boolean {
  return error instanceof Prisma.PrismaClientKnownRequestError && error.code === 'P2002';
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message.slice(0, 200) : 'unknown error';
}
