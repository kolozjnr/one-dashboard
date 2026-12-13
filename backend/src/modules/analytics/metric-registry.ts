import type { SocialProduct } from '../integrations/integrations.types';

/**
 * Canonical metrics registry.
 *
 * One definition per *meaning*, not per provider field. A metric declared here
 * can be reported by several platforms only when its meaning is the same; the
 * per-platform support entry records the provider field, the eligible account
 * types and any source-specific caveat. Metrics that look similar but mean
 * different things are deliberately separate:
 *
 *   - `views` (plays) is not `impressions` (servings);
 *   - `videoViews` / `postViews` / `reelPlays` are their platform's own counters;
 *   - `reach` is platform-reported and is never deduplicated across platforms;
 *   - `likes` is not `reactions`, `comments` is not `replies`;
 *   - `followers` keeps follower/subscriber source meaning.
 *
 * The registry is pure data and pure functions. It never fetches, persists or
 * invents a value; absent metrics stay absent.
 */

/** Backend product keys plus the website property source. */
export type MetricPlatform = SocialProduct | 'website';

export type MetricCategory =
  | 'audience'
  | 'delivery'
  | 'engagement'
  | 'content'
  | 'traffic'
  | 'conversion'
  | 'monetization'
  | 'inventory'
  | 'demographics'
  | 'other';

export type MetricDataType = 'count' | 'rate' | 'duration' | 'currency' | 'categorical';

export type MetricUnit =
  | 'count'
  | 'followers'
  | 'impressions'
  | 'views'
  | 'interactions'
  | 'visits'
  | 'clicks'
  | 'percent'
  | 'seconds'
  | 'hours'
  | 'currency'
  | 'items'
  | 'messages'
  | 'text';

/**
 * How stored observations roll up into a period value.
 * - latest: a point-in-time total (followers, inventory).
 * - sum: events counted within the period (views, likes).
 * - delta: change between the first and last observation (growth).
 * - average / weighted_average: durations and rates.
 * - ratio: derived numerator/denominator, never summed.
 * - none: categorical data that has no numeric roll-up.
 */
export type MetricAggregation =
  | 'latest'
  | 'sum'
  | 'delta'
  | 'average'
  | 'weighted_average'
  | 'ratio'
  | 'none';

export type MetricAvailability = 'available' | 'conditional' | 'derived' | 'unavailable';

export type MetricVisualization =
  | 'number'
  | 'compact'
  | 'percent'
  | 'decimal'
  | 'duration'
  | 'currency'
  | 'text';

export type ComparisonSupport = 'none' | 'period_over_period' | 'platform' | 'both';

/** `common` metrics may be combined across platforms; `platform` may not. */
export type MetricScope = 'common' | 'platform' | 'non_social';

export interface MetricPlatformSupport {
  /** Account types that can report this metric on this platform. `*` means any. */
  accountTypes: string[];
  availability?: MetricAvailability;
  /** Provider field(s) this metric is read from, for traceability. */
  providerMetrics?: string[];
  /** A source-specific caveat shown next to the metric. */
  notes?: string;
  /** Engagement-rate basis for this platform (engagementRate only). */
  engagementRateFormula?: string;
}

export interface MetricDefinition {
  id: string;
  displayName: string;
  description: string;
  category: MetricCategory;
  dataType: MetricDataType;
  unit: MetricUnit;
  currencyCode?: string;
  aggregation: MetricAggregation;
  visualization: MetricVisualization;
  comparisonSupport: ComparisonSupport;
  scope: MetricScope;
  /** Platforms that can report the metric, in registry order. */
  platforms: MetricPlatform[];
  /** Unique union of eligible account types across those platforms. */
  supportedAccountTypes: string[];
  availability: MetricAvailability;
  platformSupport: Partial<Record<MetricPlatform, MetricPlatformSupport>>;
  /** Documented formula for derived metrics (growth, engagement rate). */
  formula?: string;
  notes?: string;
  /** Alternate provider/dashboard ids that resolve to this definition. */
  aliases?: string[];
}

export interface ResolvedMetricDefinition extends MetricDefinition {
  registered: boolean;
  /** The id the caller asked for (may be an alias). */
  requestedId: string;
  /** Canonical id to persist. Aliases resolve to their target. */
  canonicalId: string;
}

export const METRIC_PLATFORMS: MetricPlatform[] = [
  'instagram',
  'facebook',
  'tiktok',
  'tiktok_business',
  'x',
  'youtube',
  'linkedin',
  'linkedin_page',
  'pinterest',
  'threads',
  'snapchat_public_profile',
  'snapchat_ads',
  'spotify',
  'slack',
  'website',
];

export const METRIC_PLATFORM_LABELS: Record<MetricPlatform, string> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  tiktok: 'TikTok',
  tiktok_business: 'TikTok for Business',
  x: 'X',
  youtube: 'YouTube',
  linkedin: 'LinkedIn member',
  linkedin_page: 'LinkedIn Page',
  pinterest: 'Pinterest',
  threads: 'Threads',
  snapchat_public_profile: 'Snapchat Public Profile',
  snapchat_ads: 'Snapchat Ads',
  spotify: 'Spotify',
  slack: 'Slack',
  website: 'Website',
};

/** Stable account-type labels used by discovery/authorization. */
export const ACCOUNT_TYPES = {
  instagramBusiness: 'instagram_business',
  instagramCreator: 'instagram_creator',
  facebookPage: 'facebook_page',
  tiktokCreator: 'tiktok_creator',
  tiktokAdvertiser: 'tiktok_business_advertiser',
  xUser: 'x_user',
  youtubeChannel: 'youtube_channel',
  linkedinMember: 'linkedin_member',
  linkedinOrganization: 'linkedin_organization',
  pinterestAccount: 'pinterest_account',
  pinterestAdAccount: 'pinterest_ad_account',
  threadsUser: 'threads_user',
  snapchatPublicProfile: 'snapchat_public_profile',
  snapchatAdAccount: 'snapchat_ad_account',
  spotifyUser: 'spotify_user',
  slackWorkspace: 'slack_workspace',
  websiteProperty: 'website_property',
} as const;

type SupportMap = Partial<Record<MetricPlatform, MetricPlatformSupport>>;

interface DefinitionInput {
  id: string;
  displayName: string;
  description: string;
  category: MetricCategory;
  dataType: MetricDataType;
  unit: MetricUnit;
  currencyCode?: string;
  aggregation: MetricAggregation;
  visualization: MetricVisualization;
  comparisonSupport?: ComparisonSupport;
  scope: MetricScope;
  availability?: MetricAvailability;
  platformSupport: SupportMap;
  formula?: string;
  notes?: string;
  aliases?: string[];
}

function support(
  accountTypes: string[],
  options: Omit<MetricPlatformSupport, 'accountTypes'> = {},
): MetricPlatformSupport {
  return { accountTypes, ...options };
}

