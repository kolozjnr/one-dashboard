import { HttpException } from '@nestjs/common';

// External-account integration contract (Instagram, Facebook, TikTok, TikTok
// for Business, X, YouTube, LinkedIn member, LinkedIn Page, Pinterest, Threads,
// Snapchat Public Profile, Snapchat Ads, Spotify, Slack). Mirrors the
// payment-gateway pattern: controllers and the orchestrating service speak
// only this vocabulary, and only the adapters below know provider host names,
// endpoints or scope names.
//
// Spotify and Slack are deliberately NOT social networks. They reuse the OAuth
// plumbing (signed state, vault, signed-state callbacks) but not the
// follower/post metric model: their insights report only what the official
// Spotify Web API / Slack Web API actually exposes (library and listening
// inventory for Spotify; workspace and channel metadata for Slack).
//
// The products intentionally keep SEPARATE permission sets. Instagram Login
// (`instagram_business_*` on graph.instagram.com), Facebook Login
// (`pages_*` / `read_insights` on graph.facebook.com), the TikTok Display API
// (`user.info.*` / `video.list` on open.tiktokapis.com), the TikTok API for
// Business (advertiser-authorized `Access-Token` on business-api.tiktok.com),
// X OAuth 2.0 (`tweet.read` / `users.read` / `offline.access`), Google OAuth
// 2.0 (`youtube.readonly` / `yt-analytics.readonly` + optional monetary) and
// LinkedIn OAuth 2.0 (member analytics vs organization admin/social) are
// different API flows with different app-review requirements — scopes are
// never combined across products.
export const SOCIAL_PRODUCTS = [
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
] as const;

export type SocialProduct = (typeof SOCIAL_PRODUCTS)[number];

export function isSocialProduct(value: string): value is SocialProduct {
  return (SOCIAL_PRODUCTS as readonly string[]).includes(value);
}

/**
 * Minimal scope sets for each flow. Requested verbatim from the person
 * connecting — never merged across products, never expanded "just in case".
 */
export const SOCIAL_SCOPES: Record<SocialProduct, readonly string[]> = {
  // Instagram API with Instagram Login — graph.instagram.com
  instagram: ['instagram_business_basic', 'instagram_business_manage_insights'],
  // Facebook Login for Pages — graph.facebook.com
  facebook: ['pages_show_list', 'pages_read_engagement', 'read_insights'],
  // TikTok Login Kit + Display API — open.tiktokapis.com (comma-separated).
  // Basic profile, profile stats and the user's video list only: the Display
  // API carries NO advertising or content analytics, so nothing here can ever
  // be reported as business analytics (see tiktok_business below).
  tiktok: ['user.info.basic', 'user.info.profile', 'user.info.stats', 'video.list'],
  // TikTok API for Business has no OAuth scope list: the advertiser grants
  // account access on ads.tiktok.com/marketing_api/auth and every call is
  // authorized by the resulting Access-Token header.
  tiktok_business: [],
  // X OAuth 2.0 (PKCE). `follows.read` is deliberately NOT requested — this
  // module never calls a follower/following endpoint; add it here (and only
  // here) when such a feature lands.
  x: ['users.read', 'tweet.read', 'offline.access'],
  // Google OAuth 2.0 — read-only channel data plus read-only analytics. The
  // monetary scope is NOT here: it is added per authorization only when the
  // person explicitly enables revenue analytics (AuthorizeOptions.includeRevenue).
  youtube: [
    'https://www.googleapis.com/auth/youtube.readonly',
    'https://www.googleapis.com/auth/yt-analytics.readonly',
  ],
  // LinkedIn member analytics. `openid profile` are the Sign In with LinkedIn
  // product; the two analytics scopes need Community Management API approval.
  // Every default is env-overridable because an unapproved scope makes
  // LinkedIn reject the whole authorization request.
  linkedin: ['openid', 'profile', 'r_member_postAnalytics', 'r_member_profileAnalytics'],
  // LinkedIn Company/Organization Page analytics. `r_organization_admin` reads
  // the Page and its follower network size, `r_organization_social` the share
  // statistics, `r_organization_followers` the follower gains.
  linkedin_page: [
    'openid',
    'profile',
    'r_organization_admin',
    'r_organization_social',
    'r_organization_followers',
  ],
  // Pinterest API v5. Organic analytics only by default: the person's account,
  // boards and pins. `ads:read` is NOT requested implicitly — it is added per
  // authorization only when paid ads reporting is explicitly enabled
  // (AuthorizeOptions.includeAds).
  pinterest: ['user_accounts:read', 'boards:read', 'pins:read'],
  // Official Threads API. Read-only profile + insights. Publishing scopes are
  // deliberately absent because this module never publishes a Threads post.
  threads: ['threads_basic', 'threads_manage_insights'],
  // Snapchat Public Profile (organic) and Marketing/Ads are SEPARATE products
  // with separate apps/scopes. Marketing API access never implies organic
  // profile stats, and the profile scope never grants advertiser reporting.
  snapchat_public_profile: ['snapchat-profile-api'],
  snapchat_ads: ['snapchat-marketing-api'],
  // Spotify Web API. All read-only: profile, the user's playlists and saved
  // library, plus the user's own top/recent listening. These scopes expose no
  // artist analytics — Spotify does not publish stream counts, monthly
  // listeners or listener demographics through the Web API.
  spotify: [
    'user-read-private',
    'playlist-read-private',
    'user-library-read',
    'user-top-read',
    'user-read-recently-played',
  ],
  // Slack workspace + public channel metadata. User scopes are requested via
  // `user_scope` so the grant reflects the person, not the app's bot. Message
  // history is NEVER requested by default: `channels:history` is opt-in via
  // AuthorizeOptions.includeActivity and is limited to public channels.
  slack: ['team:read', 'channels:read'],
};

