import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  IntegrationError,
  SOCIAL_SCOPES,
  UpstreamHttpError,
  type AuthorizeOptions,
  type DiscoveredAccount,
  type IntegrationCredentialBag,
  type SocialAdapter,
  type SocialProduct,
  type SocialToken,
} from './integrations.types';
import { socialGet, socialPostForm } from './social-http.client';

/**
 * Pinterest API v5 (OAuth 2.0 + organic analytics + optional Ads analytics).
 *
 * Flow (verified against the official Pinterest OpenAPI description):
 *   1. https://www.pinterest.com/oauth/ -> authorization code. Pinterest uses a
 *      comma-separated `scope` list.
 *   2. POST https://api.pinterest.com/v5/oauth/token with HTTP Basic
 *      (`client_id:client_secret`) and form fields `grant_type=authorization_code`,
 *      `code`, `redirect_uri`. Access tokens last ~30 days; the continuous
 *      refresh token is long-lived and rotated on refresh.
 *   3. GET https://api.pinterest.com/v5/user_account with the Bearer token.
 *
 * Business accounts are preferred: `account_type` is surfaced so the UI can
 * show whether analytics are available. Organic (`user_accounts:read`,
 * `boards:read`, `pins:read`) and Ads (`ads:read`) are kept separate: ad
 * accounts are discovered ONLY when the person explicitly granted `ads:read`
 * for this authorization.
 */

const PINTEREST_AUTHORIZE_URL = 'https://www.pinterest.com/oauth/';
const PINTEREST_TOKEN_URL = 'https://api.pinterest.com/v5/oauth/token';
const PINTEREST_API = 'https://api.pinterest.com/v5';

/** Scope added per authorization only when paid ads reporting is requested. */
export const PINTEREST_ADS_SCOPE = 'ads:read';

/**
 * Prefixes ad-account rows so they can never collide with a user account id
 * and so the insights service can tell the two products apart without storing
 * another column.
 */
export const PINTEREST_AD_ACCOUNT_PREFIX = 'pinterest_ad:';

export interface PinterestUserAccount {
  id?: string;
  username?: string;
  account_type?: string;
  about?: string;
  website_url?: string;
  profile_image?: string;
  follower_count?: number;
  following_count?: number;
  board_count?: number;
  pin_count?: number;
  monthly_views?: number;
}

export interface PinterestAdAccount {
  id: string;
  name?: string;
  country?: string;
  currency?: string;
  permissions?: string[];
}

interface PinterestTokenResponse {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  scope?: string;
}

@Injectable()
export class PinterestAdapter implements SocialAdapter {
  readonly product: SocialProduct = 'pinterest';
  readonly displayName = 'Pinterest';

  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirect: string;
  private readonly baseScopes: string[];
  private readonly logger = new Logger(PinterestAdapter.name);

