import { InjectQueue } from '@nestjs/bullmq';
import { Injectable, Optional } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Queue } from 'bullmq';
import { PrismaService } from '../database/prisma.service';
import { RedisClientService } from '../infrastructure/redis/redis-client.service';
import { TenantAccessService } from '../modules/permissions/tenant-access.service';
import { EmailProviderRegistry } from '../modules/notifications/email/email-provider.registry';
import { NOTIFICATION_QUEUE } from '../modules/notifications/notifications.constants';
import { PaymentGatewaysService } from '../modules/payments/payment-gateways.service';
import { IntegrationsService } from '../modules/integrations/integrations.service';
import { SOCIAL_PROVIDER_KEYS } from '../modules/integrations/integrations.types';

type DependencyStatus = 'ok' | 'unavailable';
export type ComponentStatus = 'ok' | 'degraded' | 'unavailable';

export interface ProbeResult {
  status: ComponentStatus;
  latencyMs: number;
}

export interface QueueHealth {
  status: ComponentStatus;
  counts: {
    waiting: number;
    active: number;
    delayed: number;
    failed: number;
    completed: number;
  } | null;
}

const PROBE_TIMEOUT_MS = 2500;
const STALE_SYNC_QUEUE_MS = 15 * 60_000;
const STALE_SYNC_RUNNING_MS = 30 * 60_000;

@Injectable()
export class HealthService {
  constructor(
    private readonly config: ConfigService,
    private readonly prisma: PrismaService,
    private readonly redis: RedisClientService,
    @Optional() private readonly emails?: EmailProviderRegistry,
    @Optional() private readonly paymentGateways?: PaymentGatewaysService,
    @Optional() private readonly integrations?: IntegrationsService,
    @Optional() private readonly access?: TenantAccessService,
    @Optional() @InjectQueue(NOTIFICATION_QUEUE) private readonly notificationQueue?: Queue,
    @Optional() @InjectQueue('reports') private readonly reportsQueue?: Queue,
    @Optional() @InjectQueue('website-events') private readonly websiteEventsQueue?: Queue,
  ) {}

  async getStatus() {
    const [database, redis] = await Promise.all([
      this.check(() => this.prisma.$queryRaw`SELECT 1`),
      this.check(() => this.redis.ping()),
    ]);
    return {
      status: database === 'ok' && redis === 'ok' ? 'ok' : 'degraded',
      version: this.config.getOrThrow<string>('APP_VERSION'),
      dependencies: { database, redis },
    };
  }

  /**
   * Comprehensive, administrator-only health report. Every dependency probe is
   * independently time-boxed and only safe labels/counts are returned — never
   * credentials, connection strings, provider tokens or raw exception messages.
   */
  async getAdminStatus(actor: { userId: string }) {
    if (this.access) {
      await this.access.requireAdminPermission(actor, 'admin.dashboard.view');
    }

    const [database, redis, queues, email, payments, integrations, backgroundSync] = await Promise.all([
      this.probeDependency(() => this.prisma.$queryRaw`SELECT 1`),
      this.probeDependency(() => this.redis.ping()),
      this.getQueueHealth(),
      this.getEmailHealth(),
      this.getPaymentHealth(),
      this.getIntegrationHealth(),
      this.getBackgroundSyncHealth(),
    ]);

    let version = 'unknown';
    try {
      version = this.config.getOrThrow<string>('APP_VERSION');
    } catch {
      // Keep the health report available even if configuration is incomplete.
    }

    const components: ComponentStatus[] = [
      'ok',
      database.status,
      redis.status,
      queues.status,
      email.status,
      payments.status,
      integrations.status,
      backgroundSync.status,
    ];

    return {
      status: components.every((status) => status === 'ok') ? 'ok' : 'degraded',
      version,
      checkedAt: new Date().toISOString(),
      api: {
        status: 'ok' as const,
        uptimeSeconds: Math.round(process.uptime()),
      },
      dependencies: {
        database,
        redis,
      },
      queues,
      email,
      payments,
      integrations,
      backgroundSync,
    };
  }

  private async getQueueHealth() {
    const [notifications, reports, websiteEvents] = await Promise.all([
      this.inspectQueue(this.notificationQueue),
      this.inspectQueue(this.reportsQueue),
      this.inspectQueue(this.websiteEventsQueue),
    ]);
    const items = { notifications, reports, websiteEvents };
    const statuses = Object.values(items).map((item) => item.status);
    const status: ComponentStatus = statuses.every((value) => value === 'ok')
      ? 'ok'
      : statuses.some((value) => value === 'unavailable')
        ? 'unavailable'
        : 'degraded';
    return { status, items };
  }

