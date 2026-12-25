import { BadRequestException, Injectable, Optional } from '@nestjs/common';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { RedisClientService } from '../../infrastructure/redis/redis-client.service';
import {
  aggregateEngagementRate,
  aggregateMetric,
  buildTimeSeries,
  comparePeriods,
  comparePlatforms,
  deriveFollowerGrowth,
  type AggregationResult,
  type ExpectedAccount,
  type MetricObservationLike,
  type TimeSeriesInterval,
} from './analytics-aggregation';
import { formatMetricValue } from './metric-format';
import {
  canonicalMetricId,
  COMMON_METRIC_IDS,
  isRegisteredMetric,
  METRIC_DEFINITIONS,
  METRIC_PLATFORMS,
  METRIC_PLATFORM_LABELS,
  metricCatalog,
  metricIdsForPlatform,
  metricSupportsPlatform,
  resolveMetricCapabilities,
  resolveMetricDefinition,
  type MetricPlatform,
} from './metric-registry';

const MAX_RANGE_DAYS = 366;
const MAX_ACCOUNTS = 100;
const MAX_METRICS = 40;

export interface AnalyticsRange {
  from: Date;
  to: Date;
}

export interface AccountRow extends ExpectedAccount {
  providerKey: string;
  providerAccountId: string;
  status: string;
  displayName: string;
}

function isMetricPlatform(value: string): value is MetricPlatform {
  return (METRIC_PLATFORMS as readonly string[]).includes(value);
}

function parseDate(value: string | undefined, fallback: Date): Date {
  if (!value) return fallback;
  const parsed = new Date(value);
  if (Number.isNaN(parsed.getTime())) throw new BadRequestException('Invalid date range');
  return parsed;
}

/**
 * Resolve the requested range. Defaults to the last 30 days; a date-only
 * `until` includes the whole day. The cap keeps one request from scanning an
 * unbounded history.
 */
export function resolveAnalyticsRange(since?: string, until?: string): AnalyticsRange {
  const now = new Date();
  let to = parseDate(until, now);
  if (until && /^\d{4}-\d{2}-\d{2}$/.test(until.trim())) {
    to = new Date(to.getTime() + 86_400_000 - 1);
  }
  const from = parseDate(since, new Date(to.getTime() - 30 * 86_400_000));
  if (from > to) throw new BadRequestException('The range start must be before its end');
  const days = (to.getTime() - from.getTime()) / 86_400_000;
  if (days > MAX_RANGE_DAYS) {
    throw new BadRequestException(`Analytics ranges are limited to ${MAX_RANGE_DAYS} days`);
  }
  return { from, to };
}

function endOfDay(date: Date): Date {
  return new Date(date.getTime());
}

function parseAccountIds(raw?: string): string[] | undefined {
  if (!raw) return undefined;
  const ids = [...new Set(raw.split(',').map((id) => id.trim()).filter(Boolean))];
  if (ids.length > MAX_ACCOUNTS) throw new BadRequestException(`Select at most ${MAX_ACCOUNTS} accounts`);
  return ids.length ? ids : undefined;
}

function parseMetricIds(raw?: string): string[] {
  if (!raw) return [...COMMON_METRIC_IDS];
  const ids = [...new Set(raw.split(',').map((id) => canonicalMetricId(id.trim())).filter(Boolean))];
  if (ids.length > MAX_METRICS) throw new BadRequestException(`Request at most ${MAX_METRICS} metrics`);
  return ids.length ? ids : [...COMMON_METRIC_IDS];
}

function parsePlatforms(raw?: string): MetricPlatform[] | undefined {
  if (!raw) return undefined;
  const values = [...new Set(raw.split(',').map((value) => value.trim()).filter(Boolean))];
  if (values.some((value) => !isMetricPlatform(value))) throw new BadRequestException('platforms contains an unsupported platform');
  return values as MetricPlatform[];
}

function parseInterval(raw?: string): TimeSeriesInterval {
  if (raw === 'daily' || raw === 'weekly' || raw === 'monthly') return raw;
  if (raw === undefined || raw === '') return 'daily';
  throw new BadRequestException('interval must be daily, weekly or monthly');
}

@Injectable()
export class AnalyticsService {
  constructor(private readonly prisma: PrismaService, @Optional() private readonly redis?: RedisClientService) {}

