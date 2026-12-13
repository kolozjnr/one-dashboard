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

/**
 * Snapchat Marketing/Ads insights.
 *
 * This service only ever calls adsapi.snapchat.com with the
 * `snapchat-marketing-api` token. It reports ADVERTISER performance — spend,
 * paid impressions, paid reach, clicks/swipes, conversions and video views.
 * Organic Public Profile metrics (subscribers, story views, profile views)
 * live in `snapchat-public-profile-insights.service.ts` and are never merged
 * into this snapshot, because Marketing API access does not grant organic
 * Snap analytics access.
 *
 * Spend arrives in micro-currency (1/1,000,000 of the account currency) and is
 * converted to whole currency units here.
 */

const SNAPCHAT_ADS_API = 'https://adsapi.snapchat.com/v1';
const MICRO_CURRENCY = 1_000_000;

/**
 * Only fields confirmed for ad-account measurement are requested. Snap rejects
 * the whole stats request when one field is invalid for the entity, so this
 * list stays deliberately conservative.
 */
const AD_FIELDS = [
  'impressions',
  'spend',
  'swipes',
  'uniques',
  'conversion_purchases',
  'video_views',
] as const;

const AGGREGATIONS: Record<string, string> = {
  impressions: 'sum',
  reach: 'sum',
  clicks: 'sum',
  conversions: 'sum',
  videoViews: 'sum',
  adSpend: 'sum',
  engagementRate: 'latest',
};

export interface SnapchatAdsSyncAccount {
  id: string;
  workspaceId: string;
  providerId: string;
  providerAccountId: string;
  displayName: string;
  product: SocialProduct;
}

@Injectable()
export class SnapchatAdsInsightsService {
  constructor(private readonly prisma: PrismaService) {}

  async syncAccount(account: SnapchatAdsSyncAccount, accessToken: string, range: InsightsRange): Promise<InsightsResult> {
    const results = new Map<string, MetricValue>();
    const unsupported: UnsupportedMetric[] = [];

    let stats: Map<string, number>;
    try {
      stats = await fetchAdAccountStats(accessToken, account.providerAccountId, range);
    } catch (error) {
      if (isAuthFailure(error)) {
        throw new IntegrationError(
          'REVOKED_PERMISSION',
          'Snapchat no longer grants access to this ad account. Please reconnect it.',
          409,
        );
      }
      throw new IntegrationError(
        'UPSTREAM_ERROR',
        `Snapchat ad stats could not be loaded: ${safeReason(error)}`,
        502,
      );
    }

    const impressions = stats.get('impressions');
    if (impressions !== undefined) {
      results.set('impressions', { key: 'impressions', value: impressions });
    } else {
      unsupported.push({ key: 'impressions', reason: 'Snapchat did not return paid impressions for this period' });
    }

    const spendMicro = stats.get('spend');
    if (spendMicro !== undefined) {
      results.set('adSpend', { key: 'adSpend', value: spendMicro / MICRO_CURRENCY });
    } else {
      unsupported.push({ key: 'adSpend', reason: 'Snapchat did not return spend for this period' });
    }

    const swipes = stats.get('swipes');
    if (swipes !== undefined) {
      results.set('clicks', { key: 'clicks', value: swipes });
    } else {
      unsupported.push({ key: 'clicks', reason: 'Snapchat did not return clicks/swipes for this period' });
    }

    const uniques = stats.get('uniques');
    if (uniques !== undefined) {
      results.set('reach', { key: 'reach', value: uniques });
    } else {
      unsupported.push({ key: 'reach', reason: 'Snapchat did not return paid reach for this period' });
    }

    const conversions = stats.get('conversion_purchases');
    if (conversions !== undefined) {
      results.set('conversions', { key: 'conversions', value: conversions });
    } else {
      unsupported.push({ key: 'conversions', reason: 'Snapchat did not return purchase conversions for this period' });
    }

    const videoViews = stats.get('video_views');
    if (videoViews !== undefined) {
      results.set('videoViews', { key: 'videoViews', value: videoViews });
    } else {
      unsupported.push({ key: 'videoViews', reason: 'Snapchat did not return video views for this period' });
    }

    if (impressions && swipes !== undefined && impressions > 0) {
      results.set('engagementRate', { key: 'engagementRate', value: (swipes / impressions) * 100 });
    } else {
      unsupported.push({ key: 'engagementRate', reason: 'No paid impressions to base a swipe rate on' });
    }

    // Advertising reach is not an organic audience. Keep the boundary explicit
    // so an ad account never appears to report profile followers.
    unsupported.push({
      key: 'followers',
      reason: 'This is a Snapchat ad account; organic subscriber counts come from the Public Profile product',
    });
    unsupported.push({
      key: 'audienceGrowth',
      reason: 'Snapchat ad stats report paid reach, not organic follower growth',
    });
    unsupported.push({
      key: 'engagement',
      reason: 'Snapchat Marketing API reports clicks/swipes and conversions, not an organic engagement total',
    });

    const metrics = [...results.values()];
    await persistAccountMetrics(this.prisma, account, range, metrics, {
      jobType: 'snapchat.ads.insights',
      labelFor: (key) => METRIC_LABELS[key] ?? key,
      aggregationFor: (key) => AGGREGATIONS[key] ?? 'sum',
      redact: redactProviderSecrets,
      loggerLabel: 'SnapchatAdsInsightsService',
      unsupported,
    });
    return { metrics, unsupported, range };
  }
}

async function fetchAdAccountStats(
  token: string,
  adAccountId: string,
  range: InsightsRange,
): Promise<Map<string, number>> {
  const body = await socialGet<{
    request_status?: string;
    total_stats?: Array<{
      sub_request_status?: string;
      total_stat?: { stats?: Record<string, unknown> };
    }>;
  }>(
    `${SNAPCHAT_ADS_API}/adaccounts/${encodeURIComponent(adAccountId)}/stats`,
    {
      granularity: 'TOTAL',
      start_time: snapchatIsoTime(range.since),
      end_time: snapchatIsoTime(range.until),
      fields: AD_FIELDS.join(','),
    },
    { authorization: `Bearer ${token}` },
  );

  if (body.request_status && body.request_status.toUpperCase() !== 'SUCCESS') {
    throw new IntegrationError(
      'UPSTREAM_ERROR',
      'Snapchat rejected the ad stats request for this ad account.',
      502,
    );
  }

  const totals = new Map<string, number>();
  for (const entry of body.total_stats ?? []) {
    for (const [key, raw] of Object.entries(entry.total_stat?.stats ?? {})) {
      if (!AD_FIELDS.includes(key as (typeof AD_FIELDS)[number])) continue;
      const value = numberOrNull(raw);
      if (value === null) continue;
      totals.set(key, (totals.get(key) ?? 0) + value);
    }
  }
  return totals;
}

function snapchatIsoTime(date: Date): string {
  return date.toISOString();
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
  if (error instanceof UpstreamHttpError && error.kind === 'RATE_LIMIT') return 'Rate limited by Snapchat — try again later';
  if (error instanceof UpstreamHttpError && error.httpStatus === 403) {
    return 'The Marketing API requires an advertiser role and app access';
  }
  if (error instanceof Error) return redactProviderSecrets(error.message);
  return 'Unavailable';
}
