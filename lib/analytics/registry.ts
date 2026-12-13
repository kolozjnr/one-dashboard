import type {
  ChartMetricId,
  ContentColumn,
  MetricDef,
  MetricFormat,
  PlatformId,
  UniversalMetricId,
} from "./types";

/**
 * Metrics registry.
 *
 * A metric is declared once in METRICS and then referenced by id from the
 * platform definitions below. Adding a metric for a new network never
 * requires touching the dashboard layout — the grids, chart selector and
 * content table all derive from this file.
 *
 * This is display metadata only. The canonical definition (semantics,
 * aggregation, per-platform support and engagement-rate formulas) lives in
 * `backend/src/modules/analytics/metric-registry.ts`; the backend never merges
 * metrics whose meaning differs.
 */

export const METRICS: Record<string, MetricDef> = {
  /* ---------- universal (shown when a selected source supports them) ---------- */
  followers: {
    id: "followers",
    label: "Followers / Subscribers",
    format: "number",
    description:
      "Platform-reported audience size for the selected accounts. Counts are not deduplicated across platforms; a YouTube subscriber is not an Instagram follower.",
  },
  impressions: {
    id: "impressions",
    label: "Impressions",
    format: "compact",
    description: "Times content was served or displayed. Views and video plays are tracked separately.",
  },
  reach: {
    id: "reach",
    label: "Reach",
    format: "compact",
    description:
      "Platform-reported reach summed across accounts. This is not a deduplicated people count, and daily uniques are not a multi-day unique total.",
  },
  engagement: {
    id: "engagement",
    label: "Engagement",
    format: "compact",
    description:
      "Engagement actions reported by the platforms. The components differ by provider, so use engagement rate for comparisons.",
  },
  engagementRate: {
    id: "engagementRate",
    label: "Engagement Rate",
    format: "percent",
    description:
      "Weighted by each platform's own denominator (reach, views or impressions); never an unweighted average of platform percentages.",
  },
  audienceGrowth: {
    id: "audienceGrowth",
    label: "Audience Growth",
    format: "number",
    description:
      "Net followers gained during the selected period, derived from follower history when the provider does not report the delta.",
  },
  postsPublished: {
    id: "postsPublished",
    label: "Posts Published",
    format: "number",
    description: "Content pieces published in the selected period.",
  },

  /* ---------- chart-only metrics ---------- */
  views: {
    id: "views",
    label: "Views",
    format: "compact",
    description: "Plays or views reported by the platform. A view is not an impression unless the provider defines it that way.",
  },
  sessions: {
    id: "sessions",
    label: "Website Sessions",
    format: "compact",
    description: "Visits to your website in the selected period.",
  },
  visitors: {
    id: "visitors",
    label: "Website Visitors",
    format: "compact",
    description: "Unique people reported by the website property.",
  },
  conversions: {
    id: "conversions",
    label: "Conversions",
    format: "number",
    description: "Completed goals tracked on your website.",
  },

  /* ---------- Instagram ---------- */
  saves: { id: "saves", label: "Saves", format: "number", description: "Times posts were saved." },
  profileVisits: {
    id: "profileVisits",
    label: "Profile Visits",
    format: "number",
    description: "Visits to the account profile.",
  },
  followerDemographics: {
    id: "followerDemographics",
    label: "Follower Demographics",
    format: "text",
    description: "Top follower countries.",
  },
  storyViews: {
    id: "storyViews",
    label: "Story Views",
    format: "compact",
    description: "Plays of the account's stories.",
  },
  reelPlays: {
    id: "reelPlays",
    label: "Reel Plays",
    format: "compact",
    description: "Plays of published reels.",
  },
  websiteClicks: {
    id: "websiteClicks",
    label: "Website Clicks",
    format: "number",
    description: "Link taps pointing at your website.",
  },

  /* ---------- TikTok ---------- */
  videoCompletionRate: {
    id: "videoCompletionRate",
    label: "Video Completion Rate",
    format: "percent",
    description: "Share of viewers that watched a video to the end.",
  },
  avgWatchTime: {
    id: "avgWatchTime",
    label: "Average Watch Time",
    format: "duration",
    description: "Average time spent watching your videos.",
  },
  videoViews: {
    id: "videoViews",
    label: "Video Views",
    format: "compact",
    description: "Plays of published videos.",
  },
  shares: { id: "shares", label: "Shares", format: "number", description: "Times content was shared." },
  audienceRetention: {
    id: "audienceRetention",
    label: "Audience Retention",
    format: "percent",
    description: "Average percentage of each video watched.",
  },

  /* ---------- Facebook ---------- */
  pageReactions: {
    id: "pageReactions",
    label: "Page Reactions",
    format: "number",
    description: "Reactions received by the page.",
  },
  pageVisits: {
    id: "pageVisits",
    label: "Page Visits",
    format: "number",
    description: "Visits to the page profile.",
  },
  linkClicks: {
    id: "linkClicks",
    label: "Link Clicks",
    format: "number",
    description: "Clicks on links you shared.",
  },
  audienceDemographics: {
    id: "audienceDemographics",
    label: "Audience Demographics",
    format: "text",
    description: "Largest age groups of the audience.",
  },

  /* ---------- X ---------- */
  bookmarkCount: {
    id: "bookmarkCount",
    label: "Bookmark Count",
    format: "number",
    description: "Times your posts were bookmarked.",
  },
  reposts: { id: "reposts", label: "Reposts", format: "number", description: "Times your posts were reposted." },
  replies: { id: "replies", label: "Replies", format: "number", description: "Replies received." },
  profileVisitsX: {
    id: "profileVisitsX",
    label: "Profile Visits",
    format: "number",
    description: "Visits to the profile.",
  },

  /* ---------- YouTube ---------- */
  watchHours: {
    id: "watchHours",
    label: "Watch Hours",
    format: "number",
    description: "Total hours watched in the period.",
  },
  subscriberSources: {
    id: "subscriberSources",
    label: "Subscriber Sources",
    format: "text",
    description: "Where new subscribers come from.",
  },
  avgViewDuration: {
    id: "avgViewDuration",
    label: "Average View Duration",
    format: "duration",
    description: "Average length of a view.",
  },
  clickThroughRate: {
    id: "clickThroughRate",
    label: "Click-through Rate",
    format: "percent",
    description: "Impressions that turned into a view.",
  },
  trafficSources: {
    id: "trafficSources",
    label: "Traffic Sources",
    format: "text",
    description: "Where views came from in the period.",
  },
  audienceInsights: {
    id: "audienceInsights",
    label: "Audience Insights",
    format: "text",
    description: "Age and gender share of the audience.",
  },
  revenue: {
    id: "revenue",
    label: "Estimated Revenue",
    format: "number",
    description: "Estimated revenue reported by YouTube when the monetary scope is granted.",
  },

  /* ---------- LinkedIn ---------- */
  pageVisitors: {
    id: "pageVisitors",
    label: "Page Visitors",
    format: "number",
    description: "Visits to the company page.",
  },
  clicks: { id: "clicks", label: "Clicks", format: "number", description: "Clicks on page content." },
  reactions: {
    id: "reactions",
    label: "Reactions",
    format: "number",
    description: "Reactions received on your content.",
  },
  followerGrowth: {
    id: "followerGrowth",
    label: "Follower Growth",
    format: "number",
    description: "Net new followers in the period.",
  },

  /* ---------- Website ---------- */
  bounceRate: {
    id: "bounceRate",
    label: "Bounce Rate",
    format: "percent",
    description: "Sessions with a single page view.",
  },
  avgSessionDuration: {
    id: "avgSessionDuration",
    label: "Avg. Session Duration",
    format: "duration",
    description: "Average length of a website session.",
  },
  pageViews: {
    id: "pageViews",
    label: "Page Views",
    format: "compact",
    description: "Total pages viewed on your website.",
  },

  /* ---------- Pinterest ---------- */
  monthlyViews: {
    id: "monthlyViews",
    label: "Monthly Views",
    format: "compact",
    description: "Profile views Pinterest reports for the account.",
  },
  totalPins: {
    id: "totalPins",
    label: "Total Pins",
    format: "number",
    description: "Pins saved to the account.",
  },
  pinClicks: {
    id: "pinClicks",
    label: "Pin Clicks",
    format: "number",
    description: "Clicks that open a pin.",
  },
  outboundClicks: {
    id: "outboundClicks",
    label: "Outbound Clicks",
    format: "number",
    description: "Clicks that leave Pinterest for your destination.",
  },
  topPinImpressions: {
    id: "topPinImpressions",
    label: "Top Pin Impressions",
    format: "compact",
    description: "Impressions across the account's highest-ranked pins — not an account total.",
  },
  topPinSaves: {
    id: "topPinSaves",
    label: "Top Pin Saves",
    format: "number",
    description: "Saves across the account's highest-ranked pins.",
  },
  topPinClicks: {
    id: "topPinClicks",
    label: "Top Pin Clicks",
    format: "number",
    description: "Pin clicks across the account's highest-ranked pins.",
  },
  topPinOutboundClicks: {
    id: "topPinOutboundClicks",
    label: "Top Pin Outbound Clicks",
    format: "number",
    description: "Outbound clicks across the account's highest-ranked pins.",
  },
  paidImpressions: {
    id: "paidImpressions",
    label: "Paid Impressions",
    format: "compact",
    description: "Impressions attributed to paid promotion.",
  },

  /* ---------- Threads ---------- */
  likes: { id: "likes", label: "Likes", format: "number", description: "Likes received." },
  quotes: {
    id: "quotes",
    label: "Quotes",
    format: "number",
    description: "Times your posts were quoted.",
  },
  postViews: {
    id: "postViews",
    label: "Recent Post Views",
    format: "compact",
    description: "Views across the most recent sampled posts.",
  },
  postEngagement: {
    id: "postEngagement",
    label: "Recent Post Engagement",
    format: "number",
    description: "Likes, replies, reposts and quotes across the most recent sampled posts.",
  },

  /* ---------- Snapchat Public Profile (organic) ---------- */
  storyReach: {
    id: "storyReach",
    label: "Story Reach",
    format: "compact",
    description: "Unique viewers of your stories.",
  },
  storySubscribes: {
    id: "storySubscribes",
    label: "Story Subscribes",
    format: "number",
    description: "Story subscribes attributed to the profile.",
  },
  spotlightViews: {
    id: "spotlightViews",
    label: "Spotlight Views",
    format: "compact",
    description: "Views on Spotlight content.",
  },
  spotlightReach: {
    id: "spotlightReach",
    label: "Spotlight Reach",
    format: "compact",
    description: "Unique viewers of Spotlight content.",
  },
  savedStoryViews: {
    id: "savedStoryViews",
    label: "Saved Story Views",
    format: "compact",
    description: "Views on saved stories.",
  },

  /* ---------- Snapchat Ads (paid) ---------- */
  adSpend: {
    id: "adSpend",
    label: "Ad Spend",
    format: "number",
    description: "Amount spent on paid campaigns in the account currency.",
  },
};

