import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { persistAccountMetrics } from './analytics-persistence';
import { redactProviderSecrets, socialGet } from './social-http.client';
import { IntegrationError, UpstreamHttpError, indicatesRevocation, type SocialProduct } from './integrations.types';
import {
  METRIC_LABELS,
  type InsightsRange,
  type InsightsResult,
  type MetricValue,
  type UnsupportedMetric,
} from './meta-insights.service';
import {
  PINTEREST_AD_ACCOUNT_PREFIX,
  readPinterestUserAccount,
  pinterestBearer,
} from './pinterest.adapter';

/**
 * Metrics retrieval for Pinterest.
 *
 * Two separate products live behind one provider:
 *  - an organic account (`PINTEREST_ACCOUNT`) reports the account profile,
 *    account analytics, top-pin analytics and top-video-pin views;
 *  - an ad account (`PINTEREST_AD_ACCOUNT`) reports paid ads analytics only.
 *
 * Organic and paid metrics are NEVER mixed into one snapshot. Every metric is
 * requested separately and anything Pinterest does not expose (unique organic
 * reach, audience demographics, follower growth) is reported in `unsupported`
 * instead of being invented.
 */

const PINTEREST_API = 'https://api.pinterest.com/v5';

const ACCOUNT_METRICS = [
  'IMPRESSION',
  'SAVE',
  'PIN_CLICK',
  'OUTBOUND_CLICK',
  'ENGAGEMENT',
  'ENGAGEMENT_RATE',
] as const;

const TOP_PIN_METRICS = ['IMPRESSION', 'SAVE', 'PIN_CLICK', 'OUTBOUND_CLICK'] as const;

const AD_COLUMNS = [
  'SPEND_IN_DOLLAR',
  'TOTAL_IMPRESSION',
  'PAID_IMPRESSION',
  'CLICKTHROUGH_1',
  'ENGAGEMENT_1',
  'TOTAL_CONVERSIONS',
] as const;

const AGGREGATIONS: Record<string, string> = {
  followers: 'latest',
  monthlyViews: 'latest',
  totalPins: 'latest',
  boards: 'latest',
  impressions: 'sum',
  reach: 'sum',
  engagement: 'sum',
  engagementRate: 'latest',
  saves: 'sum',
  pinClicks: 'sum',
  outboundClicks: 'sum',
  topPinImpressions: 'sum',
  topPinSaves: 'sum',
  topPinClicks: 'sum',
  topPinOutboundClicks: 'sum',
  videoViews: 'sum',
  adSpend: 'sum',
  paidImpressions: 'sum',
  clicks: 'sum',
  conversions: 'sum',
};

export interface PinterestSyncAccount {
  id: string;
  workspaceId: string;
  providerId: string;
  providerAccountId: string;
  displayName: string;
  product: SocialProduct;
}

type Track = <T>(factory: () => Promise<T>) => Promise<{ ok: true; value: T } | { ok: false; reason: string }>;

interface PinterestAccountAnalytics {
  counts: Map<string, number>;
  rates: Map<string, number>;
}

@Injectable()
export class PinterestInsightsService {
  constructor(private readonly prisma: PrismaService) {}

