import { Injectable } from '@nestjs/common';
import { PrismaService } from '../../database/prisma.service';
import { persistAccountMetrics } from './analytics-persistence';
import { redactProviderSecrets } from './social-http.client';
import { IntegrationError, indicatesRevocation, type SocialProduct } from './integrations.types';
import {
  METRIC_LABELS,
  type InsightsRange,
  type InsightsResult,
  type MetricValue,
  type UnsupportedMetric,
} from './meta-insights.service';
import {
  YOUTUBE_MONETARY_SCOPE,
  countPublishedVideos,
  fetchReachMetrics,
  queryYouTubeAnalytics,
  readChannel,
  toIsoDate,
  type YouTubeAnalyticsReport,
  type YouTubeChannel,
} from './youtube.adapter';

/**
 * Metrics retrieval for connected YouTube channels.
 *
 * - Profile totals and upload counts come from the Data API v3.
 * - Views/watch time/likes/comments/shares/subscriber change/traffic sources/
 *   audience/revenue come from the Analytics API v2.
 * - Thumbnail impressions and CTR exist ONLY in the Reporting API reach report
 *   (`channel_reach_basic_a1`), generated daily with a 48–72 h lag. When no
 *   report is available the metric is reported as unsupported with that reason
 *   — never as a zero.
 * - Revenue is read only when the monetary scope was granted at authorization
 *   time (`AuthorizeOptions.includeRevenue`); otherwise it is unsupported.
 *
 * Each section is independent: a metric group the API refuses lands in
 * `unsupported[]` while the rest of the sync succeeds.
 */

const BASE_KEYS = [
  'views',
  'watchHours',
  'avgViewDuration',
  'likes',
  'comments',
  'shares',
  'audienceGrowth',
  'engagement',
] as const;

const AGGREGATIONS: Record<string, string> = {
  followers: 'latest',
  views: 'sum',
  watchHours: 'sum',
  avgViewDuration: 'latest',
  likes: 'sum',
  comments: 'sum',
  shares: 'sum',
  audienceGrowth: 'sum',
  engagement: 'sum',
  postsPublished: 'sum',
  trafficSources: 'latest',
  subscriberSources: 'latest',
  audienceInsights: 'latest',
  revenue: 'sum',
  impressions: 'sum',
  clickThroughRate: 'latest',
};

const REACH_LAG_REASON =
  'YouTube Reporting reach data is generated daily with a 48–72 h delay; no report is available for this period yet';

export interface YouTubeSyncAccount {
  id: string;
  workspaceId: string;
  providerId: string;
  providerAccountId: string;
  displayName: string;
  product: SocialProduct;
}

export interface YouTubeSyncOptions {
  /** Scopes actually granted at authorization (monetary gate). */
  scopes?: string[];
}

@Injectable()
export class YouTubeInsightsService {
  constructor(private readonly prisma: PrismaService) {}