/* ------------------------------------------------------------------ generic metrics */

/**
 * Turns a raw metric id into a readable label: "avgSessionDuration" ->
 * "Avg Session Duration". Used for metric ids a source reports but the
 * registry has no entry for, so they are rendered instead of discarded.
 */
export function humanizeMetricId(metricId: string): string {
  const spaced = metricId
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/[_-]+/g, " ")
    .trim();
  if (!spaced) return metricId;
  return spaced.charAt(0).toUpperCase() + spaced.slice(1);
}

/** Best-effort format guess for an unregistered metric id. */
function inferMetricFormat(metricId: string): MetricFormat {
  const id = metricId.toLowerCase();
  if (/rate|percent|share|ratio|pct/.test(id)) return "percent";
  if (/duration|seconds|secs|time|watchtime|age_seconds/.test(id)) return "duration";
  if (/count|total|number|visitors|sessions|views|clicks|followers|likes|comments/.test(id)) {
    return "compact";
  }
  return "number";
}

/**
 * Resolves a metric definition, falling back to a generated one for ids a
 * source reports but this registry does not model. `registered` tells
 * callers whether the definition came from METRICS or was inferred.
 */
export function metricDefinition(
  metricId: string,
): MetricDef & { registered: boolean } {
  const known = METRICS[metricId];
  if (known) return { ...known, registered: true };
  return {
    id: metricId,
    label: humanizeMetricId(metricId),
    format: inferMetricFormat(metricId),
    description: "Reported by the connected source; details are source-specific.",
    registered: false,
  };
}

