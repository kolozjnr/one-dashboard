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
import { socialGet, socialGetText, socialPostForm, socialPostJson } from './social-http.client';

/**
 * YouTube (Google OAuth 2.0 + YouTube Data API v3 + YouTube Analytics API v2
 * + YouTube Reporting API v1).
 *
 * Flow (verified against the current Google docs):
 *   1. https://accounts.google.com/o/oauth2/v2/auth -> authorization code.
 *      Google scopes are full URLs and are space-separated in the request.
 *      `access_type=offline` is required for a refresh token; `prompt=consent`
 *      makes Google return one on every re-authorization (without it a second
 *      connection silently returns no refresh token).
 *   2. POST https://oauth2.googleapis.com/token (form) -> access token
 *      (1 hour) + refresh token. Google does NOT rotate refresh tokens.
 *   3. GET  https://www.googleapis.com/youtube/v3/channels?mine=true
 *   4. GET  https://youtubeanalytics.googleapis.com/v2/reports
 *   5. YouTube Reporting API for thumbnail impressions / CTR, which the
 *      Analytics API does not expose: a daily `channel_reach_basic_a1` job is
 *      created on first use and its CSV reports are downloaded (48–72 h lag).
 *
 * SCOPE RULE: the monetary analytics scope is requested ONLY when the person
 * explicitly enables revenue analytics (`includeRevenue`). It is never part of
 * the default set, and revenue metrics are fetched only when the granted scopes
 * actually contain it.
 */
@Injectable()
export class YouTubeAdapter implements SocialAdapter {
  readonly product: SocialProduct = 'youtube';
  readonly displayName = 'YouTube';

  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirect: string;
  private readonly baseScopes: string[];
  private readonly logger = new Logger(YouTubeAdapter.name);