function defineMetric(input: DefinitionInput): MetricDefinition {
  const platforms = METRIC_PLATFORMS.filter((platform) => input.platformSupport[platform] !== undefined);
  const supportedAccountTypes = [
    ...new Set(platforms.flatMap((platform) => input.platformSupport[platform]?.accountTypes ?? [])),
  ].sort();
  return {
    id: input.id,
    displayName: input.displayName,
    description: input.description,
    category: input.category,
    dataType: input.dataType,
    unit: input.unit,
    ...(input.currencyCode ? { currencyCode: input.currencyCode } : {}),
    aggregation: input.aggregation,
    visualization: input.visualization,
    comparisonSupport: input.comparisonSupport ?? (input.scope === 'common' ? 'both' : 'period_over_period'),
    scope: input.scope,
    platforms,
    supportedAccountTypes,
    availability: input.availability ?? 'available',
    platformSupport: input.platformSupport,
    ...(input.formula ? { formula: input.formula } : {}),
    ...(input.notes ? { notes: input.notes } : {}),
    ...(input.aliases ? { aliases: input.aliases } : {}),
  };
}

const IG = [ACCOUNT_TYPES.instagramBusiness, ACCOUNT_TYPES.instagramCreator];
const FB = [ACCOUNT_TYPES.facebookPage];
const TT = [ACCOUNT_TYPES.tiktokCreator];
const TTB = [ACCOUNT_TYPES.tiktokAdvertiser];
const X = [ACCOUNT_TYPES.xUser];
const YT = [ACCOUNT_TYPES.youtubeChannel];
const LI = [ACCOUNT_TYPES.linkedinMember];
const LIP = [ACCOUNT_TYPES.linkedinOrganization];
const PIN = [ACCOUNT_TYPES.pinterestAccount];
const PIN_ADS = [ACCOUNT_TYPES.pinterestAdAccount];
const TH = [ACCOUNT_TYPES.threadsUser];
const SCP = [ACCOUNT_TYPES.snapchatPublicProfile];
const SCA = [ACCOUNT_TYPES.snapchatAdAccount];
const SPOT = [ACCOUNT_TYPES.spotifyUser];
const SLACK = [ACCOUNT_TYPES.slackWorkspace];
const WEB = [ACCOUNT_TYPES.websiteProperty];

/** Chart/API grouping order; it is not a claim that every platform supports everything. */
export const COMMON_METRIC_IDS = [
  'followers',
  'followerGrowth',
  'impressions',
  'views',
  'reach',
  'likes',
  'comments',
  'shares',
  'saves',
  'engagement',
  'engagementRate',
  'clicks',
  'profileVisits',
  'postsPublished',
  'conversions',
  'adSpend',
] as const;

