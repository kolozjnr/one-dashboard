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
 * Slack (OAuth 2.0 v2, user scopes).
 *
 * Verified against the Slack OAuth v2 docs:
 *   1. https://slack.com/oauth/v2/authorize
 *        ?client_id=…&user_scope=team:read,channels:read&redirect_uri=…&state=…
 *      We use `user_scope`, not `scope`: the grant must reflect the person who
 *      connected, because channel visibility depends on that person's
 *      membership. Requesting bot scopes would only see channels the app was
 *      explicitly invited to.
 *   2. POST https://slack.com/api/oauth.v2.access (form)
 *        client_id, client_secret, code, redirect_uri
 *      The user token is `authed_user.access_token`; the top-level
 *      `access_token` is a bot token and is intentionally ignored. Slack user
 *      tokens are long-lived, so no refresh token is stored for them.
 *   3. GET https://slack.com/api/auth.test (Bearer user token) -> team/url.
 *
 * Minimum scopes: `team:read` (workspace name/domain) and `channels:read`
 * (public channel metadata the person can already see). Message history is
 * opt-in (`channels:history`, public channels only) because it is the only
 * scope that can read message content. Private channels (`groups:read`) and
 * DMs (`im:read` / `mpim:read`) are never requested, and no message body is
 * ever stored or returned — activity is reduced to counts.
 */

const SLACK_AUTHORIZE_URL = 'https://slack.com/oauth/v2/authorize';
const SLACK_TOKEN_URL = 'https://slack.com/api/oauth.v2.access';
export const SLACK_API = 'https://slack.com/api';

interface SlackTokenResponse {
  ok?: boolean;
  error?: string;
  access_token?: string;
  token_type?: string;
  scope?: string;
  expires_in?: number;
  refresh_token?: string;
  authed_user?: {
    id?: string;
    scope?: string;
    access_token?: string;
    token_type?: string;
    refresh_token?: string;
  };
  team?: { id?: string; name?: string };
}

export interface SlackAuthTest {
  ok?: boolean;
  url?: string;
  team?: string;
  user?: string;
  team_id?: string;
  user_id?: string;
  enterprise_id?: string | null;
}

export interface SlackChannel {
  id?: string;
  name?: string;
  is_channel?: boolean;
  is_private?: boolean;
  is_archived?: boolean;
  is_member?: boolean;
  num_members?: number;
}

export interface SlackChannelPage {
  ok?: boolean;
  channels?: SlackChannel[];
  response_metadata?: { next_cursor?: string };
}

export interface SlackHistoryPage {
  ok?: boolean;
  messages?: Array<{ ts?: string; type?: string; subtype?: string }>;
  has_more?: boolean;
  response_metadata?: { next_cursor?: string };
}

@Injectable()
export class SlackAdapter implements SocialAdapter {
  readonly product: SocialProduct = 'slack';
  readonly displayName = 'Slack';

  private readonly clientId: string;
  private readonly clientSecret: string;
  private readonly redirect: string;
  private readonly scopes: string[];
  private readonly logger = new Logger(SlackAdapter.name);

