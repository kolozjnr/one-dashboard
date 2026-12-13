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
import { fetchThreadsMedia } from './threads.adapter';

/**
 * Threads insights.
 *
 * Account totals come from the user insights endpoint (`.../threads_insights`):
 *   metric=views,likes,replies,reposts,quotes with since/until.
 * `followers_count` is fetched in its own request because the Threads API
 * explicitly does NOT support since/until for that metric; it is a stock, so
 * the latest value is stored as `followers`.
 *
 * Content performance comes from the media list plus per-media insights
 * (`views,likes,replies,reposts,quotes,shares`) for the most recent posts.
 *
 * Honesty rules:
 *  - `followers_count` is a stock, not a daily count.
 *  - audience growth cannot be derived: Threads returns a current follower
 *    total without the `since`/`until` range, so `audienceGrowth` is
 *    `unsupported` rather than estimated.
 *  - media insights are sampled (bounded number of posts) so the sync stays
 *    within rate limits; `postViews`/`postEngagement` carry the sample size in
 *    `dimensions` and are labelled as recent-post performance.
 */

const THREADS_GRAPH = 'https://graph.threads.net/v1.0';
/** User insights reject `since`/`until` before April 13, 2024 (Unix 1712991600). */
const MIN_INSIGHTS_SINCE_SECONDS = 1_712_991_600;
const MAX_MEDIA_SAMPLES = 8;

const USER_METRICS = ['views', 'likes', 'replies', 'reposts', 'quotes'] as const;
const MEDIA_METRICS = ['views', 'likes', 'replies', 'reposts', 'quotes', 'shares'] as const;

const AGGREGATIONS: Record<string, string> = {
  followers: 'latest',
  views: 'sum',
  impressions: 'sum',
  reach: 'sum',
  engagement: 'sum',
  engagementRate: 'latest',
  likes: 'sum',
  replies: 'sum',
  reposts: 'sum',
  quotes: 'sum',
  shares: 'sum',
  postsPublished: 'sum',
  audienceGrowth: 'sum',
  postViews: 'sum',
  postEngagement: 'sum',
};

export interface ThreadsSyncAccount {
  id: string;
  workspaceId: string;
  providerId: string;
  providerAccountId: string;
  displayName: string;
  product: SocialProduct;
}

type Track = <T>(factory: () => Promise<T>) => Promise<{ ok: true; value: T } | { ok: false; reason: string }>;

interface ThreadsUserTotals {
  totals: Map<string, number>;
}

interface ThreadsInsightMetric {
  name?: string;
  values?: Array<{ value?: number; end_time?: string }>;
  total_value?: { value?: number };
}

@Injectable()
export class ThreadsInsightsService {
  constructor(private readonly prisma: PrismaService) {}

  async syncAccount(account: ThreadsSyncAccount, accessToken: string, range: InsightsRange): Promise<InsightsResult> {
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

    const accountTotals = await track(() => fetchUserTotals(accessToken, account.providerAccountId, range));
    if (accountTotals.ok) {
      this.applyUserInsights(accountTotals.value, results, unsupported);
    } else {
      for (const key of ['views', 'likes', 'replies', 'reposts', 'quotes', 'engagement', 'engagementRate']) {
        unsupported.push({ key, reason: accountTotals.reason });
      }
    }

    // `followers_count` does not accept since/until: separate request, store
    // the current total. Growth is not derivable from this endpoint.
    const followerTotal = await track(() => fetchFollowerCount(accessToken, account.providerAccountId));
    if (followerTotal.ok) {
      results.set('followers', { key: 'followers', value: followerTotal.value });
      unsupported.push({
        key: 'audienceGrowth',
        reason: 'Threads returns a current follower total only; it does not support a ranged follower history here',
      });
    } else {
      unsupported.push({ key: 'followers', reason: followerTotal.reason });
      unsupported.push({ key: 'audienceGrowth', reason: followerTotal.reason });
    }

    // Content performance: one media list call plus per-post insights for a
    // bounded sample of the most recent posts.
    const media = await track(() => fetchThreadsMedia(accessToken, account.providerAccountId, range.since, range.until));
    if (media.ok) {
      results.set('postsPublished', {
        key: 'postsPublished',
        value: media.value.length,
        dimensions: { source: 'threads_media', sampled: media.value.length },
      });
      await this.applyMediaInsights(accessToken, media.value.slice(0, MAX_MEDIA_SAMPLES), results, unsupported, track);
    } else {
      unsupported.push({ key: 'postsPublished', reason: media.reason });
      for (const key of ['postViews', 'postEngagement', 'shares']) {
        unsupported.push({ key, reason: media.reason });
      }
    }

    unsupported.push({
      key: 'reach',
      reason: 'The Threads API does not expose a deduplicated reach metric',
    });

    if (attempts > 0 && results.size === 0 && authFailures === attempts) {
      throw new IntegrationError(
        'REVOKED_PERMISSION',
        'Threads no longer grants access to this account. Please reconnect it.',
        409,
      );
    }

    const metrics = [...results.values()];
    await persistAccountMetrics(this.prisma, account, range, metrics, {
      jobType: 'threads.insights',
      labelFor: (key) => METRIC_LABELS[key] ?? key,
      aggregationFor: (key) => AGGREGATIONS[key] ?? 'sum',
      redact: redactProviderSecrets,
      loggerLabel: 'ThreadsInsightsService',
      unsupported,
    });
    return { metrics, unsupported, range };
  }

