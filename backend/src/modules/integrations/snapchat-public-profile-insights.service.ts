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
 * Snapchat Public Profile (ORGANIC) insights.
 *
 * This service only ever calls businessapi.snapchat.com with the
 * `snapchat-profile-api` token. It never touches the Marketing API: paid
 * impressions/spend/reach live in `snapchat-ads-insights.service.ts` and the
 * two datasets are never merged.
 *
 * `GET /v1/public_profiles/{id}/stats` accepts a comma-separated `fields`
 * list and rejects the whole request if one field is unsupported for the
 * requested asset type. The full profile field set is tried first, then a
 * conservative core set, so an allowlisted app with a newer/older field
 * surface still syncs the metrics it can.
 */

const SNAPCHAT_BUSINESS_API = 'https://businessapi.snapchat.com/v1';

const PROFILE_FIELDS = [
  'VIEWS',
  'VIEWERS',
  'REPLIES',
  'INTERACTIONS',
  'SHARES',
  'SUBSCRIBERS',
  'SUBSCRIBERS_GAINED',
  'STORY_VIEWS',
  'STORY_UNIQUES',
  'STORY_SUBSCRIBES',
  'SPOTLIGHT_VIEWS',
  'SPOTLIGHT_UNIQUES',
  'SAVED_STORY_VIEWS',
] as const;

const CORE_FIELDS = ['VIEWS', 'VIEWERS', 'INTERACTIONS', 'SUBSCRIBERS', 'SUBSCRIBERS_GAINED'] as const;

const FIELD_TO_METRIC: Record<string, string> = {
  VIEWS: 'impressions',
  VIEWERS: 'reach',
  INTERACTIONS: 'engagement',
  REPLIES: 'replies',
  SHARES: 'shares',
  SUBSCRIBERS: 'followers',
  SUBSCRIBERS_GAINED: 'audienceGrowth',
  STORY_VIEWS: 'storyViews',
  STORY_UNIQUES: 'storyReach',
  STORY_SUBSCRIBES: 'storySubscribes',
  SPOTLIGHT_VIEWS: 'spotlightViews',
  SPOTLIGHT_UNIQUES: 'spotlightReach',
  SAVED_STORY_VIEWS: 'savedStoryViews',
};

const AGGREGATIONS: Record<string, string> = {
  followers: 'latest',
  impressions: 'sum',
  reach: 'sum',
  engagement: 'sum',
  engagementRate: 'latest',
  replies: 'sum',
  shares: 'sum',
  audienceGrowth: 'sum',
  storyViews: 'sum',
  storyReach: 'sum',
  storySubscribes: 'sum',
  spotlightViews: 'sum',
  spotlightReach: 'sum',
  savedStoryViews: 'sum',
};

export interface SnapchatPublicProfileSyncAccount {
  id: string;
  workspaceId: string;
  providerId: string;
  providerAccountId: string;
  displayName: string;
  product: SocialProduct;
}

@Injectable()
export class SnapchatPublicProfileInsightsService {
  constructor(private readonly prisma: PrismaService) {}

  async syncAccount(
    account: SnapchatPublicProfileSyncAccount,
    accessToken: string,
    range: InsightsRange,
  ): Promise<InsightsResult> {
    const results = new Map<string, MetricValue>();
    const unsupported: UnsupportedMetric[] = [];

    let stats: Map<string, number>;
    try {
      stats = await fetchProfileStats(accessToken, account.providerAccountId, range);
    } catch (error) {
      if (isAuthFailure(error)) {
        throw new IntegrationError(
          'REVOKED_PERMISSION',
          'Snapchat no longer grants access to this Public Profile. Please reconnect it.',
          409,
        );
      }
      throw new IntegrationError(
        'UPSTREAM_ERROR',
        `Snapchat Public Profile stats could not be loaded: ${safeReason(error)}`,
        502,
      );
    }

    for (const [field, dashboardKey] of Object.entries(FIELD_TO_METRIC)) {
      const value = stats.get(field);
      if (value === undefined) {
        unsupported.push({ key: dashboardKey, reason: `Snapchat did not return the ${field} field for this profile` });
        continue;
      }
      results.set(dashboardKey, { key: dashboardKey, value });
    }

    const interactions = results.get('engagement')?.value;
    const views = results.get('impressions')?.value;
    if (interactions !== undefined && views && views > 0) {
      results.set('engagementRate', { key: 'engagementRate', value: (interactions / views) * 100 });
    } else {
      unsupported.push({ key: 'engagementRate', reason: 'No views to base an engagement rate on' });
    }

    unsupported.push({
      key: 'audienceDemographics',
      reason: 'Snapchat Public Profile stats do not expose audience demographics through this endpoint',
    });
    unsupported.push({
      key: 'postsPublished',
      reason: 'Snapchat Public Profile stats report asset performance, not a post count',
    });

    const metrics = [...results.values()];
    await persistAccountMetrics(this.prisma, account, range, metrics, {
      jobType: 'snapchat.public_profile.insights',
      labelFor: (key) => METRIC_LABELS[key] ?? key,
      aggregationFor: (key) => AGGREGATIONS[key] ?? 'sum',
      redact: redactProviderSecrets,
      loggerLabel: 'SnapchatPublicProfileInsightsService',
      unsupported,
    });
    return { metrics, unsupported, range };
  }
}

