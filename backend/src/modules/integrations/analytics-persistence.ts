import { Logger } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import {
  canonicalMetricId,
  resolveMetricDefinition,
  type MetricAvailability,
} from '../analytics/metric-registry';
import type { MetricSourceMetadata } from '../analytics/metric-normalizer';
import { IntegrationError } from './integrations.types';

/**
 * Shared persistence for account metric syncs.
 *
 * One place writes:
 *  - `AnalyticsMetric` — the canonical definition (created/updated from the
 *    registry, never from a provider payload),
 *  - `AnalyticsSnapshot` — one value per account per metric per range, with
 *    source metadata and aggregation level,
 *  - `AccountMetricCapability` — "this account demonstrably reports this" and
 *    explicit unavailable reasons,
 * plus the `SyncJob` bookkeeping and the account's `lastSyncedAt`.
 *
 * Aliases (`audienceGrowth`) resolve to one canonical metric row so a sync that
 * emits both ids cannot double-store the same value. Metrics the sync reports as
 * unsupported are persisted as UNAVAILABLE capabilities, not as zero snapshots.
 * A persistence failure marks the job FAILED and raises a safe UPSTREAM_ERROR.
 */
export interface PersistableRange {
  since: Date;
  until: Date;
}

export interface PersistableMetric {
  key: string;
  value: number;
  dimensions?: Record<string, string | number>;
}

export interface PersistOptions {
  /** SyncJob.jobType, e.g. `meta.insights` / `social.insights`. */
  jobType: string;
  labelFor?: (key: string) => string;
  aggregationFor?: (key: string) => string;
  /** Provider-aware redaction for anything that could reach a log. */
  redact: (message: string) => string;
  loggerLabel: string;
  /** Source metadata copied onto every snapshot written by this sync. */
  source?: MetricSourceMetadata;
  /** account (default) | content | platform | workspace. */
  aggregationLevel?: string;
  /** Provider-reported unavailable metrics, persisted as capabilities. */
  unsupported?: Array<{ key: string; reason: string }>;
}

const PRISMA_AVAILABILITY: Record<MetricAvailability, 'AVAILABLE' | 'CONDITIONAL' | 'DERIVED' | 'UNAVAILABLE'> = {
  available: 'AVAILABLE',
  conditional: 'CONDITIONAL',
  derived: 'DERIVED',
  unavailable: 'UNAVAILABLE',
};

