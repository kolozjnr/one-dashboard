import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { PrismaService } from '../../database/prisma.service';
import { persistAccountMetrics } from './analytics-persistence';
import { redactProviderSecrets } from './social-http.client';
import { IntegrationError, UpstreamHttpError, indicatesRevocation, type SocialProduct } from './integrations.types';
import {
  METRIC_LABELS,
  type InsightsRange,
  type InsightsResult,
  type MetricValue,
  type UnsupportedMetric,
} from './meta-insights.service';
import { linkedInGet, organizationUrn, resolveLinkedInVersion, restliDateRange, restliTimeIntervals } from './linkedin.api';

/**
 * Metrics retrieval for LinkedIn member profiles and Company Pages.
 *
 * Permission honesty rules:
 *  - The member API (`memberCreatorPostAnalytics`) is queried one metric type
 *    at a time; a type the version does not offer (or the app is not approved
 *    for) becomes an `unsupported[]` entry, not a failed sync.
 *  - The Page APIs are separate products. A 403 from LinkedIn is treated as
 *    "permission not granted for this metric", never as a revoked token — only
 *    a 401 moves the account to NEEDS_REAUTH.
 *  - LinkedIn has no post count / deduplicated range reach for Pages: those
 *    metrics are declared unsupported with a reason instead of being invented.
 *  - Follower totals use `networkSizes` (follower statistics no longer returns
 *    `totalFollowerCounts`).
 */

const MEMBER_UNSUPPORTED = 'Not exposed by the LinkedIn member analytics API';

interface MemberSpec {
  /** Dashboard metric key. */
  key: string;
  /** `memberCreatorPostAnalytics.queryType`. */
  queryType: string;
}

const MEMBER_SPECS: MemberSpec[] = [
  { key: 'impressions', queryType: 'IMPRESSION' },
  { key: 'reach', queryType: 'MEMBERS_REACHED' },
  { key: 'reactions', queryType: 'REACTION' },
  { key: 'comments', queryType: 'COMMENT' },
  { key: 'shares', queryType: 'RESHARE' },
  { key: 'saves', queryType: 'POST_SAVE' },
  { key: 'linkClicks', queryType: 'LINK_CLICKS' },
  { key: 'profileVisits', queryType: 'PROFILE_VIEW_FROM_CONTENT' },
  { key: 'followerGrowth', queryType: 'FOLLOWER_GAINED_FROM_CONTENT' },
];

const ENGAGEMENT_PARTS = ['REACTION', 'COMMENT', 'RESHARE', 'POST_SAVE', 'LINK_CLICKS'] as const;

const AGGREGATIONS: Record<string, string> = {
  followers: 'latest',
  impressions: 'sum',
  reach: 'sum',
  engagement: 'sum',
  engagementRate: 'latest',
  reactions: 'sum',
  comments: 'sum',
  shares: 'sum',
  saves: 'sum',
  linkClicks: 'sum',
  clicks: 'sum',
  profileVisits: 'sum',
  followerGrowth: 'sum',
  audienceGrowth: 'sum',
  pageVisitors: 'sum',
};

export interface LinkedInSyncAccount {
  id: string;
  workspaceId: string;
  providerId: string;
  providerAccountId: string;
  displayName: string;
  product: SocialProduct;
}

type Track = <T>(factory: () => Promise<T>) => Promise<{ ok: true; value: T } | { ok: false; reason: string }>;