  async syncAccount(account: PinterestSyncAccount, accessToken: string, range: InsightsRange): Promise<InsightsResult> {
    const results = new Map<string, MetricValue>();
    const unsupported: UnsupportedMetric[] = [];
    let attempts = 0;
    let authFailures = 0;

    const track: Track = async (factory) => {
      attempts += 1;
      try {
        return { ok: true, value: await factory() };
      } catch (error) {
        if (isAuthFailure(error)) authFailures += 1;
        return { ok: false, reason: safeReason(error) };
      }
    };

    if (account.providerAccountId.startsWith(PINTEREST_AD_ACCOUNT_PREFIX)) {
      await this.syncAdAccount(account, accessToken, range, results, unsupported, track);
    } else {
      await this.syncOrganicAccount(account, accessToken, range, results, unsupported, track);
    }

    if (attempts > 0 && results.size === 0 && authFailures === attempts) {
      throw new IntegrationError(
        'REVOKED_PERMISSION',
        'Pinterest no longer grants access to this account. Please reconnect it.',
        409,
      );
    }

    const metrics = [...results.values()];
    await persistAccountMetrics(this.prisma, account, range, metrics, {
      jobType: 'pinterest.insights',
      labelFor: (key) => METRIC_LABELS[key] ?? key,
      aggregationFor: (key) => AGGREGATIONS[key] ?? 'sum',
      redact: redactProviderSecrets,
      loggerLabel: 'PinterestInsightsService',
      unsupported,
    });
    return { metrics, unsupported, range };
  }

  // --- organic account -------------------------------------------------------

  private async syncOrganicAccount(
    account: PinterestSyncAccount,
    token: string,
    range: InsightsRange,
    results: Map<string, MetricValue>,
    unsupported: UnsupportedMetric[],
    track: Track,
  ): Promise<void> {
    const profile = await track(() => readPinterestUserAccount(token));
    if (profile.ok) {
      if (numberOrNull(profile.value.follower_count) !== null) {
        results.set('followers', { key: 'followers', value: numberOrNull(profile.value.follower_count)! });
      } else {
        unsupported.push({ key: 'followers', reason: 'Pinterest did not return a follower count' });
      }
      if (numberOrNull(profile.value.monthly_views) !== null) {
        results.set('monthlyViews', { key: 'monthlyViews', value: numberOrNull(profile.value.monthly_views)! });
      }
      if (numberOrNull(profile.value.pin_count) !== null) {
        results.set('totalPins', { key: 'totalPins', value: numberOrNull(profile.value.pin_count)! });
      }
      if (numberOrNull(profile.value.board_count) !== null) {
        results.set('boards', { key: 'boards', value: numberOrNull(profile.value.board_count)! });
      }
    } else {
      for (const key of ['followers', 'monthlyViews', 'totalPins', 'boards']) {
        unsupported.push({ key, reason: profile.reason });
      }
    }

    const analytics = await track(() => fetchPinterestAccountAnalytics(token, range));
    if (analytics.ok) {
      this.applyAccountAnalytics(analytics.value, results, unsupported);
    } else {
      for (const key of ['impressions', 'saves', 'pinClicks', 'outboundClicks', 'engagement', 'engagementRate']) {
        unsupported.push({ key, reason: analytics.reason });
      }
    }

    // Pin-level analytics (top pins). These cover the account's highest-ranked
    // pins only, so they are reported under their own top-pin metric keys —
    // never summed into the account totals above.
    const topPins = await track(() => fetchPinterestTopPins(token, range, [...TOP_PIN_METRICS]));
    if (topPins.ok) {
      const metrics = topPins.value;
      setIfPresent(results, 'topPinImpressions', sumMetric(metrics, 'IMPRESSION'));
      setIfPresent(results, 'topPinSaves', sumMetric(metrics, 'SAVE'));
      setIfPresent(results, 'topPinClicks', sumMetric(metrics, 'PIN_CLICK'));
      setIfPresent(results, 'topPinOutboundClicks', sumMetric(metrics, 'OUTBOUND_CLICK'));
      for (const key of ['topPinImpressions', 'topPinSaves', 'topPinClicks', 'topPinOutboundClicks']) {
        if (!results.has(key)) unsupported.push({ key, reason: 'No top-pin analytics returned for this period' });
      }
    } else {
      for (const key of ['topPinImpressions', 'topPinSaves', 'topPinClicks', 'topPinOutboundClicks']) {
        unsupported.push({ key, reason: topPins.reason });
      }
    }

    // Video views are only available at pin level; the top-video-pins report is
    // the account-wide view the API exposes.
    const videoPins = await track(() => fetchPinterestTopPins(token, range, ['VIDEO_MRC_VIEW'], '/user_account/analytics/top_video_pins'));
    if (videoPins.ok) {
      setIfPresent(results, 'videoViews', sumMetric(videoPins.value, 'VIDEO_MRC_VIEW'));
      if (!results.has('videoViews')) {
        unsupported.push({ key: 'videoViews', reason: 'No video pin analytics returned for this period' });
      }
    } else {
      unsupported.push({ key: 'videoViews', reason: videoPins.reason });
    }

    unsupported.push({
      key: 'reach',
      reason: 'Pinterest does not expose a deduplicated organic reach metric',
    });
    unsupported.push({
      key: 'audienceGrowth',
      reason: 'Pinterest returns a current follower count only; net growth needs stored history across syncs',
    });
    unsupported.push({
      key: 'audienceDemographics',
      reason: 'Pinterest organic analytics does not expose audience demographics',
    });
  }