  async syncAccount(
    account: YouTubeSyncAccount,
    accessToken: string,
    range: InsightsRange,
    options: YouTubeSyncOptions = {},
  ): Promise<InsightsResult> {
    const results = new Map<string, MetricValue>();
    const unsupported: UnsupportedMetric[] = [];
    const startDate = toIsoDate(range.since);
    const endDate = toIsoDate(range.until);
    let attempts = 0;
    let authFailures = 0;

    const track = async <T>(factory: () => Promise<T>): Promise<{ ok: true; value: T } | { ok: false; reason: string }> => {
      attempts += 1;
      try {
        return { ok: true, value: await factory() };
      } catch (error) {
        if (isAuthFailure(error)) authFailures += 1;
        return { ok: false, reason: this.safeReason(error) };
      }
    };

    const channel = await track(() => readChannel(accessToken, account.providerAccountId));

    // --- Data API: subscribers + uploads ------------------------------------
    if (channel.ok && channel.value) {
      this.applyChannel(channel.value, results, unsupported);
      const uploads = channel.value.contentDetails?.relatedPlaylists?.uploads;
      if (uploads) {
        const posts = await track(() => countPublishedVideos(accessToken, uploads, range));
        if (posts.ok && posts.value !== null) results.set('postsPublished', { key: 'postsPublished', value: posts.value });
        else unsupported.push({ key: 'postsPublished', reason: posts.ok ? 'No uploads found for this period' : posts.reason });
      } else {
        unsupported.push({ key: 'postsPublished', reason: 'YouTube did not expose the channel uploads playlist' });
      }
    } else {
      const reason = channel.ok ? 'YouTube did not return this channel' : channel.reason;
      unsupported.push({ key: 'followers', reason });
      unsupported.push({ key: 'postsPublished', reason });
    }

    // --- Analytics API: the daily totals -----------------------------------
    const base = await track(() =>
      queryYouTubeAnalytics(accessToken, account.providerAccountId, {
        startDate,
        endDate,
        metrics:
          'views,estimatedMinutesWatched,averageViewDuration,likes,comments,shares,subscribersGained,subscribersLost',
      }),
    );
    if (base.ok) {
      if (!this.applyBaseAnalytics(base.value, results)) {
        for (const key of BASE_KEYS) unsupported.push({ key, reason: 'No data returned for this period' });
      }
    } else {
      for (const key of BASE_KEYS) unsupported.push({ key, reason: base.reason });
    }

    // --- Analytics API: traffic sources ------------------------------------
    const traffic = await track(() =>
      queryYouTubeAnalytics(accessToken, account.providerAccountId, {
        startDate,
        endDate,
        metrics: 'views',
        dimensions: 'insightTrafficSourceType',
        sort: '-views',
        maxResults: 25,
      }),
    );
    if (traffic.ok) {
      this.applyDimensionTotal(traffic.value, 'trafficSources', results, unsupported, 'views');
    } else {
      unsupported.push({ key: 'trafficSources', reason: traffic.reason });
    }

    // --- Analytics API: subscriber sources ---------------------------------
    const subscriberSources = await track(() =>
      queryYouTubeAnalytics(accessToken, account.providerAccountId, {
        startDate,
        endDate,
        metrics: 'subscribersGained',
        dimensions: 'insightTrafficSourceType',
        sort: '-subscribersGained',
        maxResults: 25,
      }),
    );
    if (subscriberSources.ok) {
      this.applyDimensionTotal(subscriberSources.value, 'subscriberSources', results, unsupported, 'subscribersGained');
    } else {
      unsupported.push({ key: 'subscriberSources', reason: subscriberSources.reason });
    }

    // --- Analytics API: audience insights (age + gender share) -------------
    const audience = await track(() =>
      queryYouTubeAnalytics(accessToken, account.providerAccountId, {
        startDate,
        endDate,
        metrics: 'viewerPercentage',
        dimensions: 'ageGroup,gender',
        sort: '-viewerPercentage',
        maxResults: 50,
      }),
    );
    if (audience.ok) {
      this.applyAudience(audience.value, results, unsupported);
    } else {
      unsupported.push({ key: 'audienceInsights', reason: audience.reason });
    }

    // --- Analytics API: revenue (monetary scope only) ----------------------
    const revenueAllowed = (options.scopes ?? []).includes(YOUTUBE_MONETARY_SCOPE);
    if (!revenueAllowed) {
      unsupported.push({
        key: 'revenue',
        reason: 'Revenue analytics was not enabled for this connection (the monetary scope was not granted)',
      });
    } else {
      const revenue = await track(() =>
        queryYouTubeAnalytics(accessToken, account.providerAccountId, {
          startDate,
          endDate,
          metrics: 'estimatedRevenue',
        }),
      );
      if (revenue.ok) {
        const value = firstNumber(revenue.value, 'estimatedRevenue');
        if (value === null) unsupported.push({ key: 'revenue', reason: 'No revenue data returned for this period' });
        else results.set('revenue', { key: 'revenue', value });
      } else {
        unsupported.push({ key: 'revenue', reason: revenue.reason });
      }
    }

    // --- Reporting API: thumbnail impressions + CTR ------------------------
    const reach = await track(() => fetchReachMetrics(accessToken, range));
    if (reach.ok) {
      if (reach.value.impressions !== null) results.set('impressions', { key: 'impressions', value: reach.value.impressions });
      else unsupported.push({ key: 'impressions', reason: REACH_LAG_REASON });
      if (reach.value.clickThroughRate !== null) {
        results.set('clickThroughRate', { key: 'clickThroughRate', value: reach.value.clickThroughRate });
      } else {
        unsupported.push({ key: 'clickThroughRate', reason: REACH_LAG_REASON });
      }
    } else {
      unsupported.push({ key: 'impressions', reason: reach.reason });
      unsupported.push({ key: 'clickThroughRate', reason: reach.reason });
    }

    if (attempts > 0 && results.size === 0 && authFailures === attempts) {
      throw new IntegrationError(
        'REVOKED_PERMISSION',
        'YouTube no longer grants access to this channel. Please reconnect it.',
        409,
      );
    }

    const metrics = [...results.values()];
    await this.persist(account, range, metrics, unsupported);
    return { metrics, unsupported, range };
  }

  private applyChannel(
    channel: YouTubeChannel,
    results: Map<string, MetricValue>,
    unsupported: UnsupportedMetric[],
  ): void {
    const stats = channel.statistics;
    if (stats?.hiddenSubscriberCount) {
      unsupported.push({ key: 'followers', reason: 'This channel hides its subscriber count' });
    } else {
      const subscribers = numberOrNull(stats?.subscriberCount);
      if (subscribers !== null) results.set('followers', { key: 'followers', value: subscribers });
      else unsupported.push({ key: 'followers', reason: 'YouTube did not return a subscriber count' });
    }
  }