async function fetchProfileStats(
  token: string,
  profileId: string,
  range: InsightsRange,
  fields: readonly string[] = PROFILE_FIELDS,
): Promise<Map<string, number>> {
  const { startTime, endTime } = snapchatDayRange(range);
  try {
    const body = await socialGet<SnapchatStatsResponse>(
      `${snapchatProfileStatsUrl(profileId)}`,
      {
        granularity: 'TOTAL',
        startTime,
        endTime,
        fields: fields.join(','),
      },
      { authorization: `Bearer ${token}` },
    );
    if (body.request_status && body.request_status.toUpperCase() !== 'SUCCESS') {
      throw new IntegrationError(
        'UPSTREAM_ERROR',
        'Snapchat rejected the Public Profile stats request for this account.',
        502,
      );
    }
    return parseStats(body);
  } catch (error) {
    // Only a validation/upstream failure is retried with the core set. Auth
    // failures must surface so the account is marked NEEDS_REAUTH.
    if (isAuthFailure(error)) throw error;
    if (fields === CORE_FIELDS) throw error;
    return fetchProfileStats(token, profileId, range, CORE_FIELDS);
  }
}

function snapchatProfileStatsUrl(profileId: string): string {
  return `${SNAPCHAT_BUSINESS_API}/public_profiles/${encodeURIComponent(profileId)}/stats`;
}

interface SnapchatStatsResponse {
  request_status?: string;
  assets?: Array<{
    asset_type?: string;
    timeseries?: Array<{
      fields?: Array<{
        field?: { field_name?: string; fieldName?: string; report_dimension?: string; reportDimension?: string };
        stats?: Array<{ dimension_breakdown?: string; dimensionBreakdown?: string; value?: string | number }>;
      }>;
    }>;
  }>;
}

function parseStats(body: SnapchatStatsResponse): Map<string, number> {
  const totals = new Map<string, number>();
  for (const asset of body.assets ?? []) {
    for (const series of asset.timeseries ?? []) {
      for (const entry of series.fields ?? []) {
        const name = entry.field?.field_name ?? entry.field?.fieldName;
        if (!name) continue;
        // No breakdown was requested: each `stats` array has one DEFAULT
        // entry. Summing is still correct if Snap returns several buckets.
        const value = (entry.stats ?? []).reduce((total, stat) => total + (numberOrNull(stat.value) ?? 0), 0);
        totals.set(name, (totals.get(name) ?? 0) + value);
      }
    }
  }
  return totals;
}

/**
 * Snapchat Public Profile stats only accept whole UTC days in the exact form
 * `yyyy-mm-ddT00:00:00`, and both bounds must fall within the past 90 days.
 * Keep the end at the start of the latest complete day so today's still
 * changing data is never compared with finalized history.
 */
function snapchatDayRange(range: InsightsRange): { startTime: string; endTime: string } {
  const nowDay = utcDayStart(new Date());
  let endDay = utcDayStart(range.until);
  // A partial end day is included by moving to the next day boundary, unless
  // that boundary is today/future.
  if (endDay < nowDay) endDay = new Date(endDay.getTime() + 24 * 60 * 60 * 1000);
  if (endDay > nowDay) endDay = nowDay;

  let startDay = utcDayStart(range.since);
  // The API requires end - start > 0.
  if (startDay >= endDay) startDay = new Date(endDay.getTime() - 24 * 60 * 60 * 1000);
  // The API rejects a start older than 90 days.
  const oldestDay = new Date(endDay.getTime() - 89 * 24 * 60 * 60 * 1000);
  if (startDay < oldestDay) startDay = oldestDay;

  return { startTime: snapchatDay(startDay), endTime: snapchatDay(endDay) };
}

function utcDayStart(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
}

function snapchatDay(date: Date): string {
  return `${date.toISOString().slice(0, 10)}T00:00:00`;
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
  if (error instanceof UpstreamHttpError && error.httpStatus === 403) return 'The Public Profile API is allowlist-only for this app';
  if (error instanceof Error) return redactProviderSecrets(error.message);
  return 'Unavailable';
}
