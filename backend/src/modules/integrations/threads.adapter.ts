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
 * Official Threads API (Meta).
 *
 * Flow (verified against the Threads developer docs):
 *   1. https://threads.com/oauth/authorize -> authorization code. Threads uses
 *      its own app id/secret (Meta issues separate credentials from Facebook).
 *   2. POST https://graph.threads.net/oauth/access_token -> short-lived token
 *      (1 hour).
 *   3. GET https://graph.threads.net/access_token?grant_type=th_exchange_token
 *      -> long-lived token (60 days).
 *   4. GET https://graph.threads.net/refresh_access_token?grant_type=th_refresh_token
 *      renews a long-lived token that is at least 24 hours old.
 *
 * Only read scopes are requested: `threads_basic` and
 * `threads_manage_insights`. Publishing/reply permissions are deliberately
 * absent because this module never writes a Threads post.
 */

const THREADS_AUTHORIZE_URL = 'https://threads.com/oauth/authorize';
const THREADS_TOKEN_URL = 'https://graph.threads.net/oauth/access_token';
const THREADS_LONG_LIVED_URL = 'https://graph.threads.net/access_token';
const THREADS_REFRESH_URL = 'https://graph.threads.net/refresh_access_token';
const THREADS_GRAPH = 'https://graph.threads.net/v1.0';

interface ThreadsTokenResponse {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  user_id?: string | number;
  scope?: string;
  error?: { message?: string; type?: string; code?: number };
  error_description?: string;
}

@Injectable()
export class ThreadsAdapter implements SocialAdapter {
  readonly product: SocialProduct = 'threads';
  readonly displayName = 'Threads';

  private readonly appId: string;
  private readonly appSecret: string;
  private readonly redirect: string;
  private readonly scopes: string[];
  private readonly logger = new Logger(ThreadsAdapter.name);

  constructor(config: ConfigService) {
    this.appId = nonEmpty(config.get<string>('THREADS_APP_ID'));
    this.appSecret = nonEmpty(config.get<string>('THREADS_APP_SECRET'));
    this.redirect =
      nonEmpty(config.get<string>('THREADS_REDIRECT_URI')) ||
      fallbackRedirect(config.get<string>('APP_BASE_URL'), '/auth/threads/callback');
    this.scopes = parseScopes(config.get<string>('THREADS_SCOPES'), SOCIAL_SCOPES.threads);
    if (!this.appId || !this.appSecret) {
      this.logger.warn(
        `Threads OAuth is incomplete — THREADS_APP_ID is ${this.appId ? 'set' : 'MISSING'}, ` +
          `THREADS_APP_SECRET is ${this.appSecret ? 'set' : 'MISSING'}. ` +
          `Register exactly "${this.redirect}" as the redirect URI.`,
      );
    }
  }

  get configured(): boolean {
    return Boolean(this.appId && this.appSecret && this.redirect);
  }

  get redirectUri(): string {
    return this.redirect;
  }

  requestedScopes(): string[] {
    return [...this.scopes];
  }

  buildAuthorizeUrl(state: string, _options?: AuthorizeOptions): string {
    this.assertConfigured();
    const url = new URL(THREADS_AUTHORIZE_URL);
    url.searchParams.set('client_id', this.appId);
    url.searchParams.set('redirect_uri', this.redirect);
    url.searchParams.set('scope', this.scopes.join(','));
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('state', state);
    return url.toString();
  }

  async exchangeCode(code: string): Promise<SocialToken> {
    this.assertConfigured();
    const short = await socialPostForm<ThreadsTokenResponse>(THREADS_TOKEN_URL, {
      client_id: this.appId,
      client_secret: this.appSecret,
      grant_type: 'authorization_code',
      redirect_uri: this.redirect,
      code,
    });
    if (!short.access_token) {
      throw new IntegrationError('UPSTREAM_ERROR', 'Threads did not return an access token. Please try again.', 502);
    }

    // Short-lived tokens last one hour. Exchange immediately; a connection
    // that stored only the short token would be unusable by the next sync.
    const long = await socialGet<ThreadsTokenResponse>(THREADS_LONG_LIVED_URL, {
      grant_type: 'th_exchange_token',
      client_secret: this.appSecret,
      access_token: short.access_token,
    });
    if (!long.access_token) {
      throw new IntegrationError(
        'UPSTREAM_ERROR',
        'Threads did not return a long-lived access token. Please try again.',
        502,
      );
    }

    return {
      accessToken: long.access_token,
      expiresAt: secondsFromNow(long.expires_in),
      scopes: parseScopes(long.scope ?? short.scope, this.scopes),
      refreshToken: null,
    };
  }