/** Does the registry model this metric id explicitly? */
export function isRegisteredMetric(metricId: string): boolean {
  return Object.prototype.hasOwnProperty.call(METRICS, metricId);
}

export const UNIVERSAL_METRIC_ORDER: UniversalMetricId[] = [
  "followers",
  "impressions",
  "reach",
  "engagement",
  "engagementRate",
  "audienceGrowth",
  "postsPublished",
];

export const CHART_METRIC_ORDER: ChartMetricId[] = [
  "followers",
  "impressions",
  "reach",
  "engagement",
  "engagementRate",
  "views",
  "sessions",
  "visitors",
  "conversions",
];

export interface PlatformDefinition {
  id: PlatformId;
  label: string;
  /** Series / badge colour used across charts and legends. */
  color: string;
  /** Favicon source; websites use a globe icon instead. */
  domain?: string;
  /** Universal metrics this network reports. */
  universal: UniversalMetricId[];
  /** Platform-specific metric ids (see METRICS). */
  custom: string[];
  /** Metrics offered in the chart selector. */
  chart: ChartMetricId[];
  /** Content table columns — the table renders only these. */
  content: ContentColumn[];
  /** Options for the content type filter. */
  contentTypes: string[];
}

const IG_CONTENT: ContentColumn[] = [
  { key: "thumb", label: "Thumbnail", type: "thumb" },
  { key: "caption", label: "Caption", type: "text" },
  { key: "publishedAt", label: "Published Date", type: "date" },
  { key: "likes", label: "Likes", type: "number", align: "right" },
  { key: "comments", label: "Comments", type: "number", align: "right" },
  { key: "shares", label: "Shares", type: "number", align: "right" },
  { key: "saves", label: "Saves", type: "number", align: "right" },
  { key: "reach", label: "Reach", type: "number", align: "right" },
  { key: "engagementRate", label: "Engagement Rate", type: "rate", align: "right" },
];