  async dashboardOverview(workspaceId: string, query: { since?: string; until?: string; accountIds?: string; platforms?: string }) {
    const cacheKey = this.dashboardCacheKey(workspaceId, query);
    if (this.redis) {
      try {
        const cached = await this.redis.getJson<Record<string, unknown>>(cacheKey);
        if (cached) return cached;
      } catch { /* Cache failure falls through to the tenant-scoped database read. */ }
    }
    const range = resolveAnalyticsRange(query.since, query.until);
    const duration = range.to.getTime() - range.from.getTime();
    const previous = {
      since: new Date(range.from.getTime() - duration).toISOString(),
      until: new Date(range.from.getTime() - 1).toISOString(),
    };
    const [current, prior, catalog, latest] = await Promise.all([
      this.summary(workspaceId, { ...query, metrics: COMMON_METRIC_IDS.join(',') }),
      this.summary(workspaceId, { ...previous, accountIds: query.accountIds, platforms: query.platforms, metrics: COMMON_METRIC_IDS.join(',') }),
      this.catalog(workspaceId),
      this.prisma.analyticsSnapshot.aggregate({ where: { workspaceId, ...(query.accountIds ? { accountId: { in: parseAccountIds(query.accountIds) } } : {}) }, _max: { collectedAt: true } }),
    ]);
    const result = {
      workspaceId,
      range: current.range,
      generatedAt: new Date().toISOString(),
      freshness: { lastCollectedAt: latest._max.collectedAt?.toISOString() ?? null },
      availableMetrics: [...catalog.catalog.common, ...catalog.catalog.platformSpecific].filter((item) => catalog.accounts.some((account) => account.capabilities.some((capability) => capability.metricId === item.id && capability.availability !== 'unavailable'))),
      accounts: catalog.accounts,
      partial: Object.values(current.metrics).some((metric) => metric.available && !metric.complete),
      metrics: Object.fromEntries(Object.entries(current.metrics).map(([key, value]) => [key, { ...value, previous: prior.metrics[key]?.value ?? null, changePct: value.value == null || prior.metrics[key]?.value == null || prior.metrics[key].value === 0 ? null : ((value.value - prior.metrics[key].value) / Math.abs(prior.metrics[key].value)) * 100 }])),
    };
    if (this.redis) {
      try { await this.redis.setJson(cacheKey, result, 20); } catch { /* Redis is an optimization, never a dashboard dependency. */ }
    }
    return result;
  }

  private dashboardCacheKey(workspaceId: string, query: { since?: string; until?: string; accountIds?: string; platforms?: string }): string {
    const filters = JSON.stringify({ since: query.since ?? '', until: query.until ?? '', accountIds: query.accountIds ?? '', platforms: query.platforms ?? '' });
    const digest = createHash('sha256').update(filters).digest('hex').slice(0, 24);
    return `analytics:dashboard:v1:${workspaceId}:${digest}`;
  }

  /** Metric definitions + per-account capabilities for a workspace. */
  async catalog(workspaceId: string) {
    const accounts = await this.loadAccounts(workspaceId);
    const capabilities = await this.prisma.accountMetricCapability.findMany({
      where: { workspaceId },
      select: {
        accountId: true,
        availability: true,
        reason: true,
        lastObservedAt: true,
        metric: { select: { key: true } },
      },
    });
    const byAccount = new Map<
      string,
      { demonstrated: Set<string>; unavailable: Array<{ key: string; reason: string }>; observedAt: Map<string, Date> }
    >();
    for (const capability of capabilities) {
      const entry = byAccount.get(capability.accountId) ?? {
        demonstrated: new Set<string>(),
        unavailable: [],
        observedAt: new Map<string, Date>(),
      };
      const key = canonicalMetricId(capability.metric.key);
      if (capability.availability === 'UNAVAILABLE') {
        entry.unavailable.push({ key, reason: capability.reason ?? 'Reported unavailable by the provider' });
      } else {
        entry.demonstrated.add(key);
      }
      if (capability.lastObservedAt) entry.observedAt.set(key, capability.lastObservedAt);
      byAccount.set(capability.accountId, entry);
    }

    return {
      workspaceId,
      generatedAt: new Date().toISOString(),
      catalog: metricCatalog(),
      accounts: accounts.map((account) => {
        const state = byAccount.get(account.id);
        const capabilityRows = resolveMetricCapabilities({
          platform: account.platform,
          accountType: account.accountType,
          demonstrated: state?.demonstrated,
          unavailable: state?.unavailable,
        });
        return {
          ...account,
          platformLabel: METRIC_PLATFORM_LABELS[account.platform],
          capabilities: capabilityRows.map((capability) => ({
            metricId: capability.metricId,
            displayName: capability.definition.displayName,
            category: capability.definition.category,
            scope: capability.definition.scope,
            availability: capability.availability,
            demonstrated: capability.demonstrated,
            reason: capability.reason,
            unit: capability.definition.unit,
            visualization: capability.definition.visualization,
            comparisonSupport: capability.definition.comparisonSupport,
            lastObservedAt: state?.observedAt.get(capability.metricId)?.toISOString() ?? null,
          })),
        };
      }),
    };
  }

