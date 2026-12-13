import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  IntegrationError,
  SOCIAL_SCOPES,
  type DiscoveredAccount,
  type IntegrationCredentialBag,
  type SocialAdapter,
  type SocialProduct,
  type SocialToken,
} from './integrations.types';
import { socialGet, socialPostForm } from './social-http.client';

/**
 * Spotify Web API (Authorization Code flow).
 *
 * Verified against the Spotify Web API docs:
 *   1. https://accounts.spotify.com/authorize?response_type=code&client_id=…
 *      &scope=<space-separated>&redirect_uri=…&state=…
 *   2. POST https://accounts.spotify.com/api/token with HTTP Basic
 *      (client_id:client_secret) and form fields
 *      `grant_type=authorization_code`, `code`, `redirect_uri`.
 *      Access tokens last 1 hour; refresh tokens are long-lived and are NOT
 *      rotated by Spotify.
 *   3. GET https://api.spotify.com/v1/me -> profile.
 *
 * IMPORTANT: the general Web API is a listener/library API. It does NOT expose
 * artist analytics (streams, monthly listeners, listener demographics,
 * geography or revenue). Those numbers live in Spotify for Artists, which has
 * no public API. This adapter therefore never advertises them; the insights
 * service reports them as unsupported with an explicit reason.
 */

const SPOTIFY_AUTHORIZE_URL = 'https://accounts.spotify.com/authorize';
const SPOTIFY_TOKEN_URL = 'https://accounts.spotify.com/api/token';
export const SPOTIFY_API = 'https://api.spotify.com/v1';

interface SpotifyTokenResponse {
  access_token?: string;
  token_type?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  error?: string;
  error_description?: string;
}

export interface SpotifyProfile {
  id?: string;
  display_name?: string;
  email?: string;
  country?: string;
  product?: string;
  type?: string;
  uri?: string;
  followers?: { total?: number };
  external_urls?: { spotify?: string };
  images?: Array<{ url?: string }>;
}

export interface SpotifyPage<T> {
  items?: T[];
  total?: number;
  next?: string | null;
}

export interface SpotifyPlaylist {
  id?: string;
  name?: string;
  tracks?: { total?: number };
  owner?: { display_name?: string };
}

export interface SpotifyTrack {
  id?: string;
  name?: string;
  artists?: Array<{ name?: string }>;
}

export interface SpotifyArtist {
  id?: string;
  name?: string;
  genres?: string[];
  popularity?: number;
  followers?: { total?: number };
}

@Injectable()
export class SpotifyAdapter implements SocialAdapter {
  readonly product: SocialProduct = 'spotify';
  readonly displayName = 'Spotify';

  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirect: string;
  private readonly scopes: string[];
  private readonly logger = new Logger(SpotifyAdapter.name);