  private applyUserInsights(
    series: ThreadsUserTotals,
    results: Map<string, MetricValue>,
    unsupported: UnsupportedMetric[],
  ): void {
    const mapping: Record<string, string> = {
      views: 'views',
      likes: 'likes',
      replies: 'replies',
      reposts: 'reposts',
      quotes: 'quotes',
    };

    for (const [providerKey, dashboardKey] of Object.entries(mapping)) {
      const value = series.totals.get(providerKey);
      if (value === undefined) {
        unsupported.push({ key: dashboardKey, reason: 'Threads did not return this metric for the period' });
        continue;
      }
      results.set(dashboardKey, { key: dashboardKey, value });
    }

    const engagementParts = ['likes', 'replies', 'reposts', 'quotes']
      .map((key) => series.totals.get(key))
      .filter((value): value is number => value !== undefined);
    if (engagementParts.length) {
      results.set('engagement', {
        key: 'engagement',
        value: engagementParts.reduce((total, value) => total + value, 0),
      });
    }

    const views = results.get('views')?.value;
    const engagement = results.get('engagement')?.value;
    if (views && engagement !== undefined && views > 0) {
      results.set('engagementRate', { key: 'engagementRate', value: (engagement / views) * 100 });
    } else {
      unsupported.push({ key: 'engagementRate', reason: 'No views to base an engagement rate on' });
    }
  }

  private async applyMediaInsights(
    token: string,
    media: Array<{ id: string }>,
    results: Map<string, MetricValue>,
    unsupported: UnsupportedMetric[],
    track: Track,
  ): Promise<void> {
    if (!media.length) {
      for (const key of ['postViews', 'postEngagement', 'shares']) {
        unsupported.push({ key, reason: 'No Threads posts were returned for this period' });
      }
      return;
    }

    let sampled = 0;
    const totals = new Map<string, number>();
    for (const item of media) {
      const response = await track(() =>
        socialGet<{ data?: ThreadsInsightMetric[] }>(
          `${THREADS_GRAPH}/${encodeURIComponent(item.id)}/insights`,
          { metric: MEDIA_METRICS.join(',') },
          { authorization: `Bearer ${token}` },
        ),
      );
      if (!response.ok) continue;
      sampled += 1;
      for (const metric of response.value.data ?? []) {
        if (!metric.name) continue;
        const value = metricTotal(metric);
        if (value === null) continue;
        totals.set(metric.name, (totals.get(metric.name) ?? 0) + value);
      }
    }

    if (!sampled) {
      for (const key of ['postViews', 'postEngagement', 'shares']) {
        unsupported.push({ key, reason: 'Threads media insights were unavailable for the sampled posts' });
      }
      return;
    }

    const dimensions = { source: 'threads_media', sampled };
    const postViews = totals.get('views');
    if (postViews !== undefined) {
      results.set('postViews', { key: 'postViews', value: postViews, dimensions });
    } else {
      unsupported.push({ key: 'postViews', reason: 'No media views returned for the sampled posts' });
    }

    const postParts = ['likes', 'replies', 'reposts', 'quotes']
      .map((key) => totals.get(key))
      .filter((value): value is number => value !== undefined);
    if (postParts.length) {
      results.set('postEngagement', {
        key: 'postEngagement',
        value: postParts.reduce((total, value) => total + value, 0),
        dimensions,
      });
    } else {
      unsupported.push({ key: 'postEngagement', reason: 'No media engagement returned for the sampled posts' });
    }

    const shares = totals.get('shares');
    if (shares !== undefined) {
      results.set('shares', { key: 'shares', value: shares, dimensions });
    } else {
      unsupported.push({ key: 'shares', reason: 'No media shares returned for the sampled posts' });
    }
  }
}

