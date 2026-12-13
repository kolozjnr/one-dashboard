import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  IntegrationError,
  SOCIAL_SCOPES,
  type AuthorizeOptions,
  type DiscoveredAccount,
  type IntegrationCredentialBag,
  type SocialAdapter,
  type SocialProduct,
  type SocialToken,
} from './integrations.types';
import { socialGet, socialPostForm } from './social-http.client';

/**
 * Snapchat OAuth 2.0 for TWO distinct products:
 *
 *  - `snapchat_public_profile` — organic Public Profile analytics. Scope
 *    `snapchat-profile-api`, endpoints on businessapi.snapchat.com.
 *  - `snapchat_ads` — Marketing/Ads analytics. Scope
 *    `snapchat-marketing-api`, endpoints on adsapi.snapchat.com.
 *
 * They share the Snap authorization page and one callback path, but the signed
 * state carries which product was started. Marketing API access never implies
 * organic profile stats and the profile scope never grants advertiser
 * reporting; each product has its own client id/secret env pair (falling back
 * to the shared SNAPCHAT_CLIENT_ID / SNAPCHAT_CLIENT_SECRET when one app owns
 * both scopes).
 *
 * Verified against the Snap docs:
 *  - authorize: https://accounts.snapchat.com/login/oauth2/authorize
 *  - token:     https://accounts.snapchat.com/login/oauth2/access_token
 *  - access tokens last 3600s; the refresh token is rotated on refresh.
 */

const SNAPCHAT_AUTHORIZE_URL = 'https://accounts.snapchat.com/login/oauth2/authorize';
const SNAPCHAT_TOKEN_URL = 'https://accounts.snapchat.com/login/oauth2/access_token';
const SNAPCHAT_BUSINESS_API = 'https://businessapi.snapchat.com/v1';
const SNAPCHAT_ADS_API = 'https://adsapi.snapchat.com/v1';

interface SnapchatTokenResponse {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
}

abstract class SnapchatOAuthAdapter implements SocialAdapter {
  abstract readonly product: SocialProduct;
  abstract readonly displayName: string;

  protected readonly clientId: string;
  protected readonly clientSecret: string;
  protected readonly redirect: string;
  protected readonly scopes: string[];
  protected readonly logger: Logger;

  constructor(
    config: ConfigService,
    envPrefix: 'SNAPCHAT_PROFILE' | 'SNAPCHAT_ADS',
    defaults: readonly string[],
    loggerName: string,
  ) {
    this.clientId = nonEmpty(config.get<string>(`${envPrefix}_CLIENT_ID`)) || nonEmpty(config.get<string>('SNAPCHAT_CLIENT_ID'));
    this.clientSecret =
      nonEmpty(config.get<string>(`${envPrefix}_CLIENT_SECRET`)) || nonEmpty(config.get<string>('SNAPCHAT_CLIENT_SECRET'));
    this.redirect =
      nonEmpty(config.get<string>(`${envPrefix}_REDIRECT_URI`)) ||
      nonEmpty(config.get<string>('SNAPCHAT_REDIRECT_URI')) ||
      fallbackRedirect(config.get<string>('APP_BASE_URL'), '/auth/snapchat/callback');
    this.scopes = parseScopes(config.get<string>(`${envPrefix}_SCOPES`), defaults);
    this.logger = new Logger(loggerName);
    if (!this.clientId || !this.clientSecret) {
      this.logger.warn(
        `Snapchat OAuth (${envPrefix}) is incomplete — client id is ${this.clientId ? 'set' : 'MISSING'}, ` +
          `client secret is ${this.clientSecret ? 'set' : 'MISSING'}. ` +
          `Register exactly "${this.redirect}" as the redirect URI.`,
      );
    }
  }

  get configured(): boolean {
    return Boolean(this.clientId && this.clientSecret && this.redirect);
  }

  get redirectUri(): string {
    return this.redirect;
  }

  requestedScopes(): string[] {
    return [...this.scopes];
  }