const DEFINITIONS: MetricDefinition[] = [
  /* ----------------------------------------------------------------- common */
  defineMetric({
    id: 'followers',
    displayName: 'Followers / Subscribers',
    description:
      'Platform-reported audience size at the end of the period. Follower and subscriber totals keep their original source meaning; counts are never deduplicated across accounts or platforms.',
    category: 'audience',
    dataType: 'count',
    unit: 'followers',
    aggregation: 'latest',
    visualization: 'compact',
    comparisonSupport: 'both',
    scope: 'common',
    notes: 'A YouTube subscriber is not an Instagram follower. Do not treat a blended total as a deduplicated audience.',
    platformSupport: {
      instagram: support(IG, { providerMetrics: ['follower_count'] }),
      facebook: support(FB, { providerMetrics: ['fan_count', 'followers_count'] }),
      tiktok: support(TT, { providerMetrics: ['follower_count'] }),
      tiktok_business: support(TTB, { providerMetrics: ['follower_count'] }),
      x: support(X, { providerMetrics: ['followers_count'] }),
      youtube: support(YT, { providerMetrics: ['subscriberCount'] }),
      linkedin: support(LI, { providerMetrics: ['followerCount'] }),
      linkedin_page: support(LIP, { providerMetrics: ['followerCount'] }),
      pinterest: support(PIN, { providerMetrics: ['follower_count'] }),
      threads: support(TH, { providerMetrics: ['followers_count'] }),
      snapchat_public_profile: support(SCP, { providerMetrics: ['SUBSCRIBERS'] }),
    },
  }),
  defineMetric({
    id: 'followerGrowth',
    displayName: 'Follower Growth',
    description:
      'Net follower/subscriber change during the period. Derived from stored follower history, or read from a provider that reports the delta directly.',
    category: 'audience',
    dataType: 'count',
    unit: 'followers',
    aggregation: 'delta',
    visualization: 'number',
    scope: 'common',
    availability: 'derived',
    formula: 'latestFollowers - earliestFollowers (per account, summed only across accounts that report both ends)',
    aliases: ['audienceGrowth'],
    notes: 'A single follower total cannot produce growth; history across syncs is required unless the provider reports the delta.',
    platformSupport: {
      youtube: support(YT, { availability: 'available', providerMetrics: ['subscribersGained', 'subscribersLost'] }),
      linkedin: support(LI, { availability: 'available', providerMetrics: ['FOLLOWER_GAINED_FROM_CONTENT'] }),
      linkedin_page: support(LIP, { availability: 'available', providerMetrics: ['FOLLOWER_GAINED_FROM_CONTENT'] }),
      snapchat_public_profile: support(SCP, { availability: 'available', providerMetrics: ['SUBSCRIBERS_GAINED'] }),
      tiktok_business: support(TTB, { availability: 'derived' }),
      threads: support(TH, { availability: 'derived' }),
      instagram: support(IG, { availability: 'derived' }),
      facebook: support(FB, { availability: 'derived' }),
      tiktok: support(TT, { availability: 'derived' }),
      x: support(X, { availability: 'derived' }),
      pinterest: support(PIN, { availability: 'derived' }),
    },
  }),
  defineMetric({
    id: 'impressions',
    displayName: 'Impressions',
    description:
      'Number of times content was served or displayed. Impressions are not video plays; a video view is tracked separately.',
    category: 'delivery',
    dataType: 'count',
    unit: 'impressions',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'common',
    platformSupport: {
      instagram: support(IG, { providerMetrics: ['impressions', 'plays'] }),
      facebook: support(FB, { providerMetrics: ['page_impressions'] }),
      tiktok_business: support(TTB, { providerMetrics: ['impressions'] }),
      x: support(X, { providerMetrics: ['impression_count', 'non_public_impressions'] }),
      youtube: support(YT, { providerMetrics: ['impressions'], notes: 'YouTube reports thumbnail impressions, not video plays.' }),
      linkedin: support(LI, { providerMetrics: ['IMPRESSION'] }),
      linkedin_page: support(LIP, { providerMetrics: ['IMPRESSION'] }),
      pinterest: support(PIN, { providerMetrics: ['IMPRESSION'] }),
      snapchat_public_profile: support(SCP, { providerMetrics: ['VIEWS'] }),
      snapchat_ads: support(SCA, { providerMetrics: ['impressions'] }),
    },
  }),
  defineMetric({
    id: 'views',
    displayName: 'Views',
    description:
      'Plays or views reported by the platform. A view is not an impression unless the provider explicitly defines it that way.',
    category: 'delivery',
    dataType: 'count',
    unit: 'views',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'common',
    platformSupport: {
      tiktok: support(TT, { providerMetrics: ['viewCount'] }),
      youtube: support(YT, { providerMetrics: ['views'] }),
      threads: support(TH, { providerMetrics: ['views'] }),
    },
  }),
  defineMetric({
    id: 'reach',
    displayName: 'Reach',
    description:
      'Platform-reported unique audience for the period. Reach is not deduplicated across accounts or platforms; a blended reach is a sum of platform-reported uniques, not a unique-person count.',
    category: 'delivery',
    dataType: 'count',
    unit: 'views',
    aggregation: 'latest',
    visualization: 'compact',
    scope: 'common',
    notes: 'Reach is not necessarily unique users across platforms, and daily uniques cannot be safely added into a multi-day unique total.',
    platformSupport: {
      instagram: support(IG, { providerMetrics: ['reach'] }),
      facebook: support(FB, { providerMetrics: ['page_impressions_unique'] }),
      linkedin: support(LI, { providerMetrics: ['MEMBERS_REACHED'] }),
      linkedin_page: support(LIP, { providerMetrics: ['MEMBERS_REACHED'] }),
      snapchat_public_profile: support(SCP, { providerMetrics: ['VIEWERS'] }),
      snapchat_ads: support(SCA, { providerMetrics: ['reach'] }),
    },
  }),
  defineMetric({
    id: 'likes',
    displayName: 'Likes',
    description: 'Likes reported by the platform. Platform reactions that are not likes are kept as their own metric.',
    category: 'engagement',
    dataType: 'count',
    unit: 'interactions',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'common',
    platformSupport: {
      instagram: support(IG, { providerMetrics: ['likes'] }),
      tiktok: support(TT, { providerMetrics: ['likeCount'] }),
      tiktok_business: support(TTB, { providerMetrics: ['likes'] }),
      x: support(X, { providerMetrics: ['like_count'] }),
      youtube: support(YT, { providerMetrics: ['likes'] }),
      threads: support(TH, { providerMetrics: ['likes'] }),
    },
  }),
  defineMetric({
    id: 'comments',
    displayName: 'Comments',
    description: 'Comments reported by the platform. Replies are a separate platform-specific counter and are not merged in.',
    category: 'engagement',
    dataType: 'count',
    unit: 'interactions',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'common',
    platformSupport: {
      instagram: support(IG, { providerMetrics: ['comments'] }),
      facebook: support(FB, { providerMetrics: ['page_post_engagements', 'comments'] }),
      tiktok: support(TT, { providerMetrics: ['commentCount'] }),
      tiktok_business: support(TTB, { providerMetrics: ['comments'] }),
      youtube: support(YT, { providerMetrics: ['comments'] }),
      linkedin: support(LI, { providerMetrics: ['COMMENT'] }),
      linkedin_page: support(LIP, { providerMetrics: ['COMMENT'] }),
    },
  }),
  defineMetric({
    id: 'shares',
    displayName: 'Shares',
    description: 'Shares/reshare actions reported by the platform. Reposts and quotes are platform-specific and are not silently added.',
    category: 'engagement',
    dataType: 'count',
    unit: 'interactions',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'common',
    platformSupport: {
      instagram: support(IG, { providerMetrics: ['shares'] }),
      facebook: support(FB, { providerMetrics: ['shares'] }),
      tiktok: support(TT, { providerMetrics: ['shareCount'] }),
      tiktok_business: support(TTB, { providerMetrics: ['shares'] }),
      youtube: support(YT, { providerMetrics: ['shares'] }),
      linkedin: support(LI, { providerMetrics: ['RESHARE'] }),
      linkedin_page: support(LIP, { providerMetrics: ['RESHARE'] }),
      threads: support(TH, { providerMetrics: ['shares'] }),
      snapchat_public_profile: support(SCP, { providerMetrics: ['shares'] }),
    },
  }),
  defineMetric({
    id: 'saves',
    displayName: 'Saves',
    description: 'Times content was saved/bookmarked to the platform’s own collection surface.',
    category: 'engagement',
    dataType: 'count',
    unit: 'interactions',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'common',
    platformSupport: {
      instagram: support(IG, { providerMetrics: ['saves'] }),
      linkedin: support(LI, { providerMetrics: ['POST_SAVE'] }),
      linkedin_page: support(LIP, { providerMetrics: ['POST_SAVE'] }),
      pinterest: support(PIN, { providerMetrics: ['SAVE'] }),
    },
  }),
  defineMetric({
    id: 'engagement',
    displayName: 'Engagement',
    description:
      'Engagement actions reported by the platform. The components differ by provider; the platform support entry documents which actions are included.',
    category: 'engagement',
    dataType: 'count',
    unit: 'interactions',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'common',
    notes: 'Engagement is not comparable one-to-one across platforms because its components differ. Use engagementRate with its documented formula for comparisons.',
    platformSupport: {
      instagram: support(IG, { providerMetrics: ['total_interactions'], notes: 'Instagram total interactions.' }),
      facebook: support(FB, { providerMetrics: ['page_post_engagements'], notes: 'Facebook page post engagements.' }),
      tiktok: support(TT, { notes: 'likes + comments + shares' }),
      tiktok_business: support(TTB, { notes: 'likes + comments + shares' }),
      x: support(X, { notes: 'likes + replies + reposts + quotes + bookmarks' }),
      youtube: support(YT, { notes: 'likes + comments + shares' }),
      linkedin: support(LI, { notes: 'reactions + comments + shares + clicks' }),
      linkedin_page: support(LIP, { notes: 'reactions + comments + shares + clicks' }),
      pinterest: support(PIN, { notes: 'Pinterest engagement count, or saves + pin clicks + outbound clicks' }),
      threads: support(TH, { notes: 'likes + replies + reposts + quotes' }),
      snapchat_public_profile: support(SCP, { notes: 'Snapchat interactions' }),
    },
  }),
  defineMetric({
    id: 'engagementRate',
    displayName: 'Engagement Rate',
    description:
      'Engagement actions divided by the platform’s own denominator and expressed as a percentage. Each platform uses its documented formula; a blended rate is weighted by each platform’s denominator.',
    category: 'engagement',
    dataType: 'rate',
    unit: 'percent',
    aggregation: 'ratio',
    visualization: 'percent',
    comparisonSupport: 'both',
    scope: 'common',
    availability: 'derived',
    formula: 'platform numerator / platform denominator × 100 (see each platform formula)',
    notes: 'Never average unweighted platform percentages. Reach-based and impression-based rates are not interchangeable.',
    platformSupport: {
      instagram: support(IG, {
        availability: 'derived',
        engagementRateFormula: '(likes + comments + saves + shares) / reach × 100; falls back to impressions only when reach is unavailable',
      }),
      facebook: support(FB, {
        availability: 'derived',
        engagementRateFormula: 'page post engagements / reach × 100; falls back to impressions only when reach is unavailable',
      }),
      tiktok: support(TT, { availability: 'derived', engagementRateFormula: '(likes + comments + shares) / views × 100' }),
      tiktok_business: support(TTB, { availability: 'derived', engagementRateFormula: 'engagement / impressions × 100' }),
      x: support(X, {
        availability: 'derived',
        engagementRateFormula: '(likes + replies + reposts + quotes + bookmarks) / impressions × 100',
      }),
      youtube: support(YT, { availability: 'derived', engagementRateFormula: '(likes + comments + shares) / views × 100' }),
      linkedin: support(LI, { availability: 'derived', engagementRateFormula: '(reactions + comments + shares + clicks) / impressions × 100' }),
      linkedin_page: support(LIP, {
        availability: 'derived',
        engagementRateFormula: '(reactions + comments + shares + clicks) / impressions × 100',
      }),
      pinterest: support(PIN, { availability: 'derived', engagementRateFormula: 'engagement / impressions × 100' }),
      threads: support(TH, {
        availability: 'derived',
        engagementRateFormula: '(likes + replies + reposts + quotes) / views × 100',
      }),
      snapchat_public_profile: support(SCP, { availability: 'derived', engagementRateFormula: 'interactions / impressions × 100' }),
      snapchat_ads: support(SCA, { availability: 'derived', engagementRateFormula: 'clicks (swipes) / impressions × 100' }),
    },
  }),
  defineMetric({
    id: 'clicks',
    displayName: 'Clicks',
    description: 'Clicks/swipes reported by the platform. Link clicks and pin clicks remain separate platform-specific metrics.',
    category: 'traffic',
    dataType: 'count',
    unit: 'clicks',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'common',
    platformSupport: {
      linkedin: support(LI, { providerMetrics: ['CLICK'] }),
      linkedin_page: support(LIP, { providerMetrics: ['CLICK'] }),
      snapchat_ads: support(SCA, { providerMetrics: ['swipes'], notes: 'Snapchat calls them swipes.' }),
    },
  }),
  defineMetric({
    id: 'profileVisits',
    displayName: 'Profile Visits',
    description: 'Visits/views of the account profile reported by the platform.',
    category: 'traffic',
    dataType: 'count',
    unit: 'visits',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'common',
    platformSupport: {
      instagram: support(IG, { providerMetrics: ['profile_views'] }),
      tiktok_business: support(TTB, { providerMetrics: ['profile_visits'] }),
      linkedin: support(LI, { providerMetrics: ['PROFILE_VIEW_FROM_CONTENT'] }),
      linkedin_page: support(LIP, { providerMetrics: ['PROFILE_VIEW_FROM_CONTENT'] }),
    },
  }),
  defineMetric({
    id: 'postsPublished',
    displayName: 'Posts Published',
    description: 'Content items published during the period, as reported or enumerated by the platform.',
    category: 'content',
    dataType: 'count',
    unit: 'items',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'common',
    platformSupport: {
      instagram: support(IG),
      facebook: support(FB),
      tiktok: support(TT),
      x: support(X),
      youtube: support(YT),
      linkedin: support(LI),
      linkedin_page: support(LIP),
      threads: support(TH),
      snapchat_public_profile: support(SCP),
    },
  }),
  defineMetric({
    id: 'conversions',
    displayName: 'Conversions',
    description: 'Completed goals or purchase conversions reported by the platform or analytics property.',
    category: 'conversion',
    dataType: 'count',
    unit: 'count',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'common',
    platformSupport: {
      snapchat_ads: support(SCA, { providerMetrics: ['purchase'] }),
      website: support(WEB),
    },
  }),
  defineMetric({
    id: 'adSpend',
    displayName: 'Ad Spend',
    description: 'Amount spent on paid campaigns, in the account currency reported by the provider.',
    category: 'monetization',
    dataType: 'currency',
    unit: 'currency',
    currencyCode: 'USD',
    aggregation: 'sum',
    visualization: 'currency',
    scope: 'common',
    availability: 'conditional',
    notes: 'Only available for ad accounts with reporting access.',
    platformSupport: {
      snapchat_ads: support(SCA, { providerMetrics: ['spend'], availability: 'available' }),
      pinterest: support(PIN_ADS, { providerMetrics: ['SPEND'], availability: 'available' }),
    },
  }),

  /* ------------------------------------------------------------ Instagram */
  defineMetric({
    id: 'storyViews',
    displayName: 'Story Views',
    description: 'Plays of story content.',
    category: 'delivery',
    dataType: 'count',
    unit: 'views',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'platform',
    platformSupport: {
      instagram: support(IG, { providerMetrics: ['story_views'] }),
      snapchat_public_profile: support(SCP, { providerMetrics: ['STORY_VIEWS'] }),
    },
  }),
  defineMetric({
    id: 'reelPlays',
    displayName: 'Reel Plays',
    description: 'Plays of Instagram Reels. Not interchangeable with impressions or profile reach.',
    category: 'delivery',
    dataType: 'count',
    unit: 'views',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'platform',
    platformSupport: { instagram: support(IG, { providerMetrics: ['plays'] }) },
  }),
  defineMetric({
    id: 'websiteClicks',
    displayName: 'Website Clicks',
    description: 'Link taps on the profile that point at the website.',
    category: 'traffic',
    dataType: 'count',
    unit: 'clicks',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: { instagram: support(IG, { providerMetrics: ['website_clicks'] }) },
  }),
  defineMetric({
    id: 'followerDemographics',
    displayName: 'Follower Demographics',
    description: 'Top follower countries/age groups reported by the platform.',
    category: 'demographics',
    dataType: 'categorical',
    unit: 'text',
    aggregation: 'none',
    visualization: 'text',
    comparisonSupport: 'none',
    scope: 'platform',
    platformSupport: { instagram: support(IG, { providerMetrics: ['audience_country', 'audience_gender_age'] }) },
  }),

  /* ---------------------------------------------------------------- TikTok */
  defineMetric({
    id: 'videoViews',
    displayName: 'Video Views',
    description: 'Plays of published videos. Distinct from impressions and account-level views.',
    category: 'delivery',
    dataType: 'count',
    unit: 'views',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'platform',
    platformSupport: {
      tiktok: support(TT, { providerMetrics: ['viewCount'] }),
      facebook: support(FB, { providerMetrics: ['page_video_views'] }),
      pinterest: support(PIN, { providerMetrics: ['VIDEO_VIEW'] }),
      snapchat_ads: support(SCA, { providerMetrics: ['video_views'] }),
    },
  }),
  defineMetric({
    id: 'videoCompletionRate',
    displayName: 'Video Completion Rate',
    description: 'Share of viewers that watched a video to the end.',
    category: 'engagement',
    dataType: 'rate',
    unit: 'percent',
    aggregation: 'ratio',
    visualization: 'percent',
    scope: 'platform',
    platformSupport: { tiktok: support(TT, { providerMetrics: ['completion_rate'] }) },
  }),
  defineMetric({
    id: 'avgWatchTime',
    displayName: 'Average Watch Time',
    description: 'Average time spent watching a video.',
    category: 'engagement',
    dataType: 'duration',
    unit: 'seconds',
    aggregation: 'average',
    visualization: 'duration',
    scope: 'platform',
    platformSupport: { tiktok: support(TT, { providerMetrics: ['average_watch_time'] }) },
  }),
  defineMetric({
    id: 'audienceRetention',
    displayName: 'Audience Retention',
    description: 'Average percentage of each video watched.',
    category: 'engagement',
    dataType: 'rate',
    unit: 'percent',
    aggregation: 'ratio',
    visualization: 'percent',
    scope: 'platform',
    platformSupport: { tiktok: support(TT, { providerMetrics: ['retention_rate'] }) },
  }),

  /* -------------------------------------------------------------- Facebook */
  defineMetric({
    id: 'pageReactions',
    displayName: 'Page Reactions',
    description: 'Reactions received by a Facebook Page. Reactions are not likes.',
    category: 'engagement',
    dataType: 'count',
    unit: 'interactions',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: { facebook: support(FB, { providerMetrics: ['page_actions_post_reactions_total'] }) },
  }),
  defineMetric({
    id: 'pageVisits',
    displayName: 'Page Visits',
    description: 'Visits to the Facebook Page profile.',
    category: 'traffic',
    dataType: 'count',
    unit: 'visits',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: { facebook: support(FB, { providerMetrics: ['page_views_total'] }) },
  }),
  defineMetric({
    id: 'linkClicks',
    displayName: 'Link Clicks',
    description: 'Clicks on links shared in content. Distinct from all clicks and pin clicks.',
    category: 'traffic',
    dataType: 'count',
    unit: 'clicks',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: {
      facebook: support(FB, { providerMetrics: ['page_clicks'] }),
      x: support(X, { providerMetrics: ['url_link_clicks'] }),
      linkedin: support(LI, { providerMetrics: ['LINK_CLICKS'] }),
      linkedin_page: support(LIP, { providerMetrics: ['LINK_CLICKS'] }),
    },
  }),
  defineMetric({
    id: 'audienceDemographics',
    displayName: 'Audience Demographics',
    description: 'Age/gender/country breakdown reported by the platform.',
    category: 'demographics',
    dataType: 'categorical',
    unit: 'text',
    aggregation: 'none',
    visualization: 'text',
    comparisonSupport: 'none',
    scope: 'platform',
    platformSupport: {
      facebook: support(FB, { providerMetrics: ['page_fans_gender_age', 'page_fans_country'] }),
      snapchat_public_profile: support(SCP, { availability: 'unavailable', notes: 'Snapchat does not expose audience demographics through this endpoint.' }),
    },
  }),

  /* --------------------------------------------------------------------- X */
  defineMetric({
    id: 'bookmarkCount',
    displayName: 'Bookmark Count',
    description: 'Times posts were bookmarked on X.',
    category: 'engagement',
    dataType: 'count',
    unit: 'interactions',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: { x: support(X, { providerMetrics: ['bookmark_count'] }) },
  }),
  defineMetric({
    id: 'reposts',
    displayName: 'Reposts',
    description: 'Reposts of X posts. Not merged into the common shares metric.',
    category: 'engagement',
    dataType: 'count',
    unit: 'interactions',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: { x: support(X, { providerMetrics: ['retweet_count'] }) },
  }),
  defineMetric({
    id: 'replies',
    displayName: 'Replies',
    description: 'Replies received. Not merged into the common comments metric.',
    category: 'engagement',
    dataType: 'count',
    unit: 'interactions',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: {
      x: support(X, { providerMetrics: ['reply_count'] }),
      threads: support(TH, { providerMetrics: ['replies'] }),
      snapchat_public_profile: support(SCP, { providerMetrics: ['replies'] }),
    },
  }),
  defineMetric({
    id: 'profileVisitsX',
    displayName: 'Profile Visits',
    description: 'Profile clicks attributed to X posts.',
    category: 'traffic',
    dataType: 'count',
    unit: 'visits',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: { x: support(X, { providerMetrics: ['user_profile_clicks'] }) },
  }),
  defineMetric({
    id: 'quotes',
    displayName: 'Quotes',
    description: 'Times posts were quoted.',
    category: 'engagement',
    dataType: 'count',
    unit: 'interactions',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: {
      x: support(X, { providerMetrics: ['quote_count'] }),
      threads: support(TH, { providerMetrics: ['quotes'] }),
    },
  }),

  /* ---------------------------------------------------------------- YouTube */
  defineMetric({
    id: 'watchHours',
    displayName: 'Watch Hours',
    description: 'Total hours watched in the period.',
    category: 'engagement',
    dataType: 'duration',
    unit: 'hours',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: { youtube: support(YT, { providerMetrics: ['estimatedMinutesWatched'] }) },
  }),
  defineMetric({
    id: 'avgViewDuration',
    displayName: 'Average View Duration',
    description: 'Average length of a view.',
    category: 'engagement',
    dataType: 'duration',
    unit: 'seconds',
    aggregation: 'average',
    visualization: 'duration',
    scope: 'platform',
    platformSupport: { youtube: support(YT, { providerMetrics: ['averageViewDuration'] }) },
  }),
  defineMetric({
    id: 'clickThroughRate',
    displayName: 'Click-through Rate',
    description: 'Impressions that turned into a view.',
    category: 'delivery',
    dataType: 'rate',
    unit: 'percent',
    aggregation: 'ratio',
    visualization: 'percent',
    scope: 'platform',
    platformSupport: { youtube: support(YT, { providerMetrics: ['impressionsClickThroughRate'] }) },
  }),
  defineMetric({
    id: 'subscriberSources',
    displayName: 'Subscriber Sources',
    description: 'Where new subscribers came from.',
    category: 'audience',
    dataType: 'categorical',
    unit: 'text',
    aggregation: 'none',
    visualization: 'text',
    comparisonSupport: 'none',
    scope: 'platform',
    platformSupport: { youtube: support(YT, { providerMetrics: ['subscribedStatus'] }) },
  }),
  defineMetric({
    id: 'trafficSources',
    displayName: 'Traffic Sources',
    description: 'Where views came from in the period.',
    category: 'traffic',
    dataType: 'categorical',
    unit: 'text',
    aggregation: 'none',
    visualization: 'text',
    comparisonSupport: 'none',
    scope: 'platform',
    platformSupport: { youtube: support(YT, { providerMetrics: ['insightTrafficSourceType'] }) },
  }),
  defineMetric({
    id: 'audienceInsights',
    displayName: 'Audience Insights',
    description: 'Age/gender share of the audience.',
    category: 'demographics',
    dataType: 'categorical',
    unit: 'text',
    aggregation: 'none',
    visualization: 'text',
    comparisonSupport: 'none',
    scope: 'platform',
    platformSupport: { youtube: support(YT, { providerMetrics: ['viewerPercentage', 'ageGroup', 'gender'] }) },
  }),
  defineMetric({
    id: 'revenue',
    displayName: 'Estimated Revenue',
    description: 'Estimated revenue reported by YouTube when the monetary scope is granted.',
    category: 'monetization',
    dataType: 'currency',
    unit: 'currency',
    currencyCode: 'USD',
    aggregation: 'sum',
    visualization: 'currency',
    scope: 'platform',
    availability: 'conditional',
    platformSupport: { youtube: support(YT, { providerMetrics: ['estimatedRevenue'], availability: 'conditional', notes: 'Requires the yt-analytics-monetary.readonly scope.' }) },
  }),

  /* --------------------------------------------------------------- LinkedIn */
  defineMetric({
    id: 'pageVisitors',
    displayName: 'Page Visitors',
    description: 'Visits to the LinkedIn Page.',
    category: 'traffic',
    dataType: 'count',
    unit: 'visits',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: { linkedin_page: support(LIP, { providerMetrics: ['PAGE_VIEW'] }) },
  }),
  defineMetric({
    id: 'reactions',
    displayName: 'Reactions',
    description: 'Reactions received on content. Not merged into the common likes metric.',
    category: 'engagement',
    dataType: 'count',
    unit: 'interactions',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: {
      linkedin: support(LI, { providerMetrics: ['REACTION'] }),
      linkedin_page: support(LIP, { providerMetrics: ['REACTION'] }),
    },
  }),

  /* --------------------------------------------------------------- Pinterest */
  defineMetric({
    id: 'monthlyViews',
    displayName: 'Monthly Views',
    description: 'Rolling monthly profile views Pinterest reports for the account.',
    category: 'delivery',
    dataType: 'count',
    unit: 'views',
    aggregation: 'latest',
    visualization: 'compact',
    scope: 'platform',
    platformSupport: { pinterest: support(PIN, { providerMetrics: ['monthly_views'] }) },
  }),
  defineMetric({
    id: 'totalPins',
    displayName: 'Total Pins',
    description: 'Pins saved to the account.',
    category: 'inventory',
    dataType: 'count',
    unit: 'items',
    aggregation: 'latest',
    visualization: 'number',
    scope: 'platform',
    platformSupport: { pinterest: support(PIN, { providerMetrics: ['pin_count'] }) },
  }),
  defineMetric({
    id: 'boards',
    displayName: 'Boards',
    description: 'Boards owned by the account.',
    category: 'inventory',
    dataType: 'count',
    unit: 'items',
    aggregation: 'latest',
    visualization: 'number',
    scope: 'platform',
    platformSupport: { pinterest: support(PIN, { providerMetrics: ['board_count'] }) },
  }),
  defineMetric({
    id: 'pinClicks',
    displayName: 'Pin Clicks',
    description: 'Clicks that open a pin.',
    category: 'traffic',
    dataType: 'count',
    unit: 'clicks',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: { pinterest: support(PIN, { providerMetrics: ['PIN_CLICK'] }) },
  }),
  defineMetric({
    id: 'outboundClicks',
    displayName: 'Outbound Clicks',
    description: 'Clicks that leave Pinterest for the destination.',
    category: 'traffic',
    dataType: 'count',
    unit: 'clicks',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: { pinterest: support(PIN, { providerMetrics: ['OUTBOUND_CLICK'] }) },
  }),
  defineMetric({
    id: 'topPinImpressions',
    displayName: 'Top Pin Impressions',
    description: 'Impressions across the account’s highest-ranked pins — not an account total.',
    category: 'delivery',
    dataType: 'count',
    unit: 'impressions',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'platform',
    availability: 'conditional',
    notes: 'Sampled top pins only; never use as an account impression total.',
    platformSupport: { pinterest: support(PIN, { providerMetrics: ['IMPRESSION'] }) },
  }),
  defineMetric({
    id: 'topPinSaves',
    displayName: 'Top Pin Saves',
    description: 'Saves across the account’s highest-ranked pins.',
    category: 'engagement',
    dataType: 'count',
    unit: 'interactions',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    availability: 'conditional',
    platformSupport: { pinterest: support(PIN, { providerMetrics: ['SAVE'] }) },
  }),
  defineMetric({
    id: 'topPinClicks',
    displayName: 'Top Pin Clicks',
    description: 'Pin clicks across the account’s highest-ranked pins.',
    category: 'traffic',
    dataType: 'count',
    unit: 'clicks',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    availability: 'conditional',
    platformSupport: { pinterest: support(PIN, { providerMetrics: ['PIN_CLICK'] }) },
  }),
  defineMetric({
    id: 'topPinOutboundClicks',
    displayName: 'Top Pin Outbound Clicks',
    description: 'Outbound clicks across the account’s highest-ranked pins.',
    category: 'traffic',
    dataType: 'count',
    unit: 'clicks',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    availability: 'conditional',
    platformSupport: { pinterest: support(PIN, { providerMetrics: ['OUTBOUND_CLICK'] }) },
  }),
  defineMetric({
    id: 'paidImpressions',
    displayName: 'Paid Impressions',
    description: 'Impressions attributed to paid promotion.',
    category: 'delivery',
    dataType: 'count',
    unit: 'impressions',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'platform',
    availability: 'conditional',
    platformSupport: { pinterest: support(PIN_ADS, { availability: 'conditional' }) },
  }),

  /* ---------------------------------------------------------------- Threads */
  defineMetric({
    id: 'postViews',
    displayName: 'Recent Post Views',
    description: 'Views across the most recent sampled posts — not an account-level total.',
    category: 'delivery',
    dataType: 'count',
    unit: 'views',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'platform',
    availability: 'conditional',
    notes: 'Derived from a sample of recent posts; never mix with account views.',
    platformSupport: { threads: support(TH, { providerMetrics: ['views'] }) },
  }),
  defineMetric({
    id: 'postEngagement',
    displayName: 'Recent Post Engagement',
    description: 'Likes, replies, reposts and quotes across the most recent sampled posts.',
    category: 'engagement',
    dataType: 'count',
    unit: 'interactions',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    availability: 'conditional',
    platformSupport: { threads: support(TH) },
  }),

  /* ------------------------------------------------------ Snapchat (organic) */
  defineMetric({
    id: 'storyReach',
    displayName: 'Story Reach',
    description: 'Unique viewers of stories, as reported by Snapchat.',
    category: 'delivery',
    dataType: 'count',
    unit: 'views',
    aggregation: 'latest',
    visualization: 'compact',
    scope: 'platform',
    platformSupport: { snapchat_public_profile: support(SCP, { providerMetrics: ['STORY_UNIQUES'] }) },
  }),
  defineMetric({
    id: 'storySubscribes',
    displayName: 'Story Subscribes',
    description: 'Story subscribes attributed to the profile.',
    category: 'audience',
    dataType: 'count',
    unit: 'count',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'platform',
    platformSupport: { snapchat_public_profile: support(SCP, { providerMetrics: ['STORY_SUBSCRIBES'] }) },
  }),
  defineMetric({
    id: 'spotlightViews',
    displayName: 'Spotlight Views',
    description: 'Views on Spotlight content.',
    category: 'delivery',
    dataType: 'count',
    unit: 'views',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'platform',
    platformSupport: { snapchat_public_profile: support(SCP, { providerMetrics: ['SPOTLIGHT_VIEWS'] }) },
  }),
  defineMetric({
    id: 'spotlightReach',
    displayName: 'Spotlight Reach',
    description: 'Unique viewers of Spotlight content.',
    category: 'delivery',
    dataType: 'count',
    unit: 'views',
    aggregation: 'latest',
    visualization: 'compact',
    scope: 'platform',
    platformSupport: { snapchat_public_profile: support(SCP, { providerMetrics: ['SPOTLIGHT_UNIQUES'] }) },
  }),
  defineMetric({
    id: 'savedStoryViews',
    displayName: 'Saved Story Views',
    description: 'Views on saved stories.',
    category: 'delivery',
    dataType: 'count',
    unit: 'views',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'platform',
    platformSupport: { snapchat_public_profile: support(SCP, { providerMetrics: ['SAVED_STORY_VIEWS'] }) },
  }),

  /* ----------------------------------------------------------------- Spotify */
  defineMetric({
    id: 'profileFollowers',
    displayName: 'Profile Followers',
    description: 'Follower total reported by the Spotify profile. Not a social-network follower count.',
    category: 'audience',
    dataType: 'count',
    unit: 'followers',
    aggregation: 'latest',
    visualization: 'compact',
    scope: 'non_social',
    platformSupport: { spotify: support(SPOT, { providerMetrics: ['followers.total'] }) },
  }),
  defineMetric({
    id: 'playlists',
    displayName: 'Playlists',
    description: 'Playlists owned by the Spotify account.',
    category: 'inventory',
    dataType: 'count',
    unit: 'items',
    aggregation: 'latest',
    visualization: 'number',
    scope: 'non_social',
    platformSupport: { spotify: support(SPOT) },
  }),
  defineMetric({
    id: 'savedTracks',
    displayName: 'Saved Tracks',
    description: 'Tracks in the Spotify saved library.',
    category: 'inventory',
    dataType: 'count',
    unit: 'items',
    aggregation: 'latest',
    visualization: 'number',
    scope: 'non_social',
    platformSupport: { spotify: support(SPOT) },
  }),
  defineMetric({
    id: 'savedAlbums',
    displayName: 'Saved Albums',
    description: 'Albums in the Spotify saved library.',
    category: 'inventory',
    dataType: 'count',
    unit: 'items',
    aggregation: 'latest',
    visualization: 'number',
    scope: 'non_social',
    platformSupport: { spotify: support(SPOT) },
  }),

  /* ------------------------------------------------------------------- Slack */
  defineMetric({
    id: 'channels',
    displayName: 'Public Channels',
    description: 'Public channels visible to the Slack workspace connection.',
    category: 'inventory',
    dataType: 'count',
    unit: 'items',
    aggregation: 'latest',
    visualization: 'number',
    scope: 'non_social',
    platformSupport: { slack: support(SLACK) },
  }),
  defineMetric({
    id: 'members',
    displayName: 'Workspace Members',
    description: 'Members reported for the Slack workspace.',
    category: 'inventory',
    dataType: 'count',
    unit: 'count',
    aggregation: 'latest',
    visualization: 'number',
    scope: 'non_social',
    platformSupport: { slack: support(SLACK) },
  }),
  defineMetric({
    id: 'activeChannels',
    displayName: 'Active Channels',
    description: 'Public channels with sampled activity in the period.',
    category: 'inventory',
    dataType: 'count',
    unit: 'items',
    aggregation: 'latest',
    visualization: 'number',
    scope: 'non_social',
    platformSupport: { slack: support(SLACK, { availability: 'conditional', notes: 'Requires channels:history, which is opt-in.' }) },
  }),
  defineMetric({
    id: 'messages',
    displayName: 'Public Channel Messages',
    description: 'Messages sampled from public channels. Messages are never read from private channels or DMs.',
    category: 'content',
    dataType: 'count',
    unit: 'messages',
    aggregation: 'sum',
    visualization: 'number',
    scope: 'non_social',
    platformSupport: { slack: support(SLACK, { availability: 'conditional', notes: 'Requires channels:history, which is opt-in.' }) },
  }),
  defineMetric({
    id: 'directMessages',
    displayName: 'Direct Messages',
    description: 'Direct messages are intentionally never requested or read.',
    category: 'content',
    dataType: 'count',
    unit: 'messages',
    aggregation: 'none',
    visualization: 'number',
    comparisonSupport: 'none',
    scope: 'non_social',
    availability: 'unavailable',
    platformSupport: { slack: support(SLACK, { availability: 'unavailable', notes: 'DMs are out of scope for this integration.' }) },
  }),
  defineMetric({
    id: 'privateChannels',
    displayName: 'Private Channels',
    description: 'Private channels are intentionally never requested or read.',
    category: 'inventory',
    dataType: 'count',
    unit: 'items',
    aggregation: 'none',
    visualization: 'number',
    comparisonSupport: 'none',
    scope: 'non_social',
    availability: 'unavailable',
    platformSupport: { slack: support(SLACK, { availability: 'unavailable', notes: 'Private channels are out of scope for this integration.' }) },
  }),

  /* ----------------------------------------------------------------- Website */
  defineMetric({
    id: 'sessions',
    displayName: 'Sessions',
    description: 'Visits to the website property.',
    category: 'traffic',
    dataType: 'count',
    unit: 'visits',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'non_social',
    platformSupport: { website: support(WEB) },
  }),
  defineMetric({
    id: 'visitors',
    displayName: 'Website Visitors',
    description: 'Unique people who visited the website.',
    category: 'audience',
    dataType: 'count',
    unit: 'count',
    aggregation: 'latest',
    visualization: 'compact',
    scope: 'non_social',
    platformSupport: { website: support(WEB) },
  }),
  defineMetric({
    id: 'users',
    displayName: 'Website Users',
    description: 'Users reported by the website analytics property.',
    category: 'audience',
    dataType: 'count',
    unit: 'count',
    aggregation: 'latest',
    visualization: 'compact',
    scope: 'non_social',
    platformSupport: { website: support(WEB) },
  }),
  defineMetric({
    id: 'pageViews',
    displayName: 'Page Views',
    description: 'Total pages viewed on the website.',
    category: 'delivery',
    dataType: 'count',
    unit: 'views',
    aggregation: 'sum',
    visualization: 'compact',
    scope: 'non_social',
    platformSupport: { website: support(WEB) },
  }),
  defineMetric({
    id: 'bounceRate',
    displayName: 'Bounce Rate',
    description: 'Sessions with a single page view.',
    category: 'engagement',
    dataType: 'rate',
    unit: 'percent',
    aggregation: 'ratio',
    visualization: 'percent',
    scope: 'non_social',
    platformSupport: { website: support(WEB) },
  }),
  defineMetric({
    id: 'avgSessionDuration',
    displayName: 'Avg. Session Duration',
    description: 'Average length of a website session.',
    category: 'engagement',
    dataType: 'duration',
    unit: 'seconds',
    aggregation: 'average',
    visualization: 'duration',
    scope: 'non_social',
    platformSupport: { website: support(WEB) },
  }),
];