@Injectable()
export class LinkedInInsightsService {
  private readonly version: string;

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService,
  ) {
    this.version = resolveLinkedInVersion(config.get<string>('LINKEDIN_API_VERSION'));
  }

  async syncAccount(account: LinkedInSyncAccount, accessToken: string, range: InsightsRange): Promise<InsightsResult> {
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
        return { ok: false, reason: this.safeReason(error) };
      }
    };

    if (account.product === 'linkedin_page') {
      await this.syncOrganization(account, accessToken, range, results, unsupported, track);
    } else {
      await this.syncMember(account, accessToken, range, results, unsupported, track);
    }

    if (attempts > 0 && results.size === 0 && authFailures === attempts) {
      throw new IntegrationError(
        'REVOKED_PERMISSION',
        'LinkedIn no longer grants access to this account. Please reconnect it.',
        409,
      );
    }

    const metrics = [...results.values()];
    await this.persist(account, range, metrics, unsupported);
    return { metrics, unsupported, range };
  }

  // --- member profile --------------------------------------------------------

  private async syncMember(
    account: LinkedInSyncAccount,
    token: string,
    range: InsightsRange,
    results: Map<string, MetricValue>,
    unsupported: UnsupportedMetric[],
    track: Track,
  ): Promise<void> {
    const followers = await track(() => this.memberFollowersCount(token));
    if (followers.ok) {
      if (followers.value === null) unsupported.push({ key: 'followers', reason: 'No follower total returned' });
      else results.set('followers', { key: 'followers', value: followers.value });
    } else {
      unsupported.push({ key: 'followers', reason: followers.reason });
    }

    const counts = new Map<string, number>();
    for (const spec of MEMBER_SPECS) {
      const response = await track(() => this.memberQueryType(token, spec.queryType, range));
      if (response.ok) {
        if (response.value === null) {
          unsupported.push({ key: spec.key, reason: 'No data returned for this period' });
        } else {
          counts.set(spec.queryType, response.value);
          results.set(spec.key, { key: spec.key, value: response.value });
        }
      } else {
        unsupported.push({ key: spec.key, reason: response.reason });
      }
    }

    const parts = ENGAGEMENT_PARTS.map((type) => counts.get(type)).filter((value): value is number => value !== undefined);
    if (parts.length) {
      results.set('engagement', { key: 'engagement', value: parts.reduce((sum, value) => sum + value, 0) });
    } else {
      unsupported.push({ key: 'engagement', reason: 'No engagement metrics returned for this period' });
    }

    unsupported.push({
      key: 'postsPublished',
      reason: `${MEMBER_UNSUPPORTED} as a post count (use the post-level analytics instead)`,
    });
    unsupported.push({
      key: 'audienceGrowth',
      reason: 'LinkedIn returns only a current follower total; net growth needs stored history across syncs',
    });
  }

  /** `GET /rest/memberFollowersCount?q=me`. */
  private async memberFollowersCount(token: string): Promise<number | null> {
    const body = await linkedInGet<{
      firstDegreeSize?: number;
      followerCount?: number;
      totalFollowerCount?: number;
    }>('/rest/memberFollowersCount', { q: 'me' }, token, this.version);
    return numberOrNull(body.firstDegreeSize ?? body.followerCount ?? body.totalFollowerCount);
  }

  /**
   * `memberCreatorPostAnalytics?q=me&queryType=…&aggregation=TOTAL` totals one
   * metric type across every post the member created in the range.
   */
  private async memberQueryType(token: string, queryType: string, range: InsightsRange): Promise<number | null> {
    const body = await linkedInGet<{ elements?: Array<{ count?: number }> }>(
      '/rest/memberCreatorPostAnalytics',
      {
        q: 'me',
        queryType,
        aggregation: 'TOTAL',
        dateRange: restliDateRange(range.since, range.until),
      },
      token,
      this.version,
    );
    if (!body.elements?.length) return null;
    return body.elements.reduce((total, element) => total + (numberOrNull(element.count) ?? 0), 0);
  }

  // --- organization page -----------------------------------------------------

  private async syncOrganization(
    account: LinkedInSyncAccount,
    token: string,
    range: InsightsRange,
    results: Map<string, MetricValue>,
    unsupported: UnsupportedMetric[],
    track: Track,
  ): Promise<void> {
    const organization = organizationUrn(account.providerAccountId);

    // Followers: networkSizes (the follower-statistics endpoint no longer
    // returns totalFollowerCounts).
    const followers = await track(async () => {
      const body = await linkedInGet<{ firstDegreeSize?: number }>(
        `/rest/networkSizes/${encodeURIComponent(organization)}`,
        { edgeType: 'COMPANY_FOLLOWED_BY_MEMBER' },
        token,
        this.version,
      );
      return numberOrNull(body.firstDegreeSize);
    });
    if (followers.ok) {
      if (followers.value === null) unsupported.push({ key: 'followers', reason: 'No follower total returned' });
      else results.set('followers', { key: 'followers', value: followers.value });
    } else {
      unsupported.push({ key: 'followers', reason: followers.reason });
    }

    // Share statistics: impressions/clicks/reactions/comments/shares.
    const shares = await track(() => this.organizationShareStatistics(token, organization, range));
    if (shares.ok) {
      const stats = shares.value;
      if (!stats) {
        for (const key of ['impressions', 'clicks', 'reactions', 'comments', 'shares', 'engagement', 'engagementRate']) {
          unsupported.push({ key, reason: 'No share statistics returned for this period' });
        }
      } else {
        results.set('impressions', { key: 'impressions', value: stats.impressions });
        results.set('clicks', { key: 'clicks', value: stats.clicks });
        results.set('reactions', { key: 'reactions', value: stats.reactions });
        results.set('comments', { key: 'comments', value: stats.comments });
        results.set('shares', { key: 'shares', value: stats.shares });
        const engagement = stats.reactions + stats.comments + stats.shares + stats.clicks;
        results.set('engagement', { key: 'engagement', value: engagement });
        if (stats.impressions > 0) {
          results.set('engagementRate', {
            key: 'engagementRate',
            value: (engagement / stats.impressions) * 100,
          });
        } else {
          unsupported.push({ key: 'engagementRate', reason: 'No impressions to base an engagement rate on' });
        }
      }
    } else {
      for (const key of ['impressions', 'clicks', 'reactions', 'comments', 'shares', 'engagement', 'engagementRate']) {
        unsupported.push({ key, reason: shares.reason });
      }
    }

    // Range-unique reach is not exposed: LinkedIn returns unique impressions
    // per day, and summing daily uniques is not a deduplicated range reach.
    unsupported.push({
      key: 'reach',
      reason: 'LinkedIn reports unique impressions per day only; a deduplicated range reach is not available',
    });

    // Page views.
    const pageViews = await track(() => this.organizationPageViews(token, organization, range));
    if (pageViews.ok) {
      if (pageViews.value === null) unsupported.push({ key: 'pageVisitors', reason: 'No page-view data returned for this period' });
      else results.set('pageVisitors', { key: 'pageVisitors', value: pageViews.value });
    } else {
      unsupported.push({ key: 'pageVisitors', reason: pageViews.reason });
    }

    // Follower gains (organic + paid).
    const gains = await track(() => this.organizationFollowerGains(token, organization, range));
    if (gains.ok) {
      if (gains.value === null) {
        unsupported.push({ key: 'followerGrowth', reason: 'No follower-gain data returned for this period' });
        unsupported.push({ key: 'audienceGrowth', reason: 'No follower-gain data returned for this period' });
      } else {
        results.set('followerGrowth', { key: 'followerGrowth', value: gains.value });
        results.set('audienceGrowth', { key: 'audienceGrowth', value: gains.value });
      }
    } else {
      unsupported.push({ key: 'followerGrowth', reason: gains.reason });
      unsupported.push({ key: 'audienceGrowth', reason: gains.reason });
    }

    unsupported.push({
      key: 'postsPublished',
      reason: 'Not exposed by the LinkedIn organization analytics API',
    });
  }

  private async organizationShareStatistics(
    token: string,
    organization: string,
    range: InsightsRange,
  ): Promise<{ impressions: number; clicks: number; reactions: number; comments: number; shares: number } | null> {
    const body = await linkedInGet<{
      elements?: Array<{
        totalShareStatistics?: {
          impressionCount?: number;
          clickCount?: number;
          likeCount?: number;
          commentCount?: number;
          shareCount?: number;
        };
      }>;
    }>(
      '/rest/organizationalEntityShareStatistics',
      {
        q: 'organizationalEntity',
        organizationalEntity: organization,
        timeIntervals: restliTimeIntervals(range.since, range.until),
      },
      token,
      this.version,
    );
    const elements = body.elements ?? [];
    if (!elements.length) return null;
    const totals = { impressions: 0, clicks: 0, reactions: 0, comments: 0, shares: 0 };
    let seen = false;
    for (const element of elements) {
      const stats = element.totalShareStatistics;
      if (!stats) continue;
      seen = true;
      totals.impressions += numberOrNull(stats.impressionCount) ?? 0;
      totals.clicks += numberOrNull(stats.clickCount) ?? 0;
      totals.reactions += numberOrNull(stats.likeCount) ?? 0;
      totals.comments += numberOrNull(stats.commentCount) ?? 0;
      totals.shares += numberOrNull(stats.shareCount) ?? 0;
    }
    return seen ? totals : null;
  }

  /** `GET /rest/organizationPageStatistics?q=organization`. */
  private async organizationPageViews(token: string, organization: string, range: InsightsRange): Promise<number | null> {
    const body = await linkedInGet<{
      elements?: Array<{
        totalPageStatistics?: { views?: { allPageViews?: { pageViews?: number } } };
      }>;
    }>(
      '/rest/organizationPageStatistics',
      {
        q: 'organization',
        organization,
        timeIntervals: restliTimeIntervals(range.since, range.until),
      },
      token,
      this.version,
    );
    const elements = body.elements ?? [];
    if (!elements.length) return null;
    let total = 0;
    let seen = false;
    for (const element of elements) {
      const pageViews = element.totalPageStatistics?.views?.allPageViews?.pageViews;
      if (pageViews === undefined) continue;
      seen = true;
      total += numberOrNull(pageViews) ?? 0;
    }
    return seen ? total : null;
  }

  /** `GET /rest/organizationalEntityFollowerStatistics` (time-bound). */
  private async organizationFollowerGains(token: string, organization: string, range: InsightsRange): Promise<number | null> {
    const body = await linkedInGet<{
      elements?: Array<{
        followerGains?: { organicFollowerGain?: number; paidFollowerGain?: number };
      }>;
    }>(
      '/rest/organizationalEntityFollowerStatistics',
      {
        q: 'organizationalEntity',
        organizationalEntity: organization,
        timeIntervals: restliTimeIntervals(range.since, range.until),
      },
      token,
      this.version,
    );
    const elements = body.elements ?? [];
    if (!elements.length) return null;
    let total = 0;
    let seen = false;
    for (const element of elements) {
      if (!element.followerGains) continue;
      seen = true;
      total += numberOrNull(element.followerGains.organicFollowerGain) ?? 0;
      total += numberOrNull(element.followerGains.paidFollowerGain) ?? 0;
    }
    return seen ? total : null;
  }

  // --- persistence -----------------------------------------------------------

  private async persist(
    account: LinkedInSyncAccount,
    range: InsightsRange,
    metrics: MetricValue[],
    unsupported: UnsupportedMetric[],
  ): Promise<void> {
    await persistAccountMetrics(this.prisma, account, range, metrics, {
      jobType: 'linkedin.insights',
      labelFor: (key) => METRIC_LABELS[key] ?? key,
      aggregationFor: (key) => AGGREGATIONS[key] ?? 'sum',
      redact: redactProviderSecrets,
      loggerLabel: 'LinkedInInsightsService',
      unsupported,
    });
  }

  private safeReason(error: unknown): string {
    if (error instanceof IntegrationError) return error.message;
    if (isAuthFailure(error)) return 'Permission not granted or token expired';
    if (isRateLimit(error)) return 'Rate limited by LinkedIn — try again later';
    if (isPermissionError(error)) return 'Permission not granted for this LinkedIn metric';
    if (error instanceof Error) return redactProviderSecrets(error.message);
    return 'Unavailable';
  }
}

/**
 * LinkedIn answers a missing product/permission with 403, which must NOT be
 * confused with a revoked token (401). Only a 401 is an auth failure.
 */
function isAuthFailure(error: unknown): boolean {
  if (error instanceof UpstreamHttpError) return error.kind === 'AUTH' && error.httpStatus !== 403;
  return indicatesRevocation(error);
}

function isPermissionError(error: unknown): boolean {
  return error instanceof UpstreamHttpError && error.httpStatus === 403;
}

function isRateLimit(error: unknown): boolean {
  return typeof error === 'object' && error !== null && 'kind' in error && (error as { kind?: string }).kind === 'RATE_LIMIT';
}

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'string' && !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
}