  private async inspectQueue(queue: Queue | undefined): Promise<QueueHealth> {
    if (!queue) return { status: 'unavailable', counts: null };
    try {
      const raw = await this.withTimeout(
        () => queue.getJobCounts('waiting', 'active', 'delayed', 'failed', 'completed'),
        PROBE_TIMEOUT_MS,
      );
      const counts = {
        waiting: Number(raw.waiting ?? 0),
        active: Number(raw.active ?? 0),
        delayed: Number(raw.delayed ?? 0),
        failed: Number(raw.failed ?? 0),
        completed: Number(raw.completed ?? 0),
      };
      // A large waiting/delayed backlog signals workers are not keeping up. Historical
      // failed/completed counters are retained for monitoring but do not flap health.
      const status: ComponentStatus = counts.waiting + counts.delayed > 100 ? 'degraded' : 'ok';
      return { status, counts };
    } catch {
      return { status: 'unavailable', counts: null };
    }
  }

  private async getEmailHealth() {
    if (!this.emails) {
      return {
        status: 'unavailable' as ComponentStatus,
        provider: null,
        name: null,
        configured: false,
        implemented: false,
        missing: [] as string[],
        providers: [] as Array<{ key: string; name: string; configured: boolean; implemented: boolean }>,
      };
    }
    try {
      const active = await this.withTimeout(() => this.emails!.activeStatus(), PROBE_TIMEOUT_MS);
      return {
        status: (active.configured && active.implemented ? 'ok' : 'degraded') as ComponentStatus,
        provider: active.key,
        name: active.name,
        configured: active.configured,
        implemented: active.implemented,
        missing: active.missing.slice(0, 20),
        providers: this.emails.statuses().map((provider) => ({
          key: provider.key,
          name: provider.name,
          configured: provider.configured,
          implemented: provider.implemented,
        })),
      };
    } catch {
      return {
        status: 'unavailable' as ComponentStatus,
        provider: null,
        name: null,
        configured: false,
        implemented: false,
        missing: [] as string[],
        providers: [] as Array<{ key: string; name: string; configured: boolean; implemented: boolean }>,
      };
    }
  }

  private async getPaymentHealth() {
    if (!this.paymentGateways) {
      return { status: 'unavailable' as ComponentStatus, activeCount: 0, gateways: [] };
    }
    try {
      const gateways = await this.withTimeout(() => this.paymentGateways!.list(), PROBE_TIMEOUT_MS);
      const safeGateways = gateways.map((gateway) => ({
        provider: gateway.provider,
        displayName: gateway.displayName,
        status: gateway.status,
        configured: gateway.missing.length === 0,
        missing: gateway.missing.slice(0, 20),
        lastTestedAt: gateway.lastTestedAt,
      }));
      const activeCount = safeGateways.filter(
        (gateway) => gateway.status === 'ACTIVE' && gateway.configured,
      ).length;
      return {
        status: (activeCount > 0 ? 'ok' : 'degraded') as ComponentStatus,
        activeCount,
        gateways: safeGateways,
      };
    } catch {
      return { status: 'unavailable' as ComponentStatus, activeCount: 0, gateways: [] };
    }
  }

  private async getIntegrationHealth() {
    if (!this.integrations) {
      return {
        status: 'unavailable' as ComponentStatus,
        configuredProducts: 0,
        totalProducts: 0,
        products: [],
        totals: { connected: 0, needsReauth: 0, error: 0, pending: 0 },
      };
    }
    try {
      const products = this.integrations.availableProducts().map((product) => ({
        product: product.product,
        label: product.label,
        configured: product.configured,
      }));
      const [providers, groups] = await this.withTimeout(
        () =>
          Promise.all([
            this.prisma.integrationProvider.findMany({ select: { id: true, key: true } }),
            this.prisma.connectedAccount.groupBy({
              by: ['providerId', 'status'],
              where: { deletedAt: null },
              _count: { _all: true },
            }),
          ]),
        PROBE_TIMEOUT_MS,
      );
      const providerKeys = new Map(providers.map((provider) => [provider.id, provider.key]));
      const accounts = new Map<string, { connected: number; needsReauth: number; error: number; pending: number }>();
      for (const product of products) {
        accounts.set(product.product, { connected: 0, needsReauth: 0, error: 0, pending: 0 });
      }
      const accountKey = (key: string) => {
        const entry = accounts.get(key);
        if (entry) return entry;
        const created = { connected: 0, needsReauth: 0, error: 0, pending: 0 };
        accounts.set(key, created);
        return created;
      };
      for (const group of groups) {
        const key = providerKeys.get(group.providerId);
        if (!key) continue;
        // Ignore providers that are not social products handled by IntegrationsService.
        if (!Object.prototype.hasOwnProperty.call(SOCIAL_PROVIDER_KEYS, key)) continue;
        const entry = accountKey(key);
        const count = Number(group._count?._all ?? 0);
        if (group.status === 'CONNECTED') entry.connected += count;
        else if (group.status === 'NEEDS_REAUTH') entry.needsReauth += count;
        else if (group.status === 'ERROR') entry.error += count;
        else entry.pending += count;
      }
      const enrichedProducts = products.map((product) => ({
        ...product,
        accounts: accounts.get(product.product) ?? { connected: 0, needsReauth: 0, error: 0, pending: 0 },
      }));
      const totals = [...accounts.values()].reduce(
        (sum, entry) => ({
          connected: sum.connected + entry.connected,
          needsReauth: sum.needsReauth + entry.needsReauth,
          error: sum.error + entry.error,
          pending: sum.pending + entry.pending,
        }),
        { connected: 0, needsReauth: 0, error: 0, pending: 0 },
      );
      const configuredProducts = products.filter((product) => product.configured).length;
      return {
        status: (configuredProducts > 0 ? 'ok' : 'degraded') as ComponentStatus,
        configuredProducts,
        totalProducts: products.length,
        products: enrichedProducts,
        totals,
      };
    } catch {
      return {
        status: 'unavailable' as ComponentStatus,
        configuredProducts: 0,
        totalProducts: 0,
        products: [],
        totals: { connected: 0, needsReauth: 0, error: 0, pending: 0 },
      };
    }
  }