  constructor(config: ConfigService) {
    this.clientId = nonEmpty(config.get<string>('SPOTIFY_CLIENT_ID'));
    this.clientSecret = nonEmpty(config.get<string>('SPOTIFY_CLIENT_SECRET'));
    this.redirect =
      nonEmpty(config.get<string>('SPOTIFY_REDIRECT_URI')) ||
      fallbackRedirect(config.get<string>('APP_BASE_URL'), '/auth/spotify/callback');
    this.scopes = parseScopes(config.get<string>('SPOTIFY_SCOPES'), SOCIAL_SCOPES.spotify);
    if (!this.clientId || !this.clientSecret) {
      this.logger.warn(
        `Spotify OAuth is incomplete — SPOTIFY_CLIENT_ID is ${this.clientId ? 'set' : 'MISSING'}, ` +
          `SPOTIFY_CLIENT_SECRET is ${this.clientSecret ? 'set' : 'MISSING'}. ` +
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

  buildAuthorizeUrl(state: string): string {
    this.assertConfigured();
    const url = new URL(SPOTIFY_AUTHORIZE_URL);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', this.redirect);
    url.searchParams.set('scope', this.scopes.join(' '));
    url.searchParams.set('state', state);
    return url.toString();
  }

  async exchangeCode(code: string): Promise<SocialToken> {
    this.assertConfigured();
    const body = await socialPostForm<SpotifyTokenResponse>(
      SPOTIFY_TOKEN_URL,
      { grant_type: 'authorization_code', code, redirect_uri: this.redirect },
      { authorization: basicAuth(this.clientId, this.clientSecret) },
    );
    if (!body.access_token) {
      throw new IntegrationError('UPSTREAM_ERROR', 'Spotify did not return an access token. Please try again.', 502);
    }
    return {
      accessToken: body.access_token,
      expiresAt: secondsFromNow(body.expires_in),
      scopes: parseScopes(body.scope, this.scopes),
      refreshToken: body.refresh_token ?? null,
      refreshTokenExpiresAt: null, // Spotify refresh tokens do not expire on a fixed date.
    };
  }

  /** Spotify refresh tokens are long-lived and are not rotated on use. */
  async refresh(bag: IntegrationCredentialBag): Promise<IntegrationCredentialBag> {
    if (!bag.refreshToken) {
      throw new IntegrationError('NEEDS_REAUTH', 'Spotify must be reconnected to keep syncing.', 409);
    }
    const body = await socialPostForm<SpotifyTokenResponse>(
      SPOTIFY_TOKEN_URL,
      { grant_type: 'refresh_token', refresh_token: bag.refreshToken },
      { authorization: basicAuth(this.clientId, this.clientSecret) },
    );
    if (!body.access_token) {
      throw new IntegrationError('NEEDS_REAUTH', 'Spotify must be reconnected to keep syncing.', 409);
    }
    return {
      ...bag,
      accessToken: body.access_token,
      tokenExpiresAt: body.expires_in ? secondsFromNow(body.expires_in)!.toISOString() : '',
      tokenIssuedAt: new Date().toISOString(),
      ...(body.scope ? { scopes: parseScopes(body.scope, bag.scopes?.split(/[\s,]+/) ?? []).join(',') } : {}),
      // Keep the existing refresh token: Spotify does not rotate it.
    };
  }

  async discoverAccounts(accessToken: string): Promise<DiscoveredAccount[]> {
    const profile = await readSpotifyProfile(accessToken);
    if (!profile.id) {
      throw new IntegrationError('NO_ACCOUNTS', 'Spotify did not return a profile for this login.', 422);
    }
    const name = profile.display_name?.trim() || profile.id;
    return [
      {
        providerAccountId: profile.id,
        displayName: name,
        kind: 'SPOTIFY_ACCOUNT',
        username: profile.id,
        profileUrl: profile.external_urls?.spotify ?? `https://open.spotify.com/user/${encodeURIComponent(profile.id)}`,
        tasks: [],
        linkedInstagram: null,
        accountType: profile.product ? `Spotify ${profile.product}` : 'Spotify account',
        accessToken,
        expiresAt: null,
      },
    ];
  }

  private assertConfigured(): void {
    if (this.configured) return;
    const missing = [
      this.clientId ? null : 'SPOTIFY_CLIENT_ID',
      this.clientSecret ? null : 'SPOTIFY_CLIENT_SECRET',
      this.redirect ? null : 'SPOTIFY_REDIRECT_URI',
    ].filter((name): name is string => Boolean(name));
    throw new IntegrationError(
      'NOT_CONFIGURED',
      missing.length
        ? `Spotify login is not configured on this server: ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} missing in backend/.env.`
        : 'Spotify login is not configured on this server.',
      503,
    );
  }
}

/** `GET /v1/me` — the token owner's profile. */
export async function readSpotifyProfile(token: string): Promise<SpotifyProfile> {
  return socialGet<SpotifyProfile>(`${SPOTIFY_API}/me`, {}, bearer(token));
}

/** `GET /v1/me/playlists` — first page (bounded read, never unbounded paging). */
export async function listSpotifyPlaylists(token: string, limit = 50): Promise<SpotifyPage<SpotifyPlaylist>> {
  return socialGet<SpotifyPage<SpotifyPlaylist>>(`${SPOTIFY_API}/me/playlists`, { limit }, bearer(token));
}

/** `GET /v1/me/tracks` — the saved-tracks library. */
export async function readSpotifySavedTracks(token: string): Promise<SpotifyPage<SpotifyTrack>> {
  return socialGet<SpotifyPage<SpotifyTrack>>(`${SPOTIFY_API}/me/tracks`, { limit: 1 }, bearer(token));
}

/** `GET /v1/me/albums` — the saved-albums library. */
export async function readSpotifySavedAlbums(token: string): Promise<SpotifyPage<unknown>> {
  return socialGet<SpotifyPage<unknown>>(`${SPOTIFY_API}/me/albums`, { limit: 1 }, bearer(token));
}

/** `GET /v1/me/top/{type}` — the user's own top items for a time range. */
export async function readSpotifyTop<T>(
  token: string,
  type: 'artists' | 'tracks',
  timeRange: 'short_term' | 'medium_term' | 'long_term' = 'medium_term',
  limit = 10,
): Promise<SpotifyPage<T>> {
  return socialGet<SpotifyPage<T>>(
    `${SPOTIFY_API}/me/top/${type}`,
    { time_range: timeRange, limit },
    bearer(token),
  );
}

/** `GET /v1/me/player/recently-played` — the last N plays, newest first. */
export async function readSpotifyRecentlyPlayed(
  token: string,
  limit = 50,
): Promise<{ items?: Array<{ track?: SpotifyTrack; played_at?: string }> }> {
  return socialGet<{ items?: Array<{ track?: SpotifyTrack; played_at?: string }> }>(
    `${SPOTIFY_API}/me/player/recently-played`,
    { limit },
    bearer(token),
  );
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