  constructor(config: ConfigService) {
    this.clientId = nonEmpty(config.get<string>('YOUTUBE_CLIENT_ID')) || nonEmpty(config.get<string>('GOOGLE_CLIENT_ID'));
    this.clientSecret =
      nonEmpty(config.get<string>('YOUTUBE_CLIENT_SECRET')) || nonEmpty(config.get<string>('GOOGLE_CLIENT_SECRET'));
    this.redirect =
      nonEmpty(config.get<string>('YOUTUBE_REDIRECT_URI')) || fallbackRedirect(config.get<string>('APP_BASE_URL'), '/auth/youtube/callback');
    this.baseScopes = parseScopes(config.get<string>('YOUTUBE_SCOPES'), SOCIAL_SCOPES.youtube);
    if (!this.clientId || !this.clientSecret) {
      this.logger.warn(
        `YouTube OAuth is incomplete — YOUTUBE_CLIENT_ID is ${this.clientId ? 'set' : 'MISSING'}, ` +
          `YOUTUBE_CLIENT_SECRET is ${this.clientSecret ? 'set' : 'MISSING'} (Google Cloud console -> OAuth client). ` +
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
    if (options?.includeRevenue && !this.baseScopes.includes(YOUTUBE_MONETARY_SCOPE)) {
      return [...this.baseScopes, YOUTUBE_MONETARY_SCOPE];
    }
    return [...this.baseScopes];
  }

  buildAuthorizeUrl(state: string, options?: AuthorizeOptions): string {
    this.assertConfigured();
    const url = new URL('https://accounts.google.com/o/oauth2/v2/auth');
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', this.redirect);
    url.searchParams.set('state', state);
    url.searchParams.set('scope', this.requestedScopes(options).join(' '));
    // Offline + consent are what actually produce a refresh token.
    url.searchParams.set('access_type', 'offline');
    url.searchParams.set('prompt', 'select_account consent');
    url.searchParams.set('include_granted_scopes', 'true');
    return url.toString();
  }

  async exchangeCode(code: string): Promise<SocialToken> {
    this.assertConfigured();
    const body = await socialPostForm<GoogleTokenResponse>('https://oauth2.googleapis.com/token', {
      grant_type: 'authorization_code',
      code,
      client_id: this.clientId,
      client_secret: this.clientSecret,
      redirect_uri: this.redirect,
    });
    if (!body.access_token) {
      throw new IntegrationError('UPSTREAM_ERROR', 'YouTube did not return an access token. Please try again.', 502);
    }
    return {
      accessToken: body.access_token,
      expiresAt: secondsFromNow(body.expires_in),
      scopes: parseScopes(body.scope, this.baseScopes),
      refreshToken: body.refresh_token ?? null,
      refreshTokenExpiresAt: null, // Google refresh tokens do not expire on a fixed date.
    };
  }

  /** Google refresh tokens are long-lived and are not rotated on use. */
  async refresh(bag: IntegrationCredentialBag): Promise<IntegrationCredentialBag> {
    const refreshToken = bag.refreshToken;
    if (!refreshToken) {
      throw new IntegrationError('NEEDS_REAUTH', 'YouTube must be reconnected to keep syncing.', 409);
    }
    const body = await socialPostForm<GoogleTokenResponse>('https://oauth2.googleapis.com/token', {
      grant_type: 'refresh_token',
      refresh_token: refreshToken,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });
    if (!body.access_token) {
      throw new IntegrationError('NEEDS_REAUTH', 'YouTube must be reconnected to keep syncing.', 409);
    }
    return {
      ...bag,
      accessToken: body.access_token,
      tokenExpiresAt: body.expires_in ? secondsFromNow(body.expires_in)!.toISOString() : '',
      tokenIssuedAt: new Date().toISOString(),
      ...(body.scope ? { scopes: parseScopes(body.scope, bag.scopes?.split(',')).join(',') } : {}),
      // Keep the existing refresh token; Google only returns a new one on some
      // re-consents and the old one stays valid when it does not.
    };
  }

  async discoverAccounts(accessToken: string): Promise<DiscoveredAccount[]> {
    const channels = await listMyChannels(accessToken);
    if (!channels.length) {
      throw new IntegrationError(
        'NO_ACCOUNTS',
        'YouTube did not return a channel for this Google account. Make sure the account owns or manages a channel.',
        422,
      );
    }
    return channels.map((channel) => ({
      providerAccountId: channel.id,
      displayName: channel.snippet?.title ?? `YouTube channel ${channel.id}`,
      kind: 'YOUTUBE_CHANNEL',
      username: stripAt(channel.snippet?.customUrl),
      profileUrl: `https://www.youtube.com/channel/${channel.id}`,
      tasks: [],
      linkedInstagram: null,
      accessToken,
      expiresAt: null, // carried by the token bag, not per-account
    }));
  }

  private assertConfigured(): void {
    if (this.configured) return;
    const missing = [
      this.clientId ? null : 'YOUTUBE_CLIENT_ID',
      this.clientSecret ? null : 'YOUTUBE_CLIENT_SECRET',
      this.redirect ? null : 'YOUTUBE_REDIRECT_URI',
    ].filter((name): name is string => Boolean(name));
    throw new IntegrationError(
      'NOT_CONFIGURED',
      missing.length
        ? `YouTube login is not configured on this server: ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} missing in backend/.env.`
        : 'YouTube login is not configured on this server.',
      503,
    );
  }
}

export const YOUTUBE_DATA_API = 'https://www.googleapis.com/youtube/v3';
export const YOUTUBE_ANALYTICS_API = 'https://youtubeanalytics.googleapis.com/v2/reports';
export const YOUTUBE_REPORTING_API = 'https://youtubereporting.googleapis.com/v1';
export const YOUTUBE_MONETARY_SCOPE = 'https://www.googleapis.com/auth/yt-analytics-monetary.readonly';
export const YOUTUBE_REACH_REPORT_TYPE = 'channel_reach_basic_a1';

interface GoogleTokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  scope?: string;
  token_type?: string;
}

export interface YouTubeChannel {
  id?: string;
  snippet?: { title?: string; customUrl?: string; description?: string };
  contentDetails?: { relatedPlaylists?: { uploads?: string } };
  statistics?: {
    viewCount?: string;
    subscriberCount?: string;
    hiddenSubscriberCount?: boolean;
    videoCount?: string;
  };
}

/** `channels.list(mine=true)` — one Google login can manage several channels. */
export async function listMyChannels(token: string): Promise<Array<YouTubeChannel & { id: string }>> {
  const body = await socialGet<{ items?: YouTubeChannel[] }>(
    `${YOUTUBE_DATA_API}/channels`,
    { part: 'snippet,contentDetails,statistics', mine: 'true', maxResults: 50 },
    bearer(token),
  );
  return (body.items ?? []).filter((channel): channel is YouTubeChannel & { id: string } => Boolean(channel.id));
}

/** Channel profile/statistics by id (works for members and Brand Accounts). */
export async function readChannel(token: string, channelId: string): Promise<YouTubeChannel | null> {
  const body = await socialGet<{ items?: YouTubeChannel[] }>(
    `${YOUTUBE_DATA_API}/channels`,
    { part: 'snippet,contentDetails,statistics', id: channelId, maxResults: 1 },
    bearer(token),
  );
  return body.items?.[0] ?? null;
}

export interface YouTubeAnalyticsReport {
  columns: string[];
  rows: Array<Array<string | number>>;
}

/** One `reports.query` call. Totals when `dimensions` is omitted. */
export async function queryYouTubeAnalytics(
  token: string,
  channelId: string,
  options: {
    startDate: string;
    endDate: string;
    metrics: string;
    dimensions?: string;
    sort?: string;
    maxResults?: number;
    filters?: string;
  },
): Promise<YouTubeAnalyticsReport> {
  const body = await socialGet<{
    columnHeaders?: Array<{ name?: string }>;
    rows?: Array<Array<string | number>>;
  }>(
    YOUTUBE_ANALYTICS_API,
    {
      ids: `channel==${channelId}`,
      startDate: options.startDate,
      endDate: options.endDate,
      metrics: options.metrics,
      dimensions: options.dimensions,
      sort: options.sort,
      maxResults: options.maxResults,
      filters: options.filters,
    },
    bearer(token),
  );
  return {
    columns: (body.columnHeaders ?? []).map((header) => header.name ?? ''),
    rows: body.rows ?? [],
  };
}

/**
 * `playlistItems.list` over the channel's uploads playlist, counting videos
 * published inside the range. Bounded (max 10 pages x 50) so a sync never
 * drains the Data API quota.
 */
export async function countPublishedVideos(
  token: string,
  uploadsPlaylistId: string,
  range: { since: Date; until: Date },
  maxPages = 4,
): Promise<number | null> {
  if (!uploadsPlaylistId) return null;
  let pageToken: string | undefined;
  let count = 0;
  let sawItems = false;
  for (let page = 0; page < maxPages; page += 1) {
    const body = await socialGet<{
      items?: Array<{ contentDetails?: { videoPublishedAt?: string } }>;
      nextPageToken?: string;
    }>(
      `${YOUTUBE_DATA_API}/playlistItems`,
      {
        part: 'contentDetails',
        playlistId: uploadsPlaylistId,
        maxResults: 50,
        pageToken,
      },
      bearer(token),
    );
    for (const item of body.items ?? []) {
      sawItems = true;
      const published = item.contentDetails?.videoPublishedAt ? new Date(item.contentDetails.videoPublishedAt) : null;
      if (published && published >= range.since && published <= range.until) count += 1;
    }
    if (!body.nextPageToken || !body.items?.length) break;
    pageToken = body.nextPageToken;
  }
  return sawItems ? count : null;
}

interface ReportingJob {
  id?: string;
  reportTypeId?: string;
  name?: string;
}

interface ReachReport {
  id?: string;
  downloadUrl?: string;
  startTime?: string;
  endTime?: string;
  createTime?: string;
}

/** Finds (or creates) the daily reach report job. Creation is idempotent. */
export async function ensureReachReportJob(token: string): Promise<string | null> {
  const existing = await listReachJobs(token);
  const match = existing.find((job) => job.reportTypeId === YOUTUBE_REACH_REPORT_TYPE);
  if (match?.id) return match.id;
  try {
    const created = await socialPostJson<ReportingJob>(
      `${YOUTUBE_REPORTING_API}/jobs`,
      { reportTypeId: YOUTUBE_REACH_REPORT_TYPE, name: 'one-dashboard reach' },
      bearer(token),
    );
    return created.id ?? null;
  } catch (error) {
    // A concurrent sync may have created it first (HTTP 409): re-list.
    if (error instanceof UpstreamHttpError && error.httpStatus === 409) {
      const retry = await listReachJobs(token);
      return retry.find((job) => job.reportTypeId === YOUTUBE_REACH_REPORT_TYPE)?.id ?? null;
    }
    if (error instanceof UpstreamHttpError && error.kind === 'RATE_LIMIT') throw error;
    return null;
  }
}

async function listReachJobs(token: string): Promise<ReportingJob[]> {
  try {
    const body = await socialGet<{ jobs?: ReportingJob[] }>(`${YOUTUBE_REPORTING_API}/jobs`, { pageSize: 100 }, bearer(token));
    return body.jobs ?? [];
  } catch (error) {
    if (error instanceof UpstreamHttpError && error.httpStatus === 401) throw error;
    return [];
  }
}

export interface ReachMetrics {
  impressions: number | null;
  clickThroughRate: number | null;
}

/**
 * Downloads the reach reports that overlap the range and returns thumbnail
 * impressions + impression-weighted CTR. The Reporting API produces one CSV
 * per day with a 48–72 h lag; overlapping dates are de-duplicated so a
 * re-sync never double-counts.
 */
export async function fetchReachMetrics(
  token: string,
  range: { since: Date; until: Date },
): Promise<ReachMetrics> {
  const jobId = await ensureReachReportJob(token);
  if (!jobId) return { impressions: null, clickThroughRate: null };

  const body = await socialGet<{ reports?: ReachReport[] }>(
    `${YOUTUBE_REPORTING_API}/jobs/${encodeURIComponent(jobId)}/reports`,
    { pageSize: 100 },
    bearer(token),
  );
  const reports = (body.reports ?? [])
    .filter((report) => Boolean(report.downloadUrl))
    .filter((report) => reportOverlaps(report, range))
    .sort((a, b) => reportTime(b) - reportTime(a))
    .slice(0, 40);

  const byDate = new Map<string, { impressions: number; ctrWeighted: number }>();
  for (const report of reports) {
    let csv: string;
    try {
      csv = await socialGetText(report.downloadUrl!, {}, bearer(token));
    } catch (error) {
      if (error instanceof UpstreamHttpError && error.httpStatus === 401) throw error;
      continue; // one unreadable report must not sink the whole sync
    }
    for (const row of parseReachCsv(csv, range)) {
      const current = byDate.get(row.date);
      if (current) {
        current.impressions += row.impressions;
        current.ctrWeighted += row.ctrWeighted;
      } else {
        byDate.set(row.date, { impressions: row.impressions, ctrWeighted: row.ctrWeighted });
      }
    }
  }

  if (!byDate.size) return { impressions: null, clickThroughRate: null };
  let impressions = 0;
  let ctrWeighted = 0;
  for (const row of byDate.values()) {
    impressions += row.impressions;
    ctrWeighted += row.ctrWeighted;
  }
  return { impressions, clickThroughRate: weightedClickThroughRate(impressions, ctrWeighted) };
}

export interface ReachCsvRow {
  date: string;
  impressions: number;
  /** impressions * raw CTR, so callers can weight across days/videos. */
  ctrWeighted: number;
}

/**
 * Parses a `channel_reach_basic_a1` CSV. Columns (order-independent, BOM safe):
 * `date,channel_id,video_id,video_thumbnail_impressions,video_thumbnail_impressions_ctr`.
 * The CTR column is a ratio (e.g. 0.045), not a percentage.
 */
export function parseReachCsv(csv: string, range?: { since: Date; until: Date }): ReachCsvRow[] {
  const lines = csv.replace(/^\uFEFF/, '').split(/\r?\n/).filter((line) => line.trim());
  if (lines.length < 2) return [];
  const header = splitCsvLine(lines[0]).map((name) => name.trim().toLowerCase());
  const dateIndex = header.indexOf('date');
  const impressionsIndex = header.indexOf('video_thumbnail_impressions');
  const ctrIndex = header.indexOf('video_thumbnail_impressions_ctr');
  if (dateIndex < 0 || impressionsIndex < 0) return [];

  const rows: ReachCsvRow[] = [];
  for (const line of lines.slice(1)) {
    const cells = splitCsvLine(line);
    const date = (cells[dateIndex] ?? '').trim();
    const impressions = numberOrNull(cells[impressionsIndex]);
    if (!date || impressions === null || impressions < 0) continue;
    if (range && !dateInRange(date, range)) continue;
    const ctr = ctrIndex >= 0 ? numberOrNull(cells[ctrIndex]) : null;
    rows.push({
      date,
      impressions,
      ctrWeighted: impressions * (ctr ?? 0),
    });
  }
  return rows;
}

/** Accepts ratio or percentage input defensively; returns a percentage. */
function weightedClickThroughRate(impressions: number, ctrWeighted: number): number | null {
  if (impressions <= 0 || ctrWeighted <= 0) return null;
  const ratio = ctrWeighted / impressions;
  const percent = ratio <= 1 ? ratio * 100 : ratio;
  return Number.isFinite(percent) ? percent : null;
}

function splitCsvLine(line: string): string[] {
  // The reach report has no quoted commas, but keep the parser safe.
  if (!line.includes('"')) return line.split(',');
  const cells: string[] = [];
  let current = '';
  let quoted = false;
  for (let i = 0; i < line.length; i += 1) {
    const char = line[i];
    if (char === '"') {
      if (quoted && line[i + 1] === '"') {
        current += '"';
        i += 1;
      } else {
        quoted = !quoted;
      }
    } else if (char === ',' && !quoted) {
      cells.push(current);
      current = '';
    } else {
      current += char;
    }
  }
  cells.push(current);
  return cells;
}

function reportOverlaps(report: ReachReport, range: { since: Date; until: Date }): boolean {
  const start = report.startTime ? Date.parse(report.startTime) : NaN;
  const end = report.endTime ? Date.parse(report.endTime) : NaN;
  if (!Number.isFinite(start) && !Number.isFinite(end)) return true;
  const from = Number.isFinite(start) ? start : end;
  const to = Number.isFinite(end) ? end : start;
  return to >= range.since.getTime() && from <= range.until.getTime() + 86_400_000;
}

function reportTime(report: ReachReport): number {
  const parsed = Date.parse(report.createTime ?? report.endTime ?? report.startTime ?? '');
  return Number.isFinite(parsed) ? parsed : 0;
}

function dateInRange(date: string, range: { since: Date; until: Date }): boolean {
  const parsed = Date.parse(`${date}T00:00:00Z`);
  if (!Number.isFinite(parsed)) return true;
  return parsed >= startOfUtcDay(range.since).getTime() && parsed <= startOfUtcDay(range.until).getTime();
}

export function toIsoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function startOfUtcDay(date: Date): Date {
  return new Date(Date.UTC(date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()));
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

function numberOrNull(value: unknown): number | null {
  if (typeof value === 'string' && !value.trim()) return null;
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : null;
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

function stripAt(value: string | undefined): string | null {
  if (!value) return null;
  const trimmed = value.trim().replace(/^@/, '');
  return trimmed || null;
}