/** IntegrationProvider.key used for each product's ConnectedAccount rows. */
export const SOCIAL_PROVIDER_KEYS: Record<SocialProduct, string> = {
  instagram: 'instagram',
  facebook: 'facebook',
  tiktok: 'tiktok',
  tiktok_business: 'tiktok_business',
  x: 'x',
  youtube: 'youtube',
  linkedin: 'linkedin',
  linkedin_page: 'linkedin_page',
  pinterest: 'pinterest',
  threads: 'threads',
  snapchat_public_profile: 'snapchat_public_profile',
  snapchat_ads: 'snapchat_ads',
  spotify: 'spotify',
  slack: 'slack',
};

/** Every provider key this module owns, for workspace-wide queries. */
export const SOCIAL_PROVIDER_KEY_LIST: readonly string[] = Object.values(SOCIAL_PROVIDER_KEYS);

export const SOCIAL_PROVIDER_LABELS: Record<SocialProduct, string> = {
  instagram: 'Instagram',
  facebook: 'Facebook',
  tiktok: 'TikTok',
  tiktok_business: 'TikTok for Business',
  x: 'X',
  youtube: 'YouTube',
  linkedin: 'LinkedIn',
  linkedin_page: 'LinkedIn Page',
  pinterest: 'Pinterest',
  threads: 'Threads',
  snapchat_public_profile: 'Snapchat Public Profile',
  snapchat_ads: 'Snapchat Ads',
  spotify: 'Spotify',
  slack: 'Slack',
};

/** Decrypted credential bag (all values are strings once sealed as JSON). */
export type IntegrationCredentialBag = Record<string, string>;

export interface SocialToken {
  accessToken: string;
  /** null = provider reports a non-expiring token (Facebook Page tokens). */
  expiresAt: Date | null;
  /** Scopes the person actually granted, as reported by the provider. */
  scopes: string[];
  /** Rotating refresh token (TikTok, X); absent when the provider has none. */
  refreshToken?: string | null;
  refreshTokenExpiresAt?: Date | null;
}

export type SocialAccountKind =
  | 'INSTAGRAM_ACCOUNT'
  | 'FACEBOOK_PAGE'
  | 'TIKTOK_ACCOUNT'
  | 'TIKTOK_BUSINESS_ADVERTISER'
  | 'X_ACCOUNT'
  | 'YOUTUBE_CHANNEL'
  | 'LINKEDIN_MEMBER'
  | 'LINKEDIN_ORGANIZATION'
  | 'PINTEREST_ACCOUNT'
  | 'PINTEREST_AD_ACCOUNT'
  | 'THREADS_ACCOUNT'
  | 'SNAPCHAT_PUBLIC_PROFILE'
  | 'SNAPCHAT_AD_ACCOUNT'
  | 'SPOTIFY_ACCOUNT'
  | 'SLACK_WORKSPACE';

export interface DiscoveredAccount {
  /** Provider's stable id: IG user id, Facebook Page id, TikTok open_id, ... */
  providerAccountId: string;
  displayName: string;
  kind: SocialAccountKind;
  username: string | null;
  profileUrl: string | null;
  /** Page tasks the person holds (ANALYZE, CREATE_CONTENT, ...); empty otherwise. */
  tasks: string[];
  /** Professional Instagram account linked to a Facebook Page, when eligible. */
  linkedInstagram: { id: string; username: string } | null;
  /** Instagram account_type (Business / Media_Creator) when known. */
  accountType?: string;
  /** Token to use for this account's API calls (Page token for Facebook). */
  accessToken: string;
  expiresAt: Date | null;
}