  constructor(config: ConfigService) {
    this.clientId = nonEmpty(config.get<string>('SLACK_CLIENT_ID'));
    this.clientSecret = nonEmpty(config.get<string>('SLACK_CLIENT_SECRET'));
    this.redirect =
      nonEmpty(config.get<string>('SLACK_REDIRECT_URI')) ||
      fallbackRedirect(config.get<string>('APP_BASE_URL'), '/auth/slack/callback');
    this.scopes = parseScopes(config.get<string>('SLACK_SCOPES'), SOCIAL_SCOPES.slack);
    if (!this.clientId || !this.clientSecret) {
      this.logger.warn(
        `Slack OAuth is incomplete — SLACK_CLIENT_ID is ${this.clientId ? 'set' : 'MISSING'}, ` +
          `SLACK_CLIENT_SECRET is ${this.clientSecret ? 'set' : 'MISSING'}. ` +
          `Register exactly "${this.redirect}" as the redirect URL.`,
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
    // `channels:history` is deliberately opt-in: it is the only scope that
    // exposes message content. Without it the integration still reports
    // workspace and channel metadata.
    if (!options?.includeActivity || this.scopes.includes('channels:history')) return [...this.scopes];
    return [...this.scopes, 'channels:history'];
  }

  buildAuthorizeUrl(state: string, options?: AuthorizeOptions): string {
    this.assertConfigured();
    const url = new URL(SLACK_AUTHORIZE_URL);
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('user_scope', this.requestedScopes(options).join(','));
    url.searchParams.set('redirect_uri', this.redirect);
    url.searchParams.set('state', state);
    return url.toString();
  }

  async exchangeCode(code: string): Promise<SocialToken> {
    this.assertConfigured();
    const body = await socialPostForm<SlackTokenResponse>(SLACK_TOKEN_URL, {
      client_id: this.clientId,
      client_secret: this.clientSecret,
      code,
      redirect_uri: this.redirect,
    });
    // `socialPostForm` already turns `ok:false` + `error` into UpstreamHttpError.
    const userToken = body.authed_user?.access_token;
    const accessToken = userToken ?? body.access_token;
    if (!accessToken) {
      throw new IntegrationError('UPSTREAM_ERROR', 'Slack did not return a user token. Please try again.', 502);
    }
    const scopes = parseScopes(body.authed_user?.scope ?? body.scope, this.scopes);
    return {
      accessToken,
      // User tokens are long-lived; only a bot token rotates, and we do not
      // store one. Never tie the user grant to the bot token's expires_in.
      expiresAt: userToken ? null : secondsFromNow(body.expires_in),
      scopes,
      refreshToken: userToken ? (body.authed_user?.refresh_token ?? null) : (body.refresh_token ?? null),
      refreshTokenExpiresAt: null,
    };
  }

  /** Only reached when a rotating (bot) token was stored. User grants skip this. */
  async refresh(bag: IntegrationCredentialBag): Promise<IntegrationCredentialBag> {
    if (!this.clientId || !this.clientSecret || !bag.refreshToken) {
      throw new IntegrationError('NEEDS_REAUTH', 'Slack must be reconnected to keep syncing.', 409);
    }
    const body = await socialPostForm<SlackTokenResponse>(SLACK_TOKEN_URL, {
      grant_type: 'refresh_token',
      client_id: this.clientId,
      client_secret: this.clientSecret,
      refresh_token: bag.refreshToken,
    });
    const accessToken = body.authed_user?.access_token ?? body.access_token;
    if (!accessToken) {
      throw new IntegrationError('NEEDS_REAUTH', 'Slack must be reconnected to keep syncing.', 409);
    }
    return {
      ...bag,
      accessToken,
      userToken: accessToken,
      tokenExpiresAt: body.expires_in ? secondsFromNow(body.expires_in)!.toISOString() : '',
      tokenIssuedAt: new Date().toISOString(),
      ...(body.refresh_token ? { refreshToken: body.refresh_token } : {}),
      ...(body.scope || body.authed_user?.scope
        ? { scopes: parseScopes(body.authed_user?.scope ?? body.scope, bag.scopes?.split(/[\s,]+/) ?? []).join(',') }
        : {}),
    };
  }

  async discoverAccounts(accessToken: string): Promise<DiscoveredAccount[]> {
    const auth = await readSlackAuthTest(accessToken);
    const teamId = auth.team_id;
    if (!teamId) {
      throw new IntegrationError('NO_ACCOUNTS', 'Slack did not return a workspace for this login.', 422);
    }
    // team.info needs `team:read`; it enriches the name/domain but is not
    // required to establish the connection. A missing scope must not turn a
    // valid workspace into a failed login.
    let name = auth.team?.trim() || teamId;
    let domain = '';
    try {
      const info = await slackApiGet<{ team?: { name?: string; domain?: string } }>('team.info', accessToken);
      if (info.team?.name?.trim()) name = info.team.name.trim();
      domain = info.team?.domain?.trim() ?? '';
    } catch (error) {
      if (error instanceof IntegrationError) throw error;
      // Ignore: auth.test already proved the workspace identity.
    }

    return [
      {
        providerAccountId: teamId,
        displayName: name,
        kind: 'SLACK_WORKSPACE',
        username: domain || null,
        profileUrl: auth.url ?? (domain ? `https://${domain}.slack.com/` : null),
        tasks: [],
        linkedInstagram: null,
        accountType: domain ? `Slack workspace · ${domain}` : 'Slack workspace',
        accessToken,
        expiresAt: null,
      },
    ];
  }

  private assertConfigured(): void {
    if (this.configured) return;
    const missing = [
      this.clientId ? null : 'SLACK_CLIENT_ID',
      this.clientSecret ? null : 'SLACK_CLIENT_SECRET',
      this.redirect ? null : 'SLACK_REDIRECT_URI',
    ].filter((name): name is string => Boolean(name));
    throw new IntegrationError(
      'NOT_CONFIGURED',
      missing.length
        ? `Slack login is not configured on this server: ${missing.join(', ')} ${missing.length > 1 ? 'are' : 'is'} missing in backend/.env.`
        : 'Slack login is not configured on this server.',
      503,
    );
  }
}

/** Any Slack Web API GET method (e.g. `auth.test`, `conversations.list`). */
export function slackApiGet<T>(
  method: string,
  token: string,
  params: Record<string, string | number | undefined | null> = {},
): Promise<T> {
  return socialGet<T>(`${SLACK_API}/${method}`, params, { authorization: `Bearer ${token}` });
}

export function readSlackAuthTest(token: string): Promise<SlackAuthTest> {
  return slackApiGet<SlackAuthTest>('auth.test', token);
}

/**
 * Public channel metadata only. Private channels are deliberately not listed:
 * they require `groups:read`, which this integration never requests.
 */
export function listSlackChannels(
  token: string,
  cursor?: string,
): Promise<SlackChannelPage> {
  return slackApiGet<SlackChannelPage>('conversations.list', token, {
    types: 'public_channel',
    exclude_archived: 'true',
    limit: 200,
    cursor,
  });
}

/**
 * One page of public-channel history, used only to COUNT messages. The
 * returned text is never read, logged or persisted by the caller.
 */
export function readSlackChannelHistory(
  token: string,
  channelId: string,
  range: { oldest: number; latest: number },
): Promise<SlackHistoryPage> {
  return slackApiGet<SlackHistoryPage>('conversations.history', token, {
    channel: channelId,
    oldest: range.oldest,
    latest: range.latest,
    inclusive: 'false',
    limit: 200,
  });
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