  /**
   * Totals for the common metrics (or an explicit `metrics` list). A metric
   * with no supporting account or no observation returns `value: null` and
   * `available: false`; it is never reported as zero.
   */
  async summary(
    workspaceId: string,
    query: { since?: string; until?: string; metrics?: string; accountIds?: string; platforms?: string },
  ) {
    const range = resolveAnalyticsRange(query.since, query.until);
    const accountIds = parseAccountIds(query.accountIds);
    const platforms = parsePlatforms(query.platforms);
    const accounts = (await this.loadAccounts(workspaceId)).filter(
      (account) => (!accountIds || accountIds.includes(account.id)) && (!platforms || platforms.includes(account.platform)),
    );
    const metricIds = parseMetricIds(query.metrics).map(canonicalMetricId);
    const observations = await this.loadObservations(workspaceId, accounts, range);

    const results = metricIds.map((metricId) => {
      const definition = resolveMetricDefinition(metricId);
      const supporting = accounts.filter((account) => metricSupportsPlatform(definition.canonicalId, account.platform, account.accountType));
      if (!supporting.length) {
        return {
          ...this.emptyAggregation(metricId, range, definition),
          displayValue: null,
          note: definition.registered
            ? 'No connected account supports this metric.'
            : 'This metric is not registered; values are kept source-specific and are not aggregated.',
        };
      }

      let result: AggregationResult;
      if (metricId === 'engagementRate') {
        result = aggregateEngagementRate({ observations, accounts: supporting, range });
      } else if (metricId === 'followerGrowth' && !observations.some((row) => row.metric === 'followerGrowth')) {
        result = deriveFollowerGrowth({ observations, accounts: supporting, range });
      } else {
        result = aggregateMetric({ metric: metricId, observations, accounts: supporting, range });
      }

      return {
        ...result,
        displayValue: formatMetricValue(result.value, definition),
        ...(definition.registered ? {} : { note: 'Source-specific metric; not part of the common catalog.' }),
      };
    });

    return {
      workspaceId,
      generatedAt: new Date().toISOString(),
      range: { from: range.from.toISOString(), to: range.to.toISOString() },
      accountIds: accounts.map((account) => account.id),
      metrics: Object.fromEntries(results.map((result) => [result.metric, result])),
      order: metricIds,
    };
  }

  /** Time-series buckets; empty buckets are `null`, not zero. */
  async timeSeries(
    workspaceId: string,
    query: { metric?: string; since?: string; until?: string; interval?: string; accountIds?: string; platforms?: string },
  ) {
    if (!query.metric) throw new BadRequestException('A metric is required');
    const metricId = canonicalMetricId(query.metric);
    if (!isRegisteredMetric(metricId)) {
      throw new BadRequestException('This metric is not registered for time-series aggregation');
    }
    const range = resolveAnalyticsRange(query.since, query.until);
    const accountIds = parseAccountIds(query.accountIds);
    const platforms = parsePlatforms(query.platforms);
    const accounts = (await this.loadAccounts(workspaceId)).filter(
      (account) =>
        (!accountIds || accountIds.includes(account.id)) &&
        (!platforms || platforms.includes(account.platform)) &&
        metricSupportsPlatform(metricId, account.platform, account.accountType),
    );
    const observations = await this.loadObservations(workspaceId, accounts, range);
    const interval = parseInterval(query.interval);
    const result = buildTimeSeries({ metric: metricId, observations, accounts, range, interval });
    return {
      workspaceId,
      generatedAt: new Date().toISOString(),
      range: { from: range.from.toISOString(), to: range.to.toISOString() },
      accountIds: accounts.map((account) => account.id),
      ...result,
    };
  }