const TIKTOK_CONTENT: ContentColumn[] = [
  { key: "thumb", label: "Thumbnail", type: "thumb" },
  { key: "video", label: "Video", type: "text" },
  { key: "publishedAt", label: "Published Date", type: "date" },
  { key: "views", label: "Views", type: "number", align: "right" },
  { key: "likes", label: "Likes", type: "number", align: "right" },
  { key: "comments", label: "Comments", type: "number", align: "right" },
  { key: "shares", label: "Shares", type: "number", align: "right" },
  { key: "avgWatchTime", label: "Average Watch Time", type: "duration", align: "right" },
  { key: "completionRate", label: "Completion Rate", type: "rate", align: "right" },
];

const YOUTUBE_CONTENT: ContentColumn[] = [
  { key: "thumb", label: "Thumbnail", type: "thumb" },
  { key: "title", label: "Video Title", type: "text" },
  { key: "publishedAt", label: "Published Date", type: "date" },
  { key: "views", label: "Views", type: "number", align: "right" },
  { key: "watchHours", label: "Watch Hours", type: "number", align: "right" },
  { key: "subscribersGained", label: "Subscribers Gained", type: "number", align: "right" },
  { key: "avgViewDuration", label: "Average View Duration", type: "duration", align: "right" },
];

const X_CONTENT: ContentColumn[] = [
  { key: "content", label: "Post Content", type: "text" },
  { key: "publishedAt", label: "Published Date", type: "date" },
  { key: "likes", label: "Likes", type: "number", align: "right" },
  { key: "reposts", label: "Reposts", type: "number", align: "right" },
  { key: "replies", label: "Replies", type: "number", align: "right" },
  { key: "bookmarks", label: "Bookmarks", type: "number", align: "right" },
  { key: "linkClicks", label: "Link Clicks", type: "number", align: "right" },
];