  buildAuthorizeUrl(state: string, _options?: AuthorizeOptions): string {
    this.assertConfigured();
    const url = new URL(SNAPCHAT_AUTHORIZE_URL);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', this.redirect);
    // Snap scopes are space-separated; each product requests exactly one.
    url.searchParams.set('scope', this.scopes.join(' '));
    url.searchParams.set('state', state);
    return url.toString();
  }

  async exchangeCode(code: string): Promise<SocialToken> {
    this.assertConfigured();
    const body = await socialPostForm<SnapchatTokenResponse>(SNAPCHAT_TOKEN_URL, {
      grant_type: 'authorization_code',
      client_id: this.clientId,
      client_secret: this.clientSecret,
      code,
      redirect_uri: this.redirect,
    });
    if (!body.access_token) {
      throw new IntegrationError('UPSTREAM_ERROR', 'Snapchat did not return an access token. Please try again.', 502);
    }
    return {
      accessToken: body.access_token,
      expiresAt: secondsFromNow(body.expires_in),
      scopes: parseScopes(body.scope, this.scopes),
      refreshToken: body.refresh_token ?? null,
    };
  }

  async refresh(bag: IntegrationCredentialBag): Promise<IntegrationCredentialBag> {
    if (!bag.refreshToken) {
      throw new IntegrationError('NEEDS_REAUTH', `${this.displayName} must be reconnected to keep syncing.`, 409);
    }
    const body = await socialPostForm<SnapchatTokenResponse>(SNAPCHAT_TOKEN_URL, {
      grant_type: 'refresh_token',
      client_id: this.clientId,
      client_secret: this.clientSecret,
      refresh_token: bag.refreshToken,
    });
    if (!body.access_token) {
      throw new IntegrationError('NEEDS_REAUTH', `${this.displayName} must be reconnected to keep syncing.`, 409);
    }
    return {
      ...bag,
      accessToken: body.access_token,
      tokenExpiresAt: body.expires_in ? secondsFromNow(body.expires_in)!.toISOString() : '',
      tokenIssuedAt: new Date().toISOString(),
      // Snap rotates the refresh token; always replace when a new one arrives.
      ...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
      ...(body.scope ? { scopes: parseScopes(body.scope, bag.scopes?.split(',')).join(',') } : {}),
    };
  }

  abstract discoverAccounts(accessToken: string): Promise<DiscoveredAccount[]>;

  protected assertConfigured(): void {
    if (this.configured) return;
    throw new IntegrationError(
      'NOT_CONFIGURED',
      `${this.displayName} login is not configured on this server: Snapchat OAuth client id/secret are missing in backend/.env.`,
      503,
    );
  }
}

/** Organic Public Profile product. */
@Injectable()
export class SnapchatPublicProfileAdapter extends SnapchatOAuthAdapter {
  readonly product: SocialProduct = 'snapchat_public_profile';
  readonly displayName = 'Snapchat Public Profile';

  constructor(config: ConfigService) {
    super(config, 'SNAPCHAT_PROFILE', SOCIAL_SCOPES.snapchat_public_profile, SnapchatPublicProfileAdapter.name);
  }

  async discoverAccounts(accessToken: string): Promise<DiscoveredAccount[]> {
    const profile = await readSnapchatPublicProfile(accessToken);
    if (!profile?.id) {
      throw new IntegrationError(
        'NO_ACCOUNTS',
        'No Snapchat Public Profile was found for this login. The Public Profile API is allowlist-only and the app needs snapchat-profile-api.',
        422,
      );
    }
    const username = profile.snap_user_name?.trim() ?? '';
    return [
      {
        providerAccountId: profile.id,
        displayName: profile.display_name?.trim() || (username ? `@${username}` : 'Snapchat Public Profile'),
        kind: 'SNAPCHAT_PUBLIC_PROFILE',
        username: username || null,
        profileUrl: username ? `https://www.snapchat.com/@${encodeURIComponent(username)}` : null,
        tasks: [],
        linkedInstagram: null,
        accountType: profile.profile_tier?.trim() || 'Public Profile',
        accessToken,
        expiresAt: null,
      },
    ];
  }
}