  private applyAccountAnalytics(
    analytics: PinterestAccountAnalytics,
    results: Map<string, MetricValue>,
    unsupported: UnsupportedMetric[],
  ): void {
    const byKey: Record<string, string> = {
      IMPRESSION: 'impressions',
      SAVE: 'saves',
      PIN_CLICK: 'pinClicks',
      OUTBOUND_CLICK: 'outboundClicks',
      ENGAGEMENT: 'engagement',
      ENGAGEMENT_RATE: 'engagementRate',
    };
    for (const [providerKey, dashboardKey] of Object.entries(byKey)) {
      // Pinterest returns ENGAGEMENT_RATE as a 0-1 ratio; the dashboard stores
      // engagement rates as percentages everywhere else.
      const value =
        providerKey === 'ENGAGEMENT_RATE'
          ? asPercent(analytics.rates.get(providerKey))
          : analytics.counts.get(providerKey);
      if (value === undefined) continue;
      results.set(dashboardKey, { key: dashboardKey, value });
    }

    const impressions = analytics.counts.get('IMPRESSION');
    const engagement =
      analytics.counts.get('ENGAGEMENT') ??
      sumDefined([
        analytics.counts.get('SAVE'),
        analytics.counts.get('PIN_CLICK'),
        analytics.counts.get('OUTBOUND_CLICK'),
      ]);
    if (!results.has('engagement') && engagement !== undefined) {
      results.set('engagement', { key: 'engagement', value: engagement });
    }
    if (!results.has('engagementRate') && impressions && engagement !== undefined && impressions > 0) {
      results.set('engagementRate', { key: 'engagementRate', value: (engagement / impressions) * 100 });
    }

    for (const key of ['impressions', 'saves', 'pinClicks', 'outboundClicks', 'engagement', 'engagementRate']) {
      if (!results.has(key)) unsupported.push({ key, reason: 'Pinterest did not return this account metric for the period' });
    }
  }

  // --- ad account ------------------------------------------------------------

  private async syncAdAccount(
    account: PinterestSyncAccount,
    token: string,
    range: InsightsRange,
    results: Map<string, MetricValue>,
    unsupported: UnsupportedMetric[],
    track: Track,
  ): Promise<void> {
    const adAccountId = account.providerAccountId.slice(PINTEREST_AD_ACCOUNT_PREFIX.length);
    const report = await track(() => fetchPinterestAdAnalytics(token, adAccountId, range));
    if (!report.ok) {
      for (const key of ['adSpend', 'impressions', 'paidImpressions', 'clicks', 'engagement', 'conversions', 'engagementRate']) {
        unsupported.push({ key, reason: report.reason });
      }
      return;
    }

    const totals = report.value;
    setIfPresent(results, 'adSpend', totals.get('SPEND_IN_DOLLAR'));
    setIfPresent(results, 'impressions', totals.get('TOTAL_IMPRESSION'));
    setIfPresent(results, 'paidImpressions', totals.get('PAID_IMPRESSION'));
    setIfPresent(results, 'clicks', totals.get('CLICKTHROUGH_1'));
    setIfPresent(results, 'engagement', totals.get('ENGAGEMENT_1'));
    setIfPresent(results, 'conversions', totals.get('TOTAL_CONVERSIONS'));

    const impressions = results.get('impressions')?.value;
    const engagement = results.get('engagement')?.value;
    if (impressions && engagement !== undefined && impressions > 0) {
      results.set('engagementRate', { key: 'engagementRate', value: (engagement / impressions) * 100 });
    }

    for (const key of ['adSpend', 'impressions', 'paidImpressions', 'clicks', 'engagement', 'conversions', 'engagementRate']) {
      if (!results.has(key)) unsupported.push({ key, reason: 'No paid ads data returned for this period' });
    }
    unsupported.push({
      key: 'reach',
      reason: 'Pinterest ads reporting does not expose a deduplicated reach column through this endpoint',
    });
    unsupported.push({
      key: 'followers',
      reason: 'This is a Pinterest ad account, not an organic profile',
    });
  }
}