const FACEBOOK_CONTENT: ContentColumn[] = [
  { key: "thumb", label: "Thumbnail", type: "thumb" },
  { key: "caption", label: "Caption", type: "text" },
  { key: "publishedAt", label: "Published Date", type: "date" },
  { key: "reactions", label: "Reactions", type: "number", align: "right" },
  { key: "comments", label: "Comments", type: "number", align: "right" },
  { key: "shares", label: "Shares", type: "number", align: "right" },
  { key: "reach", label: "Reach", type: "number", align: "right" },
  { key: "videoViews", label: "Video Views", type: "number", align: "right" },
];

const LINKEDIN_CONTENT: ContentColumn[] = [
  { key: "thumb", label: "Thumbnail", type: "thumb" },
  { key: "title", label: "Title", type: "text" },
  { key: "publishedAt", label: "Published Date", type: "date" },
  { key: "impressions", label: "Impressions", type: "number", align: "right" },
  { key: "clicks", label: "Clicks", type: "number", align: "right" },
  { key: "reactions", label: "Reactions", type: "number", align: "right" },
  { key: "engagementRate", label: "Engagement Rate", type: "rate", align: "right" },
];

const PINTEREST_CONTENT: ContentColumn[] = [
  { key: "thumb", label: "Thumbnail", type: "thumb" },
  { key: "title", label: "Pin Title", type: "text" },
  { key: "publishedAt", label: "Published Date", type: "date" },
  { key: "impressions", label: "Impressions", type: "number", align: "right" },
  { key: "saves", label: "Saves", type: "number", align: "right" },
  { key: "pinClicks", label: "Pin Clicks", type: "number", align: "right" },
  { key: "outboundClicks", label: "Outbound Clicks", type: "number", align: "right" },
  { key: "videoViews", label: "Video Views", type: "number", align: "right" },
];

const THREADS_CONTENT: ContentColumn[] = [
  { key: "content", label: "Post Content", type: "text" },
  { key: "publishedAt", label: "Published Date", type: "date" },
  { key: "views", label: "Views", type: "number", align: "right" },
  { key: "likes", label: "Likes", type: "number", align: "right" },
  { key: "replies", label: "Replies", type: "number", align: "right" },
  { key: "reposts", label: "Reposts", type: "number", align: "right" },
  { key: "quotes", label: "Quotes", type: "number", align: "right" },
  { key: "shares", label: "Shares", type: "number", align: "right" },
];

const SNAPCHAT_PROFILE_CONTENT: ContentColumn[] = [
  { key: "thumb", label: "Thumbnail", type: "thumb" },
  { key: "title", label: "Story", type: "text" },
  { key: "publishedAt", label: "Published Date", type: "date" },
  { key: "storyViews", label: "Story Views", type: "number", align: "right" },
  { key: "storyReach", label: "Story Reach", type: "number", align: "right" },
  { key: "replies", label: "Replies", type: "number", align: "right" },
  { key: "shares", label: "Shares", type: "number", align: "right" },
];

const SNAPCHAT_ADS_CONTENT: ContentColumn[] = [
  { key: "thumb", label: "Creative", type: "thumb" },
  { key: "title", label: "Campaign", type: "text" },
  { key: "publishedAt", label: "Published Date", type: "date" },
  { key: "impressions", label: "Impressions", type: "number", align: "right" },
  { key: "reach", label: "Reach", type: "number", align: "right" },
  { key: "clicks", label: "Clicks", type: "number", align: "right" },
  { key: "conversions", label: "Conversions", type: "number", align: "right" },
  { key: "adSpend", label: "Ad Spend", type: "number", align: "right" },
];