/** Public catalog. */
export const METRIC_DEFINITIONS: MetricDefinition[] = DEFINITIONS;

export const METRICS: Record<string, MetricDefinition> = Object.fromEntries(
  METRIC_DEFINITIONS.map((definition) => [definition.id, definition]),
);

const ALIASES: Record<string, string> = {
  audienceGrowth: 'followerGrowth',
};

for (const definition of METRIC_DEFINITIONS) {
  for (const alias of definition.aliases ?? []) ALIASES[alias] = definition.id;
}

export const COMMON_METRICS: MetricDefinition[] = COMMON_METRIC_IDS.map((id) => METRICS[id]).filter(
  (definition): definition is MetricDefinition => Boolean(definition),
);

/** Resolve an alias to the canonical id used for persistence and aggregation. */
export function canonicalMetricId(metricId: string): string {
  return ALIASES[metricId] ?? metricId;
}

export function isRegisteredMetric(metricId: string): boolean {
  return Boolean(METRICS[canonicalMetricId(metricId)]);
}

export function isCommonMetric(metricId: string): boolean {
  const canonical = canonicalMetricId(metricId);
  return (COMMON_METRIC_IDS as readonly string[]).includes(canonical);
}

export function metricLabel(metricId: string): string {
  return METRICS[canonicalMetricId(metricId)]?.displayName ?? humanizeMetricId(metricId);
}