  async refresh(bag: IntegrationCredentialBag): Promise<IntegrationCredentialBag> {
    if (!bag.accessToken) {
      throw new IntegrationError('NEEDS_REAUTH', 'Threads must be reconnected to keep syncing.', 409);
    }
    const body = await socialGet<ThreadsTokenResponse>(THREADS_REFRESH_URL, {
      grant_type: 'th_refresh_token',
      access_token: bag.accessToken,
    });
    if (!body.access_token) {
      throw new IntegrationError('NEEDS_REAUTH', 'Threads must be reconnected to keep syncing.', 409);
    }
    return {
      ...bag,
      accessToken: body.access_token,
      tokenExpiresAt: body.expires_in ? secondsFromNow(body.expires_in)!.toISOString() : '',
      tokenIssuedAt: new Date().toISOString(),
      ...(body.scope ? { scopes: parseScopes(body.scope, bag.scopes?.split(',')).join(',') } : {}),
    };
  }

  async discoverAccounts(accessToken: string): Promise<DiscoveredAccount[]> {
    const profile = await readThreadsProfile(accessToken);
    if (!profile.id) {
      throw new IntegrationError('NO_ACCOUNTS', 'Threads did not return a profile for this login.', 422);
    }
    const username = profile.username?.trim() ?? '';
    const name = profile.name?.trim() ?? '';
    return [
      {
        providerAccountId: String(profile.id),
        displayName: name || (username ? `@${username}` : 'Threads profile'),
        kind: 'THREADS_ACCOUNT',
        username: username || null,
        profileUrl: username ? `https://www.threads.net/@${encodeURIComponent(username)}` : null,
        tasks: [],
        linkedInstagram: null,
        accountType: 'Threads profile',
        accessToken,
        expiresAt: null,
      },
    ];
  }

  private assertConfigured(): void {
    if (this.configured) return;
    throw new IntegrationError(
      'NOT_CONFIGURED',
      'Threads login is not configured on this server: THREADS_APP_ID / THREADS_APP_SECRET are missing in backend/.env.',
      503,
    );
  }
}

export interface ThreadsProfile {
  id?: string;
  username?: string;
  name?: string;
  threads_profile_picture_url?: string;
  threads_biography?: string;
}

export interface ThreadsMedia {
  id: string;
  media_type?: string;
  media_url?: string;
  permalink?: string;
  text?: string;
  timestamp?: string;
  shortcode?: string;
}

const MEDIA_FIELDS = 'id,media_type,media_url,permalink,text,timestamp,shortcode';

export async function readThreadsProfile(token: string): Promise<ThreadsProfile> {
  return socialGet<ThreadsProfile>(
    `${THREADS_GRAPH}/me`,
    { fields: 'id,username,name,threads_profile_picture_url,threads_biography' },
    { authorization: `Bearer ${token}` },
  );
}

/**
 * `GET /v1.0/{user-id}/threads` with the range as Unix seconds. At most
 * `maxPages` pages are read so one sync cannot burn the whole rate limit.
 */
export async function fetchThreadsMedia(
  token: string,
  userId: string,
  since: Date,
  until: Date,
  maxPages = 2,
): Promise<ThreadsMedia[]> {
  const items: ThreadsMedia[] = [];
  let after: string | undefined;
  for (let page = 0; page < maxPages; page += 1) {
    const body = await socialGet<{ data?: ThreadsMedia[]; paging?: { cursors?: { after?: string }; next?: string } }>(
      `${THREADS_GRAPH}/${encodeURIComponent(userId)}/threads`,
      {
        fields: MEDIA_FIELDS,
        limit: 100,
        since: Math.floor(since.getTime() / 1000),
        until: Math.floor(until.getTime() / 1000),
        after,
      },
      { authorization: `Bearer ${token}` },
    );
    for (const item of body.data ?? []) {
      if (item?.id) items.push(item);
    }
    const next = body.paging?.cursors?.after;
    if (!next || !body.paging?.next) break;
    after = next;
  }
  return items;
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