export const PLATFORMS: Record<PlatformId, PlatformDefinition> = {
  instagram: {
    id: "instagram",
    label: "Instagram",
    color: "#E1306C",
    domain: "instagram.com",
    universal: [
      "followers",
      "impressions",
      "reach",
      "engagement",
      "engagementRate",
      "audienceGrowth",
      "postsPublished",
    ],
    custom: [
      "saves",
      "profileVisits",
      "followerDemographics",
      "storyViews",
      "reelPlays",
      "websiteClicks",
    ],
    chart: ["followers", "impressions", "reach", "engagement", "engagementRate"],
    content: IG_CONTENT,
    contentTypes: ["Reel", "Story", "Image", "Carousel"],
  },
  tiktok: {
    id: "tiktok",
    label: "TikTok",
    color: "#0F766E",
    domain: "tiktok.com",
    universal: [
      "followers",
      "impressions",
      "reach",
      "engagement",
      "engagementRate",
      "audienceGrowth",
      "postsPublished",
    ],
    custom: [
      "videoCompletionRate",
      "avgWatchTime",
      "videoViews",
      "shares",
      "profileVisits",
      "audienceRetention",
    ],
    chart: ["followers", "views", "reach", "engagement", "engagementRate"],
    content: TIKTOK_CONTENT,
    contentTypes: ["Video", "Photo", "Live"],
  },
  facebook: {
    id: "facebook",
    label: "Facebook",
    color: "#1877F2",
    domain: "facebook.com",
    universal: [
      "followers",
      "impressions",
      "reach",
      "engagement",
      "engagementRate",
      "audienceGrowth",
      "postsPublished",
    ],
    custom: ["pageReactions", "pageVisits", "linkClicks", "videoViews", "audienceDemographics"],
    chart: ["followers", "impressions", "reach", "engagement", "engagementRate"],
    content: FACEBOOK_CONTENT,
    contentTypes: ["Post", "Video", "Story"],
  },
  x: {
    id: "x",
    label: "X",
    color: "#111827",
    domain: "x.com",
    universal: [
      "followers",
      "impressions",
      "reach",
      "engagement",
      "engagementRate",
      "audienceGrowth",
      "postsPublished",
    ],
    custom: ["bookmarkCount", "linkClicks", "reposts", "replies", "profileVisitsX"],
    chart: ["followers", "impressions", "reach", "engagement", "engagementRate"],
    content: X_CONTENT,
    contentTypes: ["Post", "Reply", "Thread"],
  },
  youtube: {
    id: "youtube",
    label: "YouTube",
    color: "#FF0000",
    domain: "youtube.com",
    // YouTube reports no reach metric — the card is hidden for it.
    universal: [
      "followers",
      "impressions",
      "engagement",
      "engagementRate",
      "audienceGrowth",
      "postsPublished",
    ],
    custom: ["watchHours", "subscriberSources", "avgViewDuration", "clickThroughRate", "trafficSources", "audienceInsights", "revenue"],
    chart: ["followers", "views", "impressions", "engagement", "engagementRate"],
    content: YOUTUBE_CONTENT,
    contentTypes: ["Video", "Short", "Live"],
  },
  linkedin: {
    id: "linkedin",
    label: "LinkedIn",
    color: "#0A66C2",
    domain: "linkedin.com",
    universal: [
      "followers",
      "impressions",
      "reach",
      "engagement",
      "engagementRate",
      "audienceGrowth",
      "postsPublished",
    ],
    custom: ["pageVisitors", "clicks", "reactions", "followerGrowth"],
    chart: ["followers", "impressions", "reach", "engagement", "engagementRate"],
    content: LINKEDIN_CONTENT,
    contentTypes: ["Post", "Article", "Video"],
  },
  pinterest: {
    id: "pinterest",
    label: "Pinterest",
    color: "#E60023",
    domain: "pinterest.com",
    // Pinterest reports no deduplicated organic reach and no period audience
    // growth; those cards are hidden rather than filled with invented data.
    universal: ["followers", "impressions", "engagement", "engagementRate"],
    custom: [
      "saves",
      "pinClicks",
      "outboundClicks",
      "videoViews",
      "monthlyViews",
      "totalPins",
      "topPinImpressions",
      "topPinSaves",
      "topPinClicks",
      "topPinOutboundClicks",
    ],
    chart: ["followers", "impressions", "engagement", "engagementRate"],
    content: PINTEREST_CONTENT,
    contentTypes: ["Pin", "Video Pin", "Idea Pin"],
  },
  threads: {
    id: "threads",
    label: "Threads",
    color: "#111827",
    domain: "threads.net",
    universal: ["followers", "engagement", "engagementRate", "audienceGrowth", "postsPublished"],
    custom: ["views", "likes", "replies", "reposts", "quotes", "shares", "postViews", "postEngagement"],
    chart: ["followers", "views", "engagement", "engagementRate"],
    content: THREADS_CONTENT,
    contentTypes: ["Post", "Reply", "Thread"],
  },
  snapchat_public_profile: {
    id: "snapchat_public_profile",
    label: "Snapchat Public Profile",
    color: "#FFFC00",
    domain: "snapchat.com",
    universal: ["followers", "impressions", "reach", "engagement", "engagementRate", "audienceGrowth"],
    custom: [
      "storyViews",
      "storyReach",
      "storySubscribes",
      "spotlightViews",
      "spotlightReach",
      "savedStoryViews",
      "replies",
      "shares",
    ],
    chart: ["followers", "impressions", "reach", "engagement", "engagementRate"],
    content: SNAPCHAT_PROFILE_CONTENT,
    contentTypes: ["Story", "Spotlight", "Saved Story"],
  },
  snapchat_ads: {
    id: "snapchat_ads",
    label: "Snapchat Ads",
    color: "#F2C200",
    domain: "snapchat.com",
    // Advertising reach and swipes are paid performance, never organic
    // audience data. The two Snapchat platforms stay separate end to end.
    universal: ["impressions", "reach", "engagementRate"],
    custom: ["adSpend", "clicks", "conversions", "videoViews"],
    chart: ["impressions", "reach", "engagementRate", "conversions"],
    content: SNAPCHAT_ADS_CONTENT,
    contentTypes: ["Snap Ad", "Story Ad", "Collection Ad"],
  },
  website: {
    id: "website",
    label: "Website",
    color: "#F97316",
    // Websites have no audience metrics; only impressions (page views).
    universal: ["impressions"],
    custom: ["sessions", "visitors", "conversions", "bounceRate", "avgSessionDuration", "pageViews"],
    chart: ["sessions", "visitors", "conversions", "impressions"],
    content: [],
    contentTypes: [],
  },
};