/** Readable fallback label for provider ids the registry does not model. */
export function humanizeMetricId(metricId: string): string {
  const spaced = metricId
    .replace(/([a-z0-9])([A-Z])/g, '$1 $2')
    .replace(/[._-]+/g, ' ')
    .trim();
  if (!spaced) return metricId;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/**
 * Resolve a metric definition. Unknown provider ids are returned as an
 * explicitly unregistered, source-specific definition instead of being dropped
 * or mapped onto a common metric that may mean something else.
 */
export function resolveMetricDefinition(metricId: string): ResolvedMetricDefinition {
  const canonicalId = canonicalMetricId(metricId);
  const definition = METRICS[canonicalId];
  if (definition) {
    return { ...definition, registered: true, requestedId: metricId, canonicalId };
  }
  return {
    id: metricId,
    displayName: humanizeMetricId(metricId),
    description: 'Reported by the connected source; this metric is not modelled by the canonical registry yet.',
    category: 'other',
    dataType: 'count',
    unit: 'count',
    aggregation: 'sum',
    visualization: 'number',
    comparisonSupport: 'none',
    scope: 'platform',
    platforms: [],
    supportedAccountTypes: [],
    availability: 'conditional',
    platformSupport: {},
    registered: false,
    requestedId: metricId,
    canonicalId: metricId,
  };
}

/**
 * Normalize the varied account-type strings stored by discovery into the
 * registry's account-type vocabulary. Unknown values are returned lower-cased
 * so they still compare deterministically.
 */
export function normalizeAccountType(platform: MetricPlatform, raw: string | null | undefined): string {
  const value = (raw ?? '').trim().toLowerCase();
  if (!value) return 'unknown';
  const compact = value.replace(/[\s_-]+/g, '_');

  if (platform === 'instagram') {
    if (compact.includes('creator') || compact.includes('media_creator')) return ACCOUNT_TYPES.instagramCreator;
    if (compact.includes('business')) return ACCOUNT_TYPES.instagramBusiness;
  }
  if (platform === 'facebook') return ACCOUNT_TYPES.facebookPage;
  if (platform === 'tiktok') return ACCOUNT_TYPES.tiktokCreator;
  if (platform === 'tiktok_business') return ACCOUNT_TYPES.tiktokAdvertiser;
  if (platform === 'x') return ACCOUNT_TYPES.xUser;
  if (platform === 'youtube') return ACCOUNT_TYPES.youtubeChannel;
  if (platform === 'linkedin') return ACCOUNT_TYPES.linkedinMember;
  if (platform === 'linkedin_page') return ACCOUNT_TYPES.linkedinOrganization;
  if (platform === 'pinterest') {
    return compact.includes('ad') ? ACCOUNT_TYPES.pinterestAdAccount : ACCOUNT_TYPES.pinterestAccount;
  }
  if (platform === 'threads') return ACCOUNT_TYPES.threadsUser;
  if (platform === 'snapchat_public_profile') return ACCOUNT_TYPES.snapchatPublicProfile;
  if (platform === 'snapchat_ads') return ACCOUNT_TYPES.snapchatAdAccount;
  if (platform === 'spotify') return ACCOUNT_TYPES.spotifyUser;
  if (platform === 'slack') return ACCOUNT_TYPES.slackWorkspace;
  if (platform === 'website') return ACCOUNT_TYPES.websiteProperty;
  return compact;
}

/** Does the metric definition declare support for this platform? */
export function metricSupportsPlatform(
  metricId: string,
  platform: MetricPlatform,
  accountType?: string | null,
): boolean {
  const definition = resolveMetricDefinition(metricId);
  const entry = definition.platformSupport[platform];
  if (!entry) return false;
  if (entry.availability === 'unavailable') return false;
  if (!accountType) return true;
  if (entry.accountTypes.includes('*')) return true;
  const normalized = normalizeAccountType(platform, accountType);
  return entry.accountTypes.includes(normalized) || normalized === 'unknown';
}

/** Canonical metric ids available for a platform/account type, in registry order. */
export function metricIdsForPlatform(platform: MetricPlatform, accountType?: string | null): string[] {
  return METRIC_DEFINITIONS.filter((definition) => metricSupportsPlatform(definition.id, platform, accountType)).map(
    (definition) => definition.id,
  );
}

/** Platform-specific metrics only — never blended across platforms. */
export function platformMetricIds(platform: MetricPlatform, accountType?: string | null): string[] {
  return metricIdsForPlatform(platform, accountType).filter((id) => METRICS[id]?.scope !== 'common');
}

export interface MetricSupportSummary {
  metricId: string;
  definition: ResolvedMetricDefinition;
  availability: MetricAvailability;
  reason?: string;
  demonstrated: boolean;
}

/**
 * Resolve per-account capabilities from static platform support plus the set of
 * metrics the account has actually returned. Attempted-but-unavailable metrics
 * carry a reason and are never shown as zero-valued data.
 */
export function resolveMetricCapabilities(input: {
  platform: MetricPlatform;
  accountType?: string | null;
  demonstrated?: Iterable<string>;
  unavailable?: Iterable<{ key: string; reason: string }>;
}): MetricSupportSummary[] {
  const demonstrated = new Set([...((input.demonstrated as Iterable<string>) ?? [])].map(canonicalMetricId));
  const unavailable = new Map(
    [...((input.unavailable as Iterable<{ key: string; reason: string }>) ?? [])].map((entry) => [
      canonicalMetricId(entry.key),
      entry.reason,
    ]),
  );
  const accountType = normalizeAccountType(input.platform, input.accountType);
  const ids = new Set<string>([
    ...metricIdsForPlatform(input.platform, accountType),
    ...demonstrated,
    ...unavailable.keys(),
  ]);

  return [...ids]
    .map((id) => {
      const definition = resolveMetricDefinition(id);
      const entry = definition.platformSupport[input.platform];
      if (demonstrated.has(id)) {
        return { metricId: id, definition, availability: 'available' as MetricAvailability, demonstrated: true };
      }
      if (unavailable.has(id)) {
        return {
          metricId: id,
          definition,
          availability: 'unavailable' as MetricAvailability,
          reason: unavailable.get(id),
          demonstrated: false,
        };
      }
      const availability = entry?.availability ?? definition.availability;
      return {
        metricId: id,
        definition,
        availability,
        ...(entry?.notes && availability === 'unavailable' ? { reason: entry.notes } : {}),
        demonstrated: false,
      };
    })
    .sort((a, b) => {
      const commonA = isCommonMetric(a.metricId) ? 0 : 1;
      const commonB = isCommonMetric(b.metricId) ? 0 : 1;
      if (commonA !== commonB) return commonA - commonB;
      return a.metricId.localeCompare(b.metricId);
    });
}

/** The public catalog shape returned by the analytics API. */
export function metricCatalog(): {
  common: MetricDefinition[];
  platformSpecific: MetricDefinition[];
  platforms: Array<{ platform: MetricPlatform; label: string; metrics: string[] }>;
} {
  return {
    common: COMMON_METRICS,
    platformSpecific: METRIC_DEFINITIONS.filter((definition) => definition.scope !== 'common'),
    platforms: METRIC_PLATFORMS.map((platform) => ({
      platform,
      label: METRIC_PLATFORM_LABELS[platform],
      metrics: metricIdsForPlatform(platform),
    })),
  };
}