/* ------------------------------------------------------------------ API calls */

async function fetchPinterestAccountAnalytics(
  token: string,
  range: InsightsRange,
): Promise<PinterestAccountAnalytics> {
  const body = await socialGet<unknown>(
    `${PINTEREST_API}/user_account/analytics`,
    {
      start_date: pinterestDate(range.since),
      end_date: pinterestDate(range.until),
      metric_types: ACCOUNT_METRICS.join(','),
    },
    pinterestBearer(token),
  );
  const values = collectMetricValues(body);
  return {
    counts: new Map(
      [...values.entries()].map(([key, list]) => [key, list.reduce((sum, value) => sum + value, 0)]),
    ),
    rates: new Map(
      [...values.entries()].map(([key, list]) => [key, list.reduce((sum, value) => sum + value, 0) / list.length]),
    ),
  };
}

async function fetchPinterestTopPins(
  token: string,
  range: InsightsRange,
  metricTypes: string[],
  path = '/user_account/analytics/top_pins',
): Promise<Map<string, number>> {
  const params: Record<string, string | number> = {
    start_date: pinterestDate(range.since),
    end_date: pinterestDate(range.until),
    metric_types: metricTypes.join(','),
    num_of_pins: 25,
  };
  // `sort_by` is required by both top-pin endpoints. Their sort enums differ,
  // but each contains the first metric type requested here (IMPRESSION for
  // top pins, VIDEO_MRC_VIEW for top video pins).
  params.sort_by = metricTypes[0] ?? 'IMPRESSION';
  const body = await socialGet<{ pins?: Array<{ metrics?: Record<string, unknown> }> }>(
    `${PINTEREST_API}${path}`,
    params,
    pinterestBearer(token),
  );
  const totals = new Map<string, number>();
  for (const pin of body.pins ?? []) {
    for (const [key, raw] of Object.entries(pin.metrics ?? {})) {
      const value = numberOrNull(raw);
      if (value === null) continue;
      totals.set(key, (totals.get(key) ?? 0) + value);
    }
  }
  return totals;
}

async function fetchPinterestAdAnalytics(
  token: string,
  adAccountId: string,
  range: InsightsRange,
): Promise<Map<string, number>> {
  const body = await socialGet<unknown>(
    `${PINTEREST_API}/ad_accounts/${encodeURIComponent(adAccountId)}/analytics`,
    {
      start_date: pinterestDate(range.since),
      end_date: pinterestDate(range.until),
      columns: AD_COLUMNS.join(','),
      granularity: 'TOTAL',
    },
    pinterestBearer(token),
  );
  return sumRows(body);
}

/* ------------------------------------------------------------------ parsing */

/**
 * Pinterest returns account analytics as a map of split value -> metrics
 * response, and top-pin analytics as `{pins:[{metrics:{...}}]}`. Both are
 * reduced to provider metric name -> every numeric value seen.
 */