/** Does the platform report this metric at all? */
export function supportsMetric(platformId: PlatformId, metricId: string): boolean {
  const def = PLATFORMS[platformId];
  return (
    def.universal.includes(metricId as UniversalMetricId) ||
    def.custom.includes(metricId) ||
    def.chart.includes(metricId as ChartMetricId)
  );
}

/** Universal cards in display order, filtered to what the sources support. */
export function universalMetricsFor(platformIds: PlatformId[]): string[] {
  const unique = new Set(platformIds);
  return UNIVERSAL_METRIC_ORDER.filter((id) =>
    [...unique].some((pid) => PLATFORMS[pid].universal.includes(id)),
  );
}

export interface CustomMetricRef {
  platformId: PlatformId;
  metricId: string;
}

/** Platform-specific cards: one entry per (platform, metric), in registry order. */
export function customMetricsFor(platformIds: PlatformId[]): CustomMetricRef[] {
  const unique = [...new Set(platformIds)];
  return unique.flatMap((pid) => PLATFORMS[pid].custom.map((metricId) => ({ platformId: pid, metricId })));
}

/** Chart selector options supported by at least one selected platform. */
export function chartMetricsFor(platformIds: PlatformId[]): ChartMetricId[] {
  const unique = new Set(platformIds);
  return CHART_METRIC_ORDER.filter((id) =>
    [...unique].some((pid) => PLATFORMS[pid].chart.includes(id)),
  );
}
