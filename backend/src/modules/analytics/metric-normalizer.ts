import {
  canonicalMetricId,
  isCommonMetric,
  resolveMetricDefinition,
  type MetricDefinition,
  type MetricPlatform,
} from './metric-registry';

/**
 * Provider -> canonical normalization.
 *
 * The only place a provider metric becomes a `NormalizedMetricObservation`.
 * Rules enforced here:
 *  - a metric is emitted only when the provider returned a finite value;
 *  - unsupported/absent metrics become explicit `UnavailableMetric` entries;
 *  - an unknown provider id is still preserved (as an unregistered definition)
 *    instead of being dropped or coerced onto a similar common metric;
 *  - aliases (`audienceGrowth`) resolve to one canonical id so the same value
 *    is never stored twice;
 *  - every value keeps its source, retrieval timestamp and aggregation level.
 */

export interface MetricSourceMetadata {
  /** IntegrationProvider.key, e.g. `instagram` or `snapchat_ads`. */
  provider: string;
  /** Social product / source platform. */
  product: string | null;
  providerAccountId: string;
  /** Provider field the value came from, when known. */
  providerMetric: string | null;
  /** Adapter or service that read it, for debugging. */
  adapter: string;
  /** ISO timestamp of retrieval. */
  retrievedAt: string;
  endpoint?: string;
}

export type AggregationLevel = 'account' | 'content' | 'platform' | 'workspace';

export interface NormalizedMetricObservation {
  workspaceId: string;
  connectedAccountId: string;
  platform: MetricPlatform;
  metric: string;
  value: number;
  periodStart: string;
  periodEnd: string;
  collectedAt: string;
  source: MetricSourceMetadata;
  aggregationLevel: AggregationLevel;
  dimensions?: Record<string, string | number>;
}

export interface UnavailableMetric {
  workspaceId: string;
  connectedAccountId: string;
  platform: MetricPlatform;
  metric: string;
  definition: MetricDefinition;
  registered: boolean;
  reason: string;
  attemptedAt: string;
}

export interface ProviderMetricValue {
  key: string;
  value: number;
  dimensions?: Record<string, string | number>;
  /** Optional provider field override when the adapter knows it. */
  sourceMetric?: string;
}

export interface NormalizeMetricsInput {
  workspaceId: string;
  account: {
    id: string;
    platform: MetricPlatform;
    providerKey: string;
    providerAccountId: string;
    accountType?: string | null;
  };
  range: { since: Date; until: Date };
  metrics: ProviderMetricValue[];
  unsupported?: Array<{ key: string; reason: string }>;
  source?: {
    provider?: string;
    product?: string | null;
    adapter?: string;
    retrievedAt?: Date | string;
    endpoint?: string;
  };
  aggregationLevel?: AggregationLevel;
}

export interface NormalizeMetricsResult {
  observations: NormalizedMetricObservation[];
  unavailable: UnavailableMetric[];
  /** Canonical ids that were emitted, useful for capability persistence. */
  observedMetricIds: string[];
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : new Date(value).toISOString();
}

function safeReason(reason: unknown): string {
  const text = typeof reason === 'string' ? reason : 'No value returned by the provider';
  return text.replace(/\s+/g, ' ').trim().slice(0, 400) || 'No value returned by the provider';
}

/**
 * Normalizes one provider sync. Values that are absent are never turned into
 * zero: they appear in `unavailable` with the provider's safe reason.
 */
export function normalizeMetricObservations(input: NormalizeMetricsInput): NormalizeMetricsResult {
  const retrievedAt = input.source?.retrievedAt ? iso(input.source.retrievedAt) : new Date().toISOString();
  const periodStart = input.range.since.toISOString();
  const periodEnd = input.range.until.toISOString();
  const collectedAt = new Date().toISOString();
  const aggregationLevel = input.aggregationLevel ?? 'account';

  const source = (providerMetric: string | null): MetricSourceMetadata => ({
    provider: input.source?.provider ?? input.account.providerKey,
    product: input.source?.product ?? input.account.platform,
    providerAccountId: input.account.providerAccountId,
    providerMetric,
    adapter: input.source?.adapter ?? 'metric-normalizer',
    retrievedAt,
    ...(input.source?.endpoint ? { endpoint: input.source.endpoint } : {}),
  });

  const unavailable: UnavailableMetric[] = [];
  const observations = new Map<string, NormalizedMetricObservation>();
  const emittedKeys = new Set<string>();

  // Canonical metrics win over aliases when a provider reports both
  // `followerGrowth` and `audienceGrowth` in the same sync.
  const canonicalPresent = new Set(
    input.metrics.map((metric) => metric.key).filter((key) => canonicalMetricId(key) === key),
  );

  for (const metric of input.metrics) {
    const definition = resolveMetricDefinition(metric.key);
    const canonical = definition.canonicalId;

    if (canonical !== metric.key && canonicalPresent.has(canonical)) {
      // Alias duplicate: keep the canonical observation only.
      continue;
    }
    if (!Number.isFinite(metric.value)) {
      unavailable.push({
        workspaceId: input.workspaceId,
        connectedAccountId: input.account.id,
        platform: input.account.platform,
        metric: canonical,
        definition,
        registered: definition.registered,
        reason: safeReason('The provider returned a non-finite value'),
        attemptedAt: collectedAt,
      });
      continue;
    }

    const support = definition.platformSupport[input.account.platform];
    const providerMetric = metric.sourceMetric ?? support?.providerMetrics?.[0] ?? null;
    observations.set(canonical, {
      workspaceId: input.workspaceId,
      connectedAccountId: input.account.id,
      platform: input.account.platform,
      metric: canonical,
      value: metric.value,
      periodStart,
      periodEnd,
      collectedAt,
      source: source(providerMetric),
      aggregationLevel,
      ...(metric.dimensions ? { dimensions: metric.dimensions } : {}),
    });
    emittedKeys.add(canonical);
  }

  for (const entry of input.unsupported ?? []) {
    const definition = resolveMetricDefinition(entry.key);
    const canonical = definition.canonicalId;
    if (emittedKeys.has(canonical)) continue;
    unavailable.push({
      workspaceId: input.workspaceId,
      connectedAccountId: input.account.id,
      platform: input.account.platform,
      metric: canonical,
      definition,
      registered: definition.registered,
      reason: safeReason(entry.reason),
      attemptedAt: collectedAt,
    });
  }

  return {
    observations: [...observations.values()],
    unavailable,
    observedMetricIds: [...emittedKeys],
  };
}