export async function persistAccountMetrics(
  prisma: PrismaService,
  account: { id: string; workspaceId: string; providerId: string },
  range: PersistableRange,
  metrics: PersistableMetric[],
  options: PersistOptions,
): Promise<void> {
  if (!metrics.length && !(options.unsupported?.length)) return;
  const logger = new Logger(options.loggerLabel);
  const job = await prisma.syncJob.create({
    data: {
      workspaceId: account.workspaceId,
      accountId: account.id,
      jobType: options.jobType,
      status: 'RUNNING',
      startedAt: new Date(),
    },
  });
  await prisma.connectedAccount
    .update({ where: { id: account.id }, data: { lastSyncStatus: 'RUNNING' } })
    .catch(() => undefined);
  try {
    const observed = new Set<string>();
    for (const metric of metrics) {
      const definition = resolveMetricDefinition(metric.key);
      const key = definition.canonicalId;
      observed.add(key);
      const row = await upsertMetricDefinition(prisma, definition, options);
      await prisma.analyticsSnapshot.upsert({
        where: {
          workspaceId_accountId_metricId_periodStart_periodEnd: {
            workspaceId: account.workspaceId,
            accountId: account.id,
            metricId: row.id,
            periodStart: range.since,
            periodEnd: range.until,
          },
        },
        update: {
          value: metric.value,
          dimensions: metric.dimensions ?? undefined,
          collectedAt: new Date(),
          aggregationLevel: options.aggregationLevel ?? 'account',
          source: (options.source ?? undefined) as Prisma.InputJsonValue | undefined,
        },
        create: {
          workspaceId: account.workspaceId,
          accountId: account.id,
          metricId: row.id,
          periodStart: range.since,
          periodEnd: range.until,
          value: metric.value,
          dimensions: metric.dimensions ?? undefined,
          aggregationLevel: options.aggregationLevel ?? 'account',
          source: (options.source ?? undefined) as Prisma.InputJsonValue | undefined,
        },
      });
      await upsertCapability(prisma, account, row.id, 'AVAILABLE', null, new Date());
    }

    // Record provider-reported gaps. This never creates a zero-valued snapshot.
    for (const entry of options.unsupported ?? []) {
      const definition = resolveMetricDefinition(entry.key);
      if (observed.has(definition.canonicalId)) continue;
      observed.add(definition.canonicalId);
      const row = await upsertMetricDefinition(prisma, definition, options);
      await upsertCapability(
        prisma,
        account,
        row.id,
        definition.availability === 'derived' ? 'DERIVED' : 'UNAVAILABLE',
        entry.reason,
        null,
      );
    }

    await prisma.syncJob.update({
      where: { id: job.id },
      data: { status: 'SUCCEEDED', completedAt: new Date() },
    });
    await prisma.connectedAccount.update({
      where: { id: account.id },
      data: { lastSyncedAt: new Date(), lastSyncStatus: 'SUCCEEDED', lastSyncError: null },
    });
  } catch (error) {
    const message = error instanceof Error ? options.redact(error.message) : 'unknown error';
    logger.warn(`metric persistence failed for account ${account.id}: ${message}`);
    await prisma.syncJob.update({
      where: { id: job.id },
      data: { status: 'FAILED', completedAt: new Date(), errorCode: 'PERSIST_FAILED', safeError: message },
    });
    await prisma.connectedAccount
      .update({ where: { id: account.id }, data: { lastSyncStatus: 'FAILED', lastSyncError: message } })
      .catch(() => undefined);
    throw new IntegrationError('UPSTREAM_ERROR', 'Metrics could not be saved. Please try again.', 502);
  }
}

interface MetricDefinitionRow {
  id: string;
}

async function upsertMetricDefinition(
  prisma: PrismaService,
  definition: ReturnType<typeof resolveMetricDefinition>,
  options: PersistOptions,
): Promise<MetricDefinitionRow> {
  const data = {
    name: definition.displayName,
    description: definition.description,
    category: definition.category,
    dataType: definition.dataType,
    unit: definition.unit,
    aggregation: definition.aggregation,
    platforms: definition.platforms,
    supportedAccountTypes: definition.supportedAccountTypes,
    availability: PRISMA_AVAILABILITY[definition.availability],
    visualizationType: definition.visualization,
    comparisonSupport: definition.comparisonSupport,
    isCommon: definition.scope === 'common',
    formula: definition.formula ?? null,
  };
  return prisma.analyticsMetric.upsert({
    where: { key: definition.canonicalId },
    update: data,
    create: { key: definition.canonicalId, ...data },
  });
}

async function upsertCapability(
  prisma: PrismaService,
  account: { id: string; workspaceId: string; providerId: string },
  metricId: string,
  availability: 'AVAILABLE' | 'CONDITIONAL' | 'DERIVED' | 'UNAVAILABLE',
  reason: string | null,
  lastObservedAt: Date | null,
): Promise<void> {
  await prisma.accountMetricCapability.upsert({
    where: {
      workspaceId_providerId_metricId_accountId: {
        workspaceId: account.workspaceId,
        providerId: account.providerId,
        metricId,
        accountId: account.id,
      },
    },
    update: { availability, reason, lastObservedAt },
    create: {
      workspaceId: account.workspaceId,
      providerId: account.providerId,
      metricId,
      accountId: account.id,
      availability,
      reason,
      lastObservedAt,
    },
  });
}