function collectMetricValues(payload: unknown): Map<string, number[]> {
  const values = new Map<string, number[]>();
  const add = (metrics: unknown): void => {
    if (!metrics || typeof metrics !== 'object' || Array.isArray(metrics)) return;
    for (const [key, raw] of Object.entries(metrics as Record<string, unknown>)) {
      const value = numberOrNull(raw);
      if (value === null) continue;
      const list = values.get(key) ?? [];
      list.push(value);
      values.set(key, list);
    }
  };
  const walk = (node: unknown, depth: number): void => {
    if (Array.isArray(node)) {
      for (const item of node) walk(item, depth);
      return;
    }
    if (!node || typeof node !== 'object') return;
    const object = node as Record<string, unknown>;
    if (object.summary_metrics && typeof object.summary_metrics === 'object') {
      add(object.summary_metrics);
      return;
    }
    // If Pinterest omits summary_metrics (e.g. a metric is still computing),
    // fall back to the daily buckets so the account total is still recorded.
    if (Array.isArray(object.daily_metrics)) {
      for (const bucket of object.daily_metrics) {
        if (bucket && typeof bucket === 'object') add((bucket as Record<string, unknown>).metrics);
      }
      return;
    }
    if (object.metrics && typeof object.metrics === 'object' && !Array.isArray(object.metrics)) {
      add(object.metrics);
      return;
    }
    if (depth <= 0) return;
    for (const value of Object.values(object)) {
      if (value && typeof value === 'object') walk(value, depth - 1);
    }
  };
  walk(payload, 2);
  return values;
}

/** Ad analytics is an array of flat rows (one row per day, or one TOTAL row). */
function sumRows(payload: unknown): Map<string, number> {
  const rows = Array.isArray(payload)
    ? payload
    : payload && typeof payload === 'object' && Array.isArray((payload as { data?: unknown }).data)
      ? ((payload as { data: unknown[] }).data)
      : [];
  const totals = new Map<string, number>();
  for (const row of rows) {
    if (!row || typeof row !== 'object') continue;
    for (const [key, raw] of Object.entries(row as Record<string, unknown>)) {
      if (!AD_COLUMNS.includes(key as (typeof AD_COLUMNS)[number])) continue;
      const value = numberOrNull(raw);
      if (value === null) continue;
      totals.set(key, (totals.get(key) ?? 0) + value);
    }
  }
  return totals;
}

/* ------------------------------------------------------------------ helpers */

function pinterestDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function sumMetric(metrics: Map<string, number>, key: string): number | undefined {
  return metrics.get(key);
}

function sumDefined(values: Array<number | undefined>): number | undefined {
  const present = values.filter((value): value is number => value !== undefined);
  return present.length ? present.reduce((sum, value) => sum + value, 0) : undefined;
}

function setIfPresent(results: Map<string, MetricValue>, key: string, value: number | undefined): void {
  if (value === undefined || !Number.isFinite(value)) return;
  results.set(key, { key, value });
}

/** Pinterest rate metrics are ratios (0.15); dashboard rates are percentages. */
function asPercent(ratio: number | undefined): number | undefined {
  return ratio === undefined ? undefined : ratio * 100;
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'string' && !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isAuthFailure(error: unknown): boolean {
  if (error instanceof UpstreamHttpError) return error.kind === 'AUTH' && error.httpStatus !== 403;
  return indicatesRevocation(error);
}

function safeReason(error: unknown): string {
  if (error instanceof IntegrationError) return error.message;
  if (isAuthFailure(error)) return 'Permission not granted or token expired';
  if (error instanceof UpstreamHttpError && error.kind === 'RATE_LIMIT') return 'Rate limited by Pinterest — try again later';
  if (error instanceof UpstreamHttpError && error.httpStatus === 403) return 'Pinterest did not grant this analytics permission';
  if (error instanceof Error) return redactProviderSecrets(error.message);
  return 'Unavailable';
}