/* ------------------------------------------------------------------ API calls */

/** `GET /{user-id}/threads_insights` for the ranged, summed user metrics. */
async function fetchUserTotals(token: string, userId: string, range: InsightsRange): Promise<ThreadsUserTotals> {
  const since = Math.max(Math.floor(range.since.getTime() / 1000), MIN_INSIGHTS_SINCE_SECONDS);
  const until = Math.floor(range.until.getTime() / 1000);
  if (until <= since) {
    throw new IntegrationError('UPSTREAM_ERROR', 'The requested date range is outside the Threads insights window.', 400);
  }
  const body = await socialGet<{ data?: ThreadsInsightMetric[] }>(
    `${THREADS_GRAPH}/${encodeURIComponent(userId)}/threads_insights`,
    { metric: USER_METRICS.join(','), since, until },
    { authorization: `Bearer ${token}` },
  );
  const totals = new Map<string, number>();
  for (const metric of body.data ?? []) {
    if (!metric.name) continue;
    const value = metricTotal(metric);
    if (value !== null) totals.set(metric.name, value);
  }
  return { totals };
}

/** `followers_count` must be requested without `since`/`until`. */
async function fetchFollowerCount(token: string, userId: string): Promise<number> {
  const body = await socialGet<{ data?: ThreadsInsightMetric[] }>(
    `${THREADS_GRAPH}/${encodeURIComponent(userId)}/threads_insights`,
    { metric: 'followers_count' },
    { authorization: `Bearer ${token}` },
  );
  const metric = (body.data ?? []).find((entry) => entry.name === 'followers_count');
  const value = metric ? metricTotal(metric) : null;
  if (value === null) {
    throw new IntegrationError('UPSTREAM_ERROR', 'Threads did not return a follower total.', 502);
  }
  return value;
}

/**
 * Threads returns time-series metrics as `values[{value,end_time}]` and total
 * metrics as `total_value.value`. Both are reduced to a single number.
 */
function metricTotal(metric: ThreadsInsightMetric): number | null {
  const total = numberOrNull(metric.total_value?.value);
  if (total !== null) return total;
  const values = (metric.values ?? [])
    .map((bucket) => numberOrNull(bucket.value))
    .filter((value): value is number => value !== null);
  return values.length ? values.reduce((sum, value) => sum + value, 0) : null;
}

/* ------------------------------------------------------------------ helpers */

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'string' && !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}

function isAuthFailure(error: unknown): boolean {
  if (error instanceof UpstreamHttpError) {
    if (error.kind === 'AUTH') return true;
    // Threads reports token/session problems as Meta Graph numeric codes on
    // HTTP 400: 190 (access token), 102/10/200 (session/permission loss).
    return [190, 102, 10, 200].includes(Number(error.providerCode));
  }
  return indicatesRevocation(error);
}

function safeReason(error: unknown): string {
  if (error instanceof IntegrationError) return error.message;
  if (isAuthFailure(error)) return 'Permission not granted or token expired';
  if (error instanceof UpstreamHttpError && error.kind === 'RATE_LIMIT') return 'Rate limited by Threads — try again later';
  if (error instanceof UpstreamHttpError && error.httpStatus === 403) return 'Threads did not grant this insights permission';
  if (error instanceof Error) return redactProviderSecrets(error.message);
  return 'Unavailable';
}