/** Paid Marketing/Ads product (advertiser reporting only). */
@Injectable()
export class SnapchatAdsAdapter extends SnapchatOAuthAdapter {
  readonly product: SocialProduct = 'snapchat_ads';
  readonly displayName = 'Snapchat Ads';

  constructor(config: ConfigService) {
    super(config, 'SNAPCHAT_ADS', SOCIAL_SCOPES.snapchat_ads, SnapchatAdsAdapter.name);
  }

  async discoverAccounts(accessToken: string): Promise<DiscoveredAccount[]> {
    const adAccounts = await listSnapchatAdAccounts(accessToken);
    if (!adAccounts.length) {
      throw new IntegrationError(
        'NO_ACCOUNTS',
        'No Snapchat ad accounts were found for this login. The account needs Marketing API access and an ad-account role.',
        422,
      );
    }
    return adAccounts.map((adAccount) => ({
      providerAccountId: adAccount.id,
      displayName: adAccount.name?.trim() || `Snapchat ad account ${adAccount.id}`,
      kind: 'SNAPCHAT_AD_ACCOUNT' as const,
      username: null,
      profileUrl: null,
      tasks: adAccount.roles ?? [],
      linkedInstagram: null,
      accountType: adAccount.currency ? `Ads · ${adAccount.currency}` : 'Snapchat ad account',
      accessToken,
      expiresAt: null,
    }));
  }
}

export interface SnapchatPublicProfile {
  id?: string;
  organization_id?: string;
  display_name?: string;
  description?: string;
  snap_user_name?: string;
  profile_tier?: string;
  profile_type?: string;
  subscriber_count?: string | number;
  logo_urls?: Record<string, string>;
}

export interface SnapchatAdAccount {
  id: string;
  name?: string;
  status?: string;
  type?: string;
  currency?: string;
  timezone?: string;
  roles?: string[];
}

/** `GET /v1/public_profiles/my_profile` (profile-scope token). */
export async function readSnapchatPublicProfile(token: string): Promise<SnapchatPublicProfile | null> {
  const body = await socialGet<{
    request_status?: string;
    public_profile?: SnapchatPublicProfile;
    public_profiles?: Array<{ public_profile?: SnapchatPublicProfile }>;
  }>(`${SNAPCHAT_BUSINESS_API}/public_profiles/my_profile`, {}, bearer(token));
  return body.public_profile ?? body.public_profiles?.[0]?.public_profile ?? null;
}

/**
 * `GET /v1/me/organizations?with_ad_accounts=true` (marketing-scope token).
 * Returns the ad accounts the authenticated user can report on.
 */
export async function listSnapchatAdAccounts(token: string): Promise<SnapchatAdAccount[]> {
  const body = await socialGet<{
    request_status?: string;
    organizations?: Array<{
      sub_request_status?: string;
      organization?: { id?: string; name?: string; ad_accounts?: SnapchatAdAccount[] };
    }>;
  }>(`${SNAPCHAT_ADS_API}/me/organizations`, { with_ad_accounts: 'true' }, bearer(token));

  const accounts: SnapchatAdAccount[] = [];
  for (const entry of body.organizations ?? []) {
    for (const account of entry.organization?.ad_accounts ?? []) {
      if (account?.id) accounts.push(account);
    }
  }
  return accounts;
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function parseScopes(raw: string | undefined, fallback: readonly string[]): string[] {
  const scopes = (raw ?? '')
    .split(/[\s,]+/)
    .map((scope) => scope.trim())
    .filter(Boolean);
  return scopes.length ? scopes : [...fallback];
}

function secondsFromNow(seconds?: number): Date | null {
  if (typeof seconds !== 'number' || !Number.isFinite(seconds) || seconds <= 0) return null;
  return new Date(Date.now() + seconds * 1000);
}

function nonEmpty(value: string | undefined): string {
  return value && value.trim() ? value.trim() : '';
}

function fallbackRedirect(baseUrl: string | undefined, path: string): string {
  return baseUrl ? `${baseUrl.replace(/\/+$/, '')}${path}` : '';
}
