import { Injectable, Logger } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { NotificationsService } from './notifications.service';
import { NotificationDeliveryService } from './notification-delivery.service';
import { formatDate } from './notification.utils';

const EXPIRING_WINDOW_DAYS = 7;
const EXPIRED_LOOKBACK_DAYS = 30;

/**
 * Periodic notification work: notices before a paid period ends, one notice after it
 * ends, and retention cleanup. None of this changes subscription state — billing
 * remains the source of truth — it only informs the workspace owner once per billing
 * period thanks to the dedupe key.
 */
@Injectable()
export class NotificationMaintenanceService {
  private readonly logger = new Logger(NotificationMaintenanceService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly notifications: NotificationsService,
    private readonly delivery: NotificationDeliveryService,
  ) {}

  async run(now = new Date()): Promise<{ expiring: number; expired: number; purged: { logs: number; outbox: number } }> {
    const [expiring, expired] = await Promise.all([this.notifyExpiring(now), this.notifyExpired(now)]);
    const purged = await this.delivery.purgeHistory(now);
    if (expiring || expired) this.logger.log(`Notification maintenance: ${expiring} expiring, ${expired} expired notice(s) queued`);
    return { expiring, expired, purged };
  }

  private async notifyExpiring(now: Date): Promise<number> {
    const soon = new Date(now.getTime() + EXPIRING_WINDOW_DAYS * 86_400_000);
    const rows = await this.prisma.subscription.findMany({
      where: {
        status: { in: ['ACTIVE', 'TRIALING'] },
        cancelAtPeriodEnd: false,
        currentPeriodEnd: { gt: now, lte: soon },
        workspace: { deletedAt: null },
      },
      include: { plan: { select: { name: true } }, workspace: { select: { ownerId: true, name: true } } },
      take: 200,
    });
    let queued = 0;
    for (const row of rows) {
      if (!row.currentPeriodEnd) continue;
      await this.prisma.$transaction(async (tx) => {
        await this.notifications.emit({
          event: 'subscription.expiring',
          workspaceId: row.workspaceId,
          recipients: [{ userId: row.workspace.ownerId }],
          variables: { plan_name: row.plan.name, expiry_date: formatDate(row.currentPeriodEnd) },
          actionUrl: '/billing',
          dedupeKey: `subscription.expiring:${row.id}:${row.currentPeriodEnd!.toISOString()}`,
          payload: { subscriptionId: row.id },
          tx,
        });
      });
      queued += 1;
    }
    return queued;
  }

  private async notifyExpired(now: Date): Promise<number> {
    const lookback = new Date(now.getTime() - EXPIRED_LOOKBACK_DAYS * 86_400_000);
    const rows = await this.prisma.subscription.findMany({
      where: {
        status: { in: ['ACTIVE', 'TRIALING', 'PAST_DUE'] },
        currentPeriodEnd: { lte: now, gte: lookback },
        workspace: { deletedAt: null },
      },
      include: { plan: { select: { name: true } }, workspace: { select: { ownerId: true } } },
      take: 200,
    });
    let queued = 0;
    for (const row of rows) {
      if (!row.currentPeriodEnd) continue;
      const cancelled = row.cancelAtPeriodEnd;
      await this.prisma.$transaction(async (tx) => {
        await this.notifications.emit({
          event: cancelled ? 'subscription.cancelled' : 'subscription.expired',
          workspaceId: row.workspaceId,
          recipients: [{ userId: row.workspace.ownerId }],
          variables: { plan_name: row.plan.name, expiry_date: formatDate(row.currentPeriodEnd) },
          actionUrl: '/billing',
          dedupeKey: `subscription.${cancelled ? 'cancelled' : 'expired'}:${row.id}:${row.currentPeriodEnd!.toISOString()}`,
          payload: { subscriptionId: row.id },
          tx,
        });
      });
      queued += 1;
    }
    return queued;
  }
}