  private async getBackgroundSyncHealth() {
    try {
      const [groups, oldestQueued, oldestRunning, latestCompleted, latestSync, failedAccounts] =
        await this.withTimeout(
          () =>
            Promise.all([
              this.prisma.syncJob.groupBy({ by: ['status'], _count: { _all: true } }),
              this.prisma.syncJob.findFirst({
                where: { status: 'QUEUED' },
                orderBy: { scheduledAt: 'asc' },
                select: { scheduledAt: true },
              }),
              this.prisma.syncJob.findFirst({
                where: { status: 'RUNNING' },
                orderBy: { startedAt: 'asc' },
                select: { startedAt: true },
              }),
              this.prisma.syncJob.findFirst({
                where: { status: 'SUCCEEDED' },
                orderBy: { completedAt: 'desc' },
                select: { completedAt: true },
              }),
              this.prisma.connectedAccount.aggregate({
                where: { deletedAt: null },
                _max: { lastSyncedAt: true },
              }),
              this.prisma.connectedAccount.count({
                where: { deletedAt: null, lastSyncStatus: 'FAILED' },
              }),
            ]),
          PROBE_TIMEOUT_MS,
        );

      const counts = { queued: 0, running: 0, succeeded: 0, failed: 0, canceled: 0 };
      for (const group of groups) {
        const count = Number(group._count?._all ?? 0);
        if (group.status === 'QUEUED') counts.queued += count;
        else if (group.status === 'RUNNING') counts.running += count;
        else if (group.status === 'SUCCEEDED') counts.succeeded += count;
        else if (group.status === 'FAILED') counts.failed += count;
        else if (group.status === 'CANCELED') counts.canceled += count;
      }
      const now = Date.now();
      const staleQueued = Boolean(
        oldestQueued?.scheduledAt && now - oldestQueued.scheduledAt.getTime() > STALE_SYNC_QUEUE_MS,
      );
      const staleRunning = Boolean(
        oldestRunning?.startedAt && now - oldestRunning.startedAt.getTime() > STALE_SYNC_RUNNING_MS,
      );
      const stale = staleQueued || staleRunning;
      return {
        status: (stale ? 'degraded' : 'ok') as ComponentStatus,
        counts,
        stale,
        oldestPendingAt: oldestQueued?.scheduledAt ?? null,
        oldestRunningAt: oldestRunning?.startedAt ?? null,
        lastCompletedAt: latestCompleted?.completedAt ?? null,
        lastSyncedAt: latestSync._max?.lastSyncedAt ?? null,
        failedAccounts,
      };
    } catch {
      return {
        status: 'unavailable' as ComponentStatus,
        counts: { queued: 0, running: 0, succeeded: 0, failed: 0, canceled: 0 },
        stale: false,
        oldestPendingAt: null,
        oldestRunningAt: null,
        lastCompletedAt: null,
        lastSyncedAt: null,
        failedAccounts: 0,
      };
    }
  }

  private async probeDependency(operation: () => Promise<unknown>): Promise<ProbeResult> {
    const startedAt = Date.now();
    try {
      await this.withTimeout(operation, 1500);
      return { status: 'ok', latencyMs: Date.now() - startedAt };
    } catch {
      return { status: 'unavailable', latencyMs: Date.now() - startedAt };
    }
  }

  private async check(operation: () => Promise<unknown>): Promise<DependencyStatus> {
    try {
      await this.withTimeout(operation, 1500);
      return 'ok';
    } catch {
      return 'unavailable';
    }
  }

  private async withTimeout<T>(operation: () => Promise<T>, timeoutMs: number): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    const timeout = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new Error('Health check timed out')), timeoutMs);
    });
    try {
      return await Promise.race([operation(), timeout]);
    } finally {
      if (timer) clearTimeout(timer);
    }
  }
}