  constructor(config: ConfigService) {
    this.clientId = nonEmpty(config.get<string>('PINTEREST_CLIENT_ID'));
    this.clientSecret = nonEmpty(config.get<string>('PINTEREST_CLIENT_SECRET'));
    this.redirect =
      nonEmpty(config.get<string>('PINTEREST_REDIRECT_URI')) ||
      fallbackRedirect(config.get<string>('APP_BASE_URL'), '/auth/pinterest/callback');
    this.baseScopes = parseScopes(config.get<string>('PINTEREST_SCOPES'), SOCIAL_SCOPES.pinterest);
    if (!this.clientId || !this.clientSecret) {
      this.logger.warn(
        `Pinterest OAuth is incomplete — PINTEREST_CLIENT_ID is ${this.clientId ? 'set' : 'MISSING'}, ` +
          `PINTEREST_CLIENT_SECRET is ${this.clientSecret ? 'set' : 'MISSING'}. ` +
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

  requestedScopes(options?: AuthorizeOptions): string[] {
    return options?.includeAds ? [...this.baseScopes, PINTEREST_ADS_SCOPE] : [...this.baseScopes];
  }

  buildAuthorizeUrl(state: string, options?: AuthorizeOptions): string {
    this.assertConfigured();
    const url = new URL(PINTEREST_AUTHORIZE_URL);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', this.redirect);
    url.searchParams.set('scope', this.requestedScopes(options).join(','));
    url.searchParams.set('state', state);
    return url.toString();
  }

  async exchangeCode(code: string, options?: AuthorizeOptions): Promise<SocialToken> {
    this.assertConfigured();
    const body = await socialPostForm<PinterestTokenResponse>(
      PINTEREST_TOKEN_URL,
      { grant_type: 'authorization_code', code, redirect_uri: this.redirect },
      { authorization: basicAuth(this.clientId, this.clientSecret) },
    );
    if (!body.access_token) {
      throw new IntegrationError('UPSTREAM_ERROR', 'Pinterest did not return an access token. Please try again.', 502);
    }
    return {
      accessToken: body.access_token,
      expiresAt: secondsFromNow(body.expires_in),
      scopes: parseScopes(body.scope, this.requestedScopes(options)),
      refreshToken: body.refresh_token ?? null,
      refreshTokenExpiresAt: secondsFromNow(body.refresh_token_expires_in),
    };
  }

  async refresh(bag: IntegrationCredentialBag): Promise<IntegrationCredentialBag> {
    if (!bag.refreshToken) {
      throw new IntegrationError(
        'NEEDS_REAUTH',
        'Pinterest must be reconnected — no refresh token was issued for this authorization.',
        409,
      );
    }
    const body = await socialPostForm<PinterestTokenResponse>(
      PINTEREST_TOKEN_URL,
      { grant_type: 'refresh_token', refresh_token: bag.refreshToken },
      { authorization: basicAuth(this.clientId, this.clientSecret) },
    );
    if (!body.access_token) {
      throw new IntegrationError('NEEDS_REAUTH', 'Pinterest must be reconnected to keep syncing.', 409);
    }
    return {
      ...bag,
      accessToken: body.access_token,
      tokenExpiresAt: body.expires_in ? secondsFromNow(body.expires_in)!.toISOString() : '',
      tokenIssuedAt: new Date().toISOString(),
      ...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
      ...(body.refresh_token_expires_in
        ? { refreshTokenExpiresAt: secondsFromNow(body.refresh_token_expires_in)!.toISOString() }
        : {}),
      ...(body.scope ? { scopes: parseScopes(body.scope, bag.scopes?.split(',')).join(',') } : {}),
    };
  }

  async discoverAccounts(accessToken: string, bag?: IntegrationCredentialBag): Promise<DiscoveredAccount[]> {
    const user = await readPinterestUserAccount(accessToken);
    const username = user.username?.trim() ?? '';
    const id = user.id?.trim() || username;
    if (!id) {
      throw new IntegrationError('NO_ACCOUNTS', 'Pinterest did not return an account for this login.', 422);
    }

    const accountType = user.account_type?.trim() || 'Pinterest account';
    const accounts: DiscoveredAccount[] = [
      {
        providerAccountId: id,
        displayName: username ? `@${username}` : 'Pinterest account',
        kind: 'PINTEREST_ACCOUNT',
        username: username || null,
        profileUrl: username ? `https://www.pinterest.com/${encodeURIComponent(username)}/` : null,
        tasks: [],
        linkedInstagram: null,
        accountType,
        accessToken,
        expiresAt: null,
      },
    ];

    // Ads are a separate product boundary. Only look for ad accounts when the
    // person actually granted `ads:read` during this authorization.
    const granted = (bag?.scopes ?? '').split(/[\s,]+/).filter(Boolean);
    if (!granted.includes(PINTEREST_ADS_SCOPE)) return accounts;

    let adAccounts: PinterestAdAccount[];
    try {
      adAccounts = await listPinterestAdAccounts(accessToken);
    } catch (error) {
      // A 401 means the token itself is gone and must surface. A 403 (app not
      // approved for ads, no ad account access) must not break the organic
      // connection that was just granted.
      if (error instanceof UpstreamHttpError && error.kind === 'AUTH' && error.httpStatus === 401) throw error;
      return accounts;
    }

    for (const adAccount of adAccounts) {
      accounts.push({
        providerAccountId: `${PINTEREST_AD_ACCOUNT_PREFIX}${adAccount.id}`,
        displayName: adAccount.name?.trim() || `Pinterest ad account ${adAccount.id}`,
        kind: 'PINTEREST_AD_ACCOUNT',
        username: null,
        profileUrl: null,
        tasks: adAccount.permissions ?? [],
        linkedInstagram: null,
        accountType: adAccount.currency ? `Ads · ${adAccount.currency}` : 'Pinterest ad account',
        accessToken,
        expiresAt: null,
      });
    }
    return accounts;
  }

  private assertConfigured(): void {
    if (this.configured) return;
    throw new IntegrationError(
      'NOT_CONFIGURED',
      'Pinterest login is not configured on this server: PINTEREST_CLIENT_ID / PINTEREST_CLIENT_SECRET are missing in backend/.env.',
      503,
    );
  }
}

/** `GET /v5/user_account` — the token owner's account. */
export async function readPinterestUserAccount(token: string): Promise<PinterestUserAccount> {
  return socialGet<PinterestUserAccount>(`${PINTEREST_API}/user_account`, {}, bearer(token));
}

/**
 * `GET /v5/ad_accounts` — every ad account the token user can access (owned or
 * shared through Business Access). Paginated with `bookmark`.
 */
export async function listPinterestAdAccounts(token: string, maxPages = 5): Promise<PinterestAdAccount[]> {
  const accounts: PinterestAdAccount[] = [];
  let bookmark: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const body = await socialGet<{ items?: PinterestAdAccount[]; bookmark?: string | null }>(
      `${PINTEREST_API}/ad_accounts`,
      { page_size: 100, bookmark },
      bearer(token),
    );
    for (const item of body.items ?? []) {
      if (item?.id) accounts.push(item);
    }
    if (!body.bookmark) break;
    bookmark = body.bookmark;
  }
  return accounts;
}

export function pinterestBearer(token: string): Record<string, string> {
  return bearer(token);
}

function bearer(token: string): Record<string, string> {
  return { authorization: `Bearer ${token}` };
}

function basicAuth(clientId: string, clientSecret: string): string {
  return `Basic ${Buffer.from(`${clientId}:${clientSecret}`).toString('base64')}`;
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