  /** Cross-platform comparison. Platform-specific metrics return `comparable: false`. */
  async compare(
    workspaceId: string,
    query: { metric?: string; since?: string; until?: string; accountIds?: string; platforms?: string },
  ) {
    if (!query.metric) throw new BadRequestException('A metric is required');
    const metricId = canonicalMetricId(query.metric);
    if (!isRegisteredMetric(metricId)) {
      throw new BadRequestException('This metric is not registered for comparison');
    }
    const range = resolveAnalyticsRange(query.since, query.until);
    const accountIds = parseAccountIds(query.accountIds);
    const platforms = parsePlatforms(query.platforms);
    const accounts = (await this.loadAccounts(workspaceId)).filter(
      (account) =>
        (!accountIds || accountIds.includes(account.id)) &&
        (!platforms || platforms.includes(account.platform)) &&
        metricSupportsPlatform(metricId, account.platform, account.accountType),
    );
    const observations = await this.loadObservations(workspaceId, accounts, range);
    return {
      workspaceId,
      generatedAt: new Date().toISOString(),
      range: { from: range.from.toISOString(), to: range.to.toISOString() },
      ...comparePlatforms({ metric: metricId, observations, accounts, range }),
    };
  }

  async audience(workspaceId: string, query: { since?: string; until?: string; accountIds?: string; platforms?: string }) {
    const [summary, catalog] = await Promise.all([
      this.summary(workspaceId, { ...query, metrics: 'followers,audienceGrowth,audienceDemographics' }),
      this.catalog(workspaceId),
    ]);
    return { ...summary, accounts: catalog.accounts, empty: Object.values(summary.metrics).every((metric) => !metric.available), partial: Object.values(summary.metrics).some((metric) => metric.available && !metric.complete) };
  }

  async topContent(workspaceId: string, query: { since?: string; until?: string; accountIds?: string; platforms?: string }) {
    const range = resolveAnalyticsRange(query.since, query.until);
    const accountIds = parseAccountIds(query.accountIds);
    const platforms = parsePlatforms(query.platforms);
    const accounts = (await this.loadAccounts(workspaceId)).filter((account) => (!accountIds || accountIds.includes(account.id)) && (!platforms || platforms.includes(account.platform)));
    const posts = await this.prisma.socialPost.findMany({
      where: { workspaceId, accountId: { in: accounts.map((account) => account.id) }, deletedAt: null, publishedAt: { gte: range.from, lte: range.to } },
      select: { id: true, accountId: true, text: true, permalink: true, postType: true, publishedAt: true, providerMetadata: true },
      orderBy: { publishedAt: 'desc' }, take: 50,
    });
    const score = (metadata: unknown) => {
      if (!metadata || typeof metadata !== 'object' || Array.isArray(metadata)) return 0;
      const values = metadata as Record<string, unknown>;
      return ['views', 'impressions', 'engagement', 'likes', 'comments', 'shares'].reduce((total, key) => total + (typeof values[key] === 'number' ? values[key] as number : 0), 0);
    };
    const ranked = posts.map((post) => ({ ...post, score: score(post.providerMetadata) })).sort((a, b) => b.score - a.score || (b.publishedAt?.getTime() ?? 0) - (a.publishedAt?.getTime() ?? 0));
    return { range: { from: range.from.toISOString(), to: range.to.toISOString() }, items: ranked.map((post) => ({ ...post, account: accounts.find((account) => account.id === post.accountId), metrics: post.providerMetadata ?? null })), empty: posts.length === 0, partial: true };
  }