/** Extra material some flows must carry through the signed `state`. */
export interface AuthorizeOptions {
  /** PKCE code_verifier (X OAuth 2.0); bound into the signed state. */
  codeVerifier?: string;
  /**
   * YouTube only: request the monetary analytics scope for this authorization.
   * It is never added to the default set because Google reviews/surfaces it
   * differently and a channel may not be monetized.
   */
  includeRevenue?: boolean;
  /**
   * Pinterest only: also request `ads:read` so the authorization can report
   * paid ads analytics and discover ad accounts. Never enabled implicitly.
   */
  includeAds?: boolean;
  /**
   * Slack only: also request `channels:history` so public-channel message
   * activity can be counted. Private channels and DMs are never requested or
   * read. Never enabled implicitly.
   */
  includeActivity?: boolean;
}

export interface SocialAdapter {
  readonly product: SocialProduct;
  readonly displayName: string;
  /** True when the required client id/secret/redirect env vars are present. */
  readonly configured: boolean;
  /** Absolute redirect URI registered with the provider for this flow. */
  readonly redirectUri: string;
  /** Optional PKCE/extra material to bind into the signed state. */
  prepareAuthorization?(): AuthorizeOptions;
  /**
   * Scopes this flow requests, which may be env-overridden (LinkedIn) or
   * depend on the authorization options (YouTube revenue, Pinterest ads).
   * Defaults to SOCIAL_SCOPES[product] when omitted.
   */
  requestedScopes?(options?: AuthorizeOptions): string[];
  buildAuthorizeUrl(state: string, options?: AuthorizeOptions): string;
  exchangeCode(code: string, options?: AuthorizeOptions): Promise<SocialToken>;
  /**
   * Proactive refresh from the stored credential bag. Rotating providers
   * (TikTok, X) MUST return the new refresh token in the returned bag.
   * Throws IntegrationError NEEDS_REAUTH when the token can no longer be
   * refreshed; other failures are treated as transient by the caller.
   */
  refresh(bag: IntegrationCredentialBag): Promise<IntegrationCredentialBag>;
  discoverAccounts(accessToken: string, bag?: IntegrationCredentialBag): Promise<DiscoveredAccount[]>;
}

/**
 * Integration-level failure. `message` is always safe to surface to the person
 * connecting: it never contains tokens, app secrets or raw provider payloads.
 */
export class IntegrationError extends HttpException {
  constructor(
    readonly code:
      | 'NOT_CONFIGURED'
      | 'STATE_INVALID'
      | 'ACCESS_DENIED'
      | 'UPSTREAM_ERROR'
      | 'BAD_RESPONSE'
      | 'NO_ACCOUNTS'
      | 'UNSUPPORTED_ACCOUNT'
      | 'REVOKED_PERMISSION'
      | 'NEEDS_REAUTH'
      | 'SELECTION_EXPIRED',
    message: string,
    status = 400,
  ) {
    // Extending HttpException (rather than Error) keeps the adapter's intended
    // HTTP status: without this the global filter treated every
    // IntegrationError as a generic 500, hiding e.g. a legitimate 503
    // NOT_CONFIGURED behind an internal-server-error response.
    super({ code, message }, status);
    this.name = 'IntegrationError';
  }
}

/** Provider-facing Graph/OAuth failure, normalized by meta-graph.client. */
export class MetaGraphError extends Error {
  constructor(
    readonly kind: 'AUTH' | 'RATE_LIMIT' | 'UPSTREAM' | 'BAD_RESPONSE',
    message: string,
    readonly httpStatus?: number,
    readonly graphCode?: number,
    readonly graphSubcode?: number,
  ) {
    super(message);
    this.name = 'MetaGraphError';
  }

  /**
   * True when the provider says the token or its permissions are gone
   * (revoked, expired or invalidated) — the account needs re-authorization.
   * Codes verified against Meta's error reference: 190/458, 190/463,
   * 190/467, 190/490 (token problems), 10/102/200 (permission or session loss).
   */
  get indicatesRevocation(): boolean {
    if (this.kind !== 'AUTH') return false;
    if (this.graphCode === 190 && [458, 463, 467, 490].includes(this.graphSubcode ?? -1)) return true;
    return [10, 102, 200].includes(this.graphCode ?? -1);
  }
}

/**
 * Provider-facing failure for the non-Meta HTTP clients (TikTok, X). Same
 * four kinds as MetaGraphError so the orchestrating service can treat every
 * provider uniformly, plus the provider's own error code when it has one.
 */
export class UpstreamHttpError extends Error {
  constructor(
    readonly kind: 'AUTH' | 'RATE_LIMIT' | 'UPSTREAM' | 'BAD_RESPONSE',
    message: string,
    readonly httpStatus?: number,
    readonly providerCode?: string | number,
  ) {
    super(message);
    this.name = 'UpstreamHttpError';
  }

  /** An AUTH failure means the token is gone — re-authorization required. */
  get indicatesRevocation(): boolean {
    return this.kind === 'AUTH';
  }
}

/** True when *any* provider says the stored grant is gone. */
export function indicatesRevocation(error: unknown): boolean {
  if (error instanceof MetaGraphError) return error.indicatesRevocation;
  if (error instanceof UpstreamHttpError) return error.indicatesRevocation;
  return false;
}