  private applyBaseAnalytics(report: YouTubeAnalyticsReport, results: Map<string, MetricValue>): boolean {
    const row = report.rows[0];
    if (!row) return false;
    const index = columnIndex(report.columns);
    const views = cell(row, index, 'views');
    const minutes = cell(row, index, 'estimatedMinutesWatched');
    const averageDuration = cell(row, index, 'averageViewDuration');
    const likes = cell(row, index, 'likes');
    const comments = cell(row, index, 'comments');
    const shares = cell(row, index, 'shares');
    const gained = cell(row, index, 'subscribersGained');
    const lost = cell(row, index, 'subscribersLost');

    if (views !== null) results.set('views', { key: 'views', value: views });
    if (minutes !== null) results.set('watchHours', { key: 'watchHours', value: minutes / 60 });
    if (averageDuration !== null) results.set('avgViewDuration', { key: 'avgViewDuration', value: averageDuration });
    if (likes !== null) results.set('likes', { key: 'likes', value: likes });
    if (comments !== null) results.set('comments', { key: 'comments', value: comments });
    if (shares !== null) results.set('shares', { key: 'shares', value: shares });
    if (gained !== null && lost !== null) {
      results.set('audienceGrowth', { key: 'audienceGrowth', value: gained - lost });
    }
    if (likes !== null && comments !== null && shares !== null) {
      results.set('engagement', { key: 'engagement', value: likes + comments + shares });
    }
    return results.has('views') || results.has('watchHours') || results.has('likes');
  }

  private applyDimensionTotal(
    report: YouTubeAnalyticsReport,
    key: string,
    results: Map<string, MetricValue>,
    unsupported: UnsupportedMetric[],
    metric: string,
  ): void {
    if (!report.rows.length) {
      unsupported.push({ key, reason: 'No data returned for this period' });
      return;
    }
    const index = columnIndex(report.columns);
    const dimensions: Record<string, string | number> = {};
    let total = 0;
    for (const row of report.rows) {
      const label = String(row[0] ?? 'Unknown').replace(/_/g, ' ').toLowerCase();
      const value = cell(row, index, metric) ?? 0;
      dimensions[label] = value;
      total += value;
    }
    results.set(key, { key, value: total, dimensions });
  }

  private applyAudience(
    report: YouTubeAnalyticsReport,
    results: Map<string, MetricValue>,
    unsupported: UnsupportedMetric[],
  ): void {
    if (!report.rows.length) {
      unsupported.push({ key: 'audienceInsights', reason: 'No audience data returned for this period' });
      return;
    }
    const index = columnIndex(report.columns);
    const dimensions: Record<string, string | number> = {};
    let total = 0;
    for (const row of report.rows) {
      const age = String(row[0] ?? 'unknown');
      const gender = String(row[1] ?? 'unknown');
      const percentage = cell(row, index, 'viewerPercentage') ?? 0;
      dimensions[`${age} / ${gender}`] = percentage;
      total += percentage;
    }
    results.set('audienceInsights', { key: 'audienceInsights', value: total, dimensions });
  }

  private async persist(
    account: YouTubeSyncAccount,
    range: InsightsRange,
    metrics: MetricValue[],
    unsupported: UnsupportedMetric[],
  ): Promise<void> {
    await persistAccountMetrics(this.prisma, account, range, metrics, {
      jobType: 'youtube.insights',
      labelFor: (key) => METRIC_LABELS[key] ?? key,
      aggregationFor: (key) => AGGREGATIONS[key] ?? 'sum',
      redact: redactProviderSecrets,
      loggerLabel: 'YouTubeInsightsService',
      unsupported,
    });
  }

  private safeReason(error: unknown): string {
    if (error instanceof IntegrationError) return error.message;
    if (isAuthFailure(error)) return 'Permission not granted or token expired';
    if (isRateLimit(error)) return 'Rate limited by YouTube — try again later';
    if (error instanceof Error) return redactProviderSecrets(error.message);
    return 'Unavailable';
  }
}

function columnIndex(columns: string[]): Map<string, number> {
  return new Map(columns.map((name, index) => [name, index]));
}

function cell(row: Array<string | number>, index: Map<string, number>, name: string): number | null {
  const position = index.get(name);
  if (position === undefined) return null;
  return numberOrNull(row[position]);
}

function firstNumber(report: YouTubeAnalyticsReport, column: string): number | null {
  const row = report.rows[0];
  if (!row) return null;
  return cell(row, columnIndex(report.columns), column);
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'string' && !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isAuthFailure(error: unknown): boolean {
  return indicatesRevocation(error);
}

function isRateLimit(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'kind' in error && (error as { kind?: string }).kind === 'RATE_LIMIT';
}