  /**
   * Current vs previous period for one metric. The previous window has the same
   * duration and ends immediately before the current `from`. Missing previous
   * data yields `changePct: null`, never a fabricated percentage.
   */
  async periodComparison(
    workspaceId: string,
    query: { metric?: string; since?: string; until?: string; accountIds?: string },
  ) {
    if (!query.metric) throw new BadRequestException('A metric is required');
    const metricId = canonicalMetricId(query.metric);
    if (!isRegisteredMetric(metricId)) {
      throw new BadRequestException('This metric is not registered for comparison');
    }
    const range = resolveAnalyticsRange(query.since, query.until);
    const duration = range.to.getTime() - range.from.getTime();
    const previousRange: AnalyticsRange = {
      from: new Date(range.from.getTime() - duration),
      to: new Date(range.from.getTime() - 1),
    };
    const accountIds = parseAccountIds(query.accountIds);
    const accounts = (await this.loadAccounts(workspaceId)).filter(
      (account) =>
        (!accountIds || accountIds.includes(account.id)) &&
        metricSupportsPlatform(metricId, account.platform, account.accountType),
    );

    const currentObservations = await this.loadObservations(workspaceId, accounts, range);
    const previousObservations = await this.loadObservations(workspaceId, accounts, previousRange);
    const aggregate = (observations: MetricObservationLike[], window: AnalyticsRange) => {
      if (metricId === 'engagementRate') return aggregateEngagementRate({ observations, accounts, range: window });
      if (metricId === 'followerGrowth' && !observations.some((row) => row.metric === 'followerGrowth')) {
        return deriveFollowerGrowth({ observations, accounts, range: window });
      }
      return aggregateMetric({ metric: metricId, observations, accounts, range: window });
    };

    return {
      workspaceId,
      generatedAt: new Date().toISOString(),
      accountIds: accounts.map((account) => account.id),
      ...comparePeriods({
        metric: metricId,
        current: aggregate(currentObservations, range),
        previous: aggregate(previousObservations, previousRange),
      }),
    };
  }

  /** All registered definitions, including per-platform caveats, for API consumers. */
  definitions() {
    return {
      generatedAt: new Date().toISOString(),
      definitions: METRIC_DEFINITIONS,
      common: [...COMMON_METRIC_IDS],
      platforms: METRIC_PLATFORMS.map((platform) => ({
        platform,
        label: METRIC_PLATFORM_LABELS[platform],
        metrics: metricIdsForPlatform(platform),
      })),
    };
  }

  // --- data access -----------------------------------------------------------

  private async loadAccounts(workspaceId: string): Promise<AccountRow[]> {
    const accounts = await this.prisma.connectedAccount.findMany({
      where: {
        workspaceId,
        deletedAt: null,
        status: { not: 'DISCONNECTED' },
      },
      select: {
        id: true,
        accountType: true,
        displayName: true,
        providerAccountId: true,
        status: true,
        provider: { select: { key: true } },
      },
      orderBy: { createdAt: 'asc' },
    });
    return accounts
      .filter((account) => isMetricPlatform(account.provider.key))
      .map((account) => ({
        id: account.id,
        platform: account.provider.key as MetricPlatform,
        accountType: account.accountType,
        displayName: account.displayName,
        providerKey: account.provider.key,
        providerAccountId: account.providerAccountId,
        status: account.status,
      }));
  }

  private async loadObservations(
    workspaceId: string,
    accounts: AccountRow[],
    range: AnalyticsRange,
  ): Promise<MetricObservationLike[]> {
    if (!accounts.length) return [];
    const accountById = new Map(accounts.map((account) => [account.id, account]));
    const snapshots = await this.prisma.analyticsSnapshot.findMany({
      where: {
        workspaceId,
        accountId: { in: accounts.map((account) => account.id) },
        periodEnd: { gte: range.from },
        periodStart: { lte: endOfDay(range.to) },
      },
      select: {
        accountId: true,
        value: true,
        periodStart: true,
        periodEnd: true,
        collectedAt: true,
        aggregationLevel: true,
        metric: { select: { key: true } },
      },
      orderBy: [{ periodEnd: 'asc' }, { collectedAt: 'asc' }],
    });
    return snapshots.flatMap((snapshot) => {
      const account = accountById.get(snapshot.accountId);
      if (!account) return [];
      return [
        {
          accountId: snapshot.accountId,
          platform: account.platform,
          metric: canonicalMetricId(snapshot.metric.key),
          value: Number(snapshot.value),
          periodStart: snapshot.periodStart,
          periodEnd: snapshot.periodEnd,
          collectedAt: snapshot.collectedAt,
          aggregationLevel: snapshot.aggregationLevel,
        },
      ];
    });
  }

  private emptyAggregation(
    metricId: string,
    range: AnalyticsRange,
    definition = resolveMetricDefinition(metricId),
  ): AggregationResult {
    return {
      metric: definition.canonicalId,
      displayName: definition.displayName,
      definition,
      value: null,
      available: false,
      complete: false,
      unit: definition.unit,
      visualization: definition.visualization,
      aggregation: definition.aggregation,
      period: { from: range.from.toISOString(), to: range.to.toISOString() },
      contributors: [],
      missing: [],
      deduplicated: !['followers', 'reach', 'views', 'visitors', 'users'].includes(definition.canonicalId),
      note: 'No supporting connected account for this metric.',
    };
  }
}