/**
 * The components a provider-reported engagement rate is allowed to use. Kept
 * next to normalization so a reprocessing job applies the same rules as live
 * syncs. Returns null when the denominator is missing or zero.
 */
export function calculateEngagementRate(
  platform: MetricPlatform,
  values: Record<string, number | null | undefined>,
): { value: number | null; numerator: number | null; denominator: number | null; basis: string; formula: string } | null {
  const present = (...keys: string[]): number | null => {
    const parts = keys.map((key) => values[key]).filter((value): value is number => typeof value === 'number' && Number.isFinite(value));
    if (parts.length !== keys.length) return null;
    return parts.reduce((total, value) => total + value, 0);
  };
  const one = (key: string): number | null => {
    const value = values[key];
    return typeof value === 'number' && Number.isFinite(value) ? value : null;
  };
  const ratio = (numerator: number | null, denominator: number | null, basis: string, formula: string) => {
    if (numerator === null || denominator === null || denominator <= 0) return null;
    return { value: (numerator / denominator) * 100, numerator, denominator, basis, formula };
  };

  switch (platform) {
    case 'instagram': {
      const numerator = present('likes', 'comments', 'saves', 'shares');
      const reach = one('reach');
      if (reach !== null && reach > 0) {
        return ratio(numerator, reach, 'reach', '(likes + comments + saves + shares) / reach × 100');
      }
      return ratio(numerator, one('impressions'), 'impressions', '(likes + comments + saves + shares) / impressions × 100');
    }
    case 'facebook': {
      const numerator = one('engagement') ?? present('pageReactions', 'comments', 'shares');
      const reach = one('reach');
      if (reach !== null && reach > 0) {
        return ratio(numerator, reach, 'reach', 'page post engagements / reach × 100');
      }
      return ratio(numerator, one('impressions'), 'impressions', 'page post engagements / impressions × 100');
    }
    case 'tiktok':
      return ratio(present('likes', 'comments', 'shares'), one('views') ?? one('videoViews'), 'views', '(likes + comments + shares) / views × 100');
    case 'tiktok_business':
      return ratio(one('engagement'), one('impressions') ?? one('views'), 'impressions', 'engagement / impressions × 100');
    case 'x':
      return ratio(
        present('likes', 'replies', 'reposts', 'quotes', 'bookmarkCount'),
        one('impressions'),
        'impressions',
        '(likes + replies + reposts + quotes + bookmarks) / impressions × 100',
      );
    case 'youtube':
      return ratio(present('likes', 'comments', 'shares'), one('views'), 'views', '(likes + comments + shares) / views × 100');
    case 'linkedin':
    case 'linkedin_page':
      return ratio(
        present('reactions', 'comments', 'shares', 'clicks'),
        one('impressions'),
        'impressions',
        '(reactions + comments + shares + clicks) / impressions × 100',
      );
    case 'pinterest':
      return ratio(one('engagement'), one('impressions'), 'impressions', 'engagement / impressions × 100');
    case 'threads':
      return ratio(present('likes', 'replies', 'reposts', 'quotes'), one('views'), 'views', '(likes + replies + reposts + quotes) / views × 100');
    case 'snapchat_public_profile':
      return ratio(one('engagement'), one('impressions'), 'impressions', 'interactions / impressions × 100');
    case 'snapchat_ads':
      return ratio(one('clicks'), one('impressions'), 'impressions', 'clicks (swipes) / impressions × 100');
    case 'spotify':
    case 'slack':
    case 'website':
      return null;
    default:
      return ratio(one('engagement'), one('impressions') ?? one('views') ?? one('reach'), 'mixed', 'engagement / (impressions or views or reach) × 100');
  }
}

/**
 * Small helper used by callers that only need to know whether an id belongs to
 * the common set (for example before allowing a cross-platform comparison).
 */
export function isComparableAcrossPlatforms(metricId: string): boolean {
  return isCommonMetric(metricId);
}
