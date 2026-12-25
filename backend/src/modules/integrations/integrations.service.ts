import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { randomUUID } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { EntitlementsService } from '../billing/entitlements.service';
import { TenantAccessService } from '../permissions/tenant-access.service';
import {
  SOCIAL_PROVIDER_KEYS,
  SOCIAL_PROVIDER_LABELS,
  SOCIAL_PROVIDER_KEY_LIST,
  SOCIAL_SCOPES,
  IntegrationError,
  UpstreamHttpError,
  indicatesRevocation,
  isSocialProduct,
  type DiscoveredAccount,
  type IntegrationCredentialBag,
  type SocialAdapter,
  type SocialProduct,
} from './integrations.types';
import { createOAuthState, verifyOAuthState, type OAuthStatePayload } from './oauth.state';
import { IntegrationsVaultService } from './integrations-vault.service';
import { IntegrationsRevocationService } from './integrations-revocation.service';
import { MetaFacebookAdapter } from './meta-facebook.adapter';
import { MetaInstagramAdapter } from './meta-instagram.adapter';
import { TikTokAdapter } from './tiktok.adapter';
import { TikTokBusinessAdapter } from './tiktok-business.adapter';
import { XAdapter } from './x.adapter';
import { YouTubeAdapter, YOUTUBE_MONETARY_SCOPE } from './youtube.adapter';
import { LinkedInMemberAdapter, LinkedInPageAdapter } from './linkedin.adapter';
import { PinterestAdapter } from './pinterest.adapter';
import { ThreadsAdapter } from './threads.adapter';
import { SnapchatAdsAdapter, SnapchatPublicProfileAdapter } from './snapchat.adapter';
import { SpotifyAdapter } from './spotify.adapter';
import { SlackAdapter } from './slack.adapter';
import { ProviderResponseService } from '../analytics/provider-response.service';
import { MetaInsightsService, type InsightsRange, type InsightsResult } from './meta-insights.service';
import { SocialInsightsService } from './social-insights.service';
import { YouTubeInsightsService } from './youtube-insights.service';
import { LinkedInInsightsService } from './linkedin-insights.service';
import { PinterestInsightsService } from './pinterest-insights.service';
import { ThreadsInsightsService } from './threads-insights.service';
import { SnapchatPublicProfileInsightsService } from './snapchat-public-profile-insights.service';
import { SnapchatAdsInsightsService } from './snapchat-ads-insights.service';
import { SpotifyInsightsService } from './spotify-insights.service';
import { SlackInsightsService } from './slack-insights.service';
import { NotificationsService } from '../notifications/notifications.service';

const REFRESH_HEAD_START_MS = 7 * 24 * 60 * 60 * 1000;
const DEFAULT_RANGE_DAYS = 30;
const MAX_RANGE_DAYS = 90;
/** How long a discovered-account selection stays open before its tokens are discarded. */
const SELECTION_TTL_MS = 15 * 60 * 1000;

/** Products whose metrics come from the Meta insights service. */
const META_PRODUCTS: readonly SocialProduct[] = ['instagram', 'facebook'];

export interface AuthorizeStart {
  url: string;
  product: SocialProduct;
  scopes: string[];
}

export interface AccountSyncState {
  enabled: boolean;
  /** Last known job status, or null when the account has never synced. */
  status: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  lastJobAt: string | null;
  pendingJobs: number;
}

export interface AccountSummary {
  id: string;
  product: SocialProduct;
  providerAccountId: string;
  displayName: string;
  /** The provider's own name; preserved so a custom label survives reconnects. */
  providerDisplayName: string | null;
  displayNameCustomized: boolean;
  username: string | null;
  status: string;
  /** Scopes the person granted — tracked and surfaced, never the token itself. */
  scopes: string[];
  grantedAt: string | null;
  tokenExpiresAt: string | null;
  lastSyncedAt: string | null;
  tasks: string[];
  accountType: string | null;
  profileUrl: string | null;
  linkedInstagram: { id: string; username: string } | null;
  sync: AccountSyncState;
  connectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface AccountMetric {
  key: string;
  name: string;
  unit: string | null;
  aggregation: string;
}

export interface AccountJobSummary {
  id: string;
  jobType: string;
  status: string;
  scheduledAt: string;
  startedAt: string | null;
  completedAt: string | null;
  errorCode: string | null;
  safeError: string | null;
}

export interface AccountDetail extends AccountSummary {
  metrics: AccountMetric[];
  recentJobs: AccountJobSummary[];
}

export interface SelectionAccountPreview {
  providerAccountId: string;
  displayName: string;
  username: string | null;
  accountType: string | null;
  profileUrl: string | null;
  tasks: string[];
  alreadyConnected: boolean;
}

export interface SelectionSummary {
  id: string;
  product: SocialProduct;
  provider: string;
  scopes: string[];
  expiresAt: string;
  accounts: SelectionAccountPreview[];
  usage: {
    used: number;
    limit: number;
    remaining: number | null;
    selectedNew: number;
    canConnect: boolean;
  };
}

export interface CallbackOutcome {
  status: 'connected' | 'select' | 'denied' | 'error';
  workspaceId?: string;
  redirectUrl: string;
  message?: string;
  code?: string;
  accounts?: AccountSummary[];
  selectionId?: string;
  discovered?: SelectionAccountPreview[];
}

/** Encrypted payload stored by a pending IntegrationSelection row. */
interface SelectionPayload {
  product: SocialProduct;
  token: {
    accessToken: string;
    refreshToken?: string | null;
    expiresAt: string | null;
    refreshTokenExpiresAt?: string | null;
    scopes: string[];
  };
  accounts: Array<{
    providerAccountId: string;
    displayName: string;
    kind: string;
    username: string | null;
    profileUrl: string | null;
    tasks: string[];
    linkedInstagram: { id: string; username: string } | null;
    accountType?: string;
    accessToken: string;
  }>;
}

@Injectable()
export class IntegrationsService {
  private readonly logger = new Logger(IntegrationsService.name);
  private readonly adapters: Record<SocialProduct, SocialAdapter>;
  private readonly jwtSecret: string;
  private readonly baseUrl: string;

  constructor(
    private readonly prisma: PrismaService,
    private readonly vault: IntegrationsVaultService,
    private readonly revocation: IntegrationsRevocationService,
    private readonly access: TenantAccessService,
    private readonly audit: AuditService,
    private readonly entitlements: EntitlementsService,
    private readonly insights: MetaInsightsService,
    private readonly socialInsights: SocialInsightsService,
    private readonly youtubeInsights: YouTubeInsightsService,
    private readonly linkedinInsights: LinkedInInsightsService,
    private readonly pinterestInsights: PinterestInsightsService,
    private readonly threadsInsights: ThreadsInsightsService,
    private readonly snapchatProfileInsights: SnapchatPublicProfileInsightsService,
    private readonly snapchatAdsInsights: SnapchatAdsInsightsService,
    private readonly spotifyInsights: SpotifyInsightsService,
    private readonly slackInsights: SlackInsightsService,
    private readonly providerResponses: ProviderResponseService,
    private readonly notifications: NotificationsService,
    instagram: MetaInstagramAdapter,
    facebook: MetaFacebookAdapter,
    tiktok: TikTokAdapter,
    tiktokBusiness: TikTokBusinessAdapter,
    x: XAdapter,
    youtube: YouTubeAdapter,
    linkedin: LinkedInMemberAdapter,
    linkedinPage: LinkedInPageAdapter,
    pinterest: PinterestAdapter,
    threads: ThreadsAdapter,
    snapchatProfile: SnapchatPublicProfileAdapter,
    snapchatAds: SnapchatAdsAdapter,
    spotify: SpotifyAdapter,
    slack: SlackAdapter,
    config: ConfigService,
  ) {
    this.adapters = {
      instagram,
      facebook,
      tiktok,
      tiktok_business: tiktokBusiness,
      x,
      youtube,
      linkedin,
      linkedin_page: linkedinPage,
      pinterest,
      threads,
      snapchat_public_profile: snapchatProfile,
      snapchat_ads: snapchatAds,
      spotify,
      slack,
    };
    this.jwtSecret = config.getOrThrow<string>('JWT_SECRET');
    this.baseUrl = config.getOrThrow<string>('APP_BASE_URL').replace(/\/+$/, '');
  }

  /** Which products this deployment can actually start a login for. */
  availableProducts(): Array<{
    product: SocialProduct;
    label: string;
    configured: boolean;
    scopes: string[];
    /** Must be registered verbatim with the provider — shown in the UI. */
    redirectUri: string;
  }> {
    return (Object.keys(this.adapters) as SocialProduct[]).map((product) => ({
      product,
      label: SOCIAL_PROVIDER_LABELS[product],
      configured: this.adapters[product].configured,
      scopes: this.scopesFor(product),
      redirectUri: this.adapters[product].redirectUri,
    }));
  }

  /** Adapter scopes may be env-overridden (LinkedIn) or option-dependent (YouTube revenue, Pinterest ads). */
  private scopesFor(
    product: SocialProduct,
    options?: { includeRevenue?: boolean; includeAds?: boolean; includeActivity?: boolean },
  ): string[] {
    const adapter = this.adapters[product];
    return adapter.requestedScopes?.(options) ?? [...SOCIAL_SCOPES[product]];
  }

  // --- authorization ---------------------------------------------------------

  /** Step 1: build the provider authorization URL with a signed `state`. */
  async authorize(
    actor: { userId: string },
    workspaceId: string,
    product: SocialProduct,
    options: {
      includeRevenue?: boolean;
      includeAds?: boolean;
      includeActivity?: boolean;
      selectAccounts?: boolean;
      reconnectAccountId?: string;
    } = {},
  ): Promise<AuthorizeStart> {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'integrations.connect');
    const adapter = this.adapters[product];

    // Reconnect binds the authorization to one existing row. The callback only
    // accepts the same provider account, so a different account chosen in the
    // provider dialog can never overwrite another connection.
    let reconnectAccountId: string | undefined;
    let effectiveOptions = { ...options };
    if (options.reconnectAccountId) {
      const existing = await this.findSocialAccount(workspaceId, options.reconnectAccountId);
      if (existing.provider.key !== SOCIAL_PROVIDER_KEYS[product]) {
        throw new IntegrationError('UPSTREAM_ERROR', 'This account belongs to a different provider.', 400);
      }
      reconnectAccountId = existing.id;
      const scopes = existing.scopes.length ? existing.scopes : this.vault.open(existing.credentialsCiphertext).scopes?.split(',') ?? [];
      effectiveOptions = {
        ...effectiveOptions,
        // Preserve the optional scopes the account already granted.
        ...(product === 'youtube' && scopes.includes(YOUTUBE_MONETARY_SCOPE) ? { includeRevenue: true } : {}),
        ...(product === 'pinterest' && scopes.includes('ads:read') ? { includeAds: true } : {}),
        ...(product === 'slack' && scopes.includes('channels:history') ? { includeActivity: true } : {}),
      };
    }

    if (!adapter.configured) {
      throw new IntegrationError('NOT_CONFIGURED', `${adapter.displayName} login is not configured on this server.`, 503);
    }
    // Flows that need extra material (X's PKCE verifier) bind it into the
    // signed state so the callback can prove it started this attempt. The
    // YouTube revenue flag only changes the requested scopes; Pinterest ads
    // and Slack activity likewise only widen the scope list when explicitly
    // requested.
    const prepared = adapter.prepareAuthorization?.() ?? {};
    const authorizeOptions = {
      ...prepared,
      ...(effectiveOptions.includeRevenue ? { includeRevenue: true } : {}),
      ...(effectiveOptions.includeAds ? { includeAds: true } : {}),
      ...(effectiveOptions.includeActivity ? { includeActivity: true } : {}),
    };
    const scopes = this.scopesFor(product, authorizeOptions);
    const state = createOAuthState(
      {
        product,
        workspaceId,
        userId: actor.userId,
        nonce: randomUUID(),
        codeVerifier: authorizeOptions.codeVerifier,
        select: Boolean(effectiveOptions.selectAccounts),
        reconnectAccountId,
      },
      this.jwtSecret,
      // Encrypt the PKCE verifier inside the state: the authorization URL is
      // handed to the browser, and a signed-but-plain payload would expose it.
      (value) => this.vault.encrypt(value),
    );
    return { url: adapter.buildAuthorizeUrl(state, authorizeOptions), product, scopes };
  }

  /**
   * Step 2: the redirect target. `@Public()` — the browser arrives here from
   * the provider without going through our session, so the signed state (not
   * the cookie) proves which workspace/user started the flow. Expected
   * failures are returned as an outcome with a safe redirect URL; the Next.js
   * routes at /auth/{meta,tiktok,x,youtube,linkedin,pinterest,threads,snapchat,spotify,slack}/callback
   * turn it into the browser redirect.
   */
  async handleCallback(params: {
    code?: string;
    state?: string;
    error?: string;
    error_description?: string;
  }): Promise<CallbackOutcome> {
    let payload: OAuthStatePayload;
    try {
      payload = verifyOAuthState(params.state, this.jwtSecret, (value) => this.vault.decrypt(value));
    } catch (error) {
      return this.errorOutcome('STATE_INVALID', error instanceof Error ? error.message : 'Invalid state');
    }

    const label = SOCIAL_PROVIDER_LABELS[payload.p];
    if (params.error) {
      // The person denied the request (error=access_denied), the app asked for
      // a scope LinkedIn/Google has not approved (invalid_scope), or the
      // provider reported another failure — either way no token exists.
      const denied = params.error === 'access_denied';
      if (!denied && isScopeErrorCode(params.error)) {
        return this.errorOutcome(
          'SCOPE_NOT_APPROVED',
          `${label} rejected one of the requested permissions. Confirm the product is approved for this app and try again with fewer scopes.`,
          payload.w,
          payload.p,
        );
      }
      return {
        status: denied ? 'denied' : 'error',
        workspaceId: payload.w,
        code: denied ? 'ACCESS_DENIED' : 'UPSTREAM_ERROR',
        message: denied ? 'Authorization was cancelled.' : `${label} did not complete the authorization.`,
        redirectUrl: `${this.baseUrl}/connection?socialOAuth=${denied ? 'denied' : 'error'}&product=${payload.p}&code=${denied ? 'ACCESS_DENIED' : 'UPSTREAM_ERROR'}`,
      };
    }

    if (!params.code) {
      return this.errorOutcome('UPSTREAM_ERROR', `${label} did not return an authorization code.`, payload.w, payload.p);
    }

    const adapter = this.adapters[payload.p];
    try {
      const token = await adapter.exchangeCode(params.code, payload.cv ? { codeVerifier: payload.cv } : undefined);
      // Scopes drive conditional discovery (Pinterest only reads ad accounts
      // when `ads:read` was actually granted), so resolve them before discovery.
      const scopes = token.scopes.length ? token.scopes : [...SOCIAL_SCOPES[payload.p]];
      const discovered = await adapter.discoverAccounts(token.accessToken, {
        accessToken: token.accessToken,
        ...(token.refreshToken ? { refreshToken: token.refreshToken } : {}),
        scopes: scopes.join(','),
      });
      const provider = await this.ensureProvider(payload.p);

      // Reconnect: refresh the credentials of exactly one existing row. A
      // different account chosen in the provider dialog is rejected instead of
      // silently overwriting another connection.
      if (payload.r) {
        const existing = await this.findSocialAccount(payload.w, payload.r);
        const matching = discovered.find((account) => account.providerAccountId === existing.providerAccountId);
        if (!matching) {
          throw new IntegrationError(
            'UNSUPPORTED_ACCOUNT',
            `The account you authorized does not match ${existing.displayName}. Choose the same account when reconnecting.`,
            422,
          );
        }
        const bag = this.credentialBag(payload.p, matching, token, scopes);
        await this.prisma.connectedAccount.update({
          where: { id: existing.id },
          data: {
            status: 'CONNECTED',
            credentialsCiphertext: this.vault.seal(bag),
            credentialsExpiresAt: token.expiresAt,
            providerDisplayName: matching.displayName,
            displayName: existing.displayNameCustomized ? existing.displayName : matching.displayName,
            username: matching.username,
            accountType: describeAccountType(matching),
            profileUrl: matching.profileUrl,
            scopes: [...new Set(scopes)],
            deletedAt: null,
            disconnectedAt: null,
            syncEnabled: true,
            connectedAt: existing.connectedAt ?? new Date(),
            lastSyncError: null,
          },
        });
        await this.audit.record({
          action: 'integration.reconnected',
          targetType: 'integration',
          targetId: provider.id,
          workspaceId: payload.w,
          actorId: payload.u,
          metadata: { product: payload.p, providerAccountId: existing.providerAccountId, scopes },
        });
        await this.notifications.emitSafe({ event: 'integration.connected', workspaceId: payload.w, variables: { provider_name: SOCIAL_PROVIDER_LABELS[payload.p], account_name: existing.displayName }, actionUrl: '/connection', dedupeKey: `integration.reconnected:${existing.id}:${Date.now()}` });
        const summaries = await this.summariesForWorkspace(payload.w, payload.p);
        return {
          status: 'connected',
          workspaceId: payload.w,
          redirectUrl: `${this.baseUrl}/connection?socialOAuth=reconnected&product=${payload.p}`,
          accounts: summaries,
        };
      }

      // Discovery mode: hold the token material encrypted for a few minutes so
      // the person can select which accounts belong to this workspace.
      if (payload.s) {
        const selection = await this.createSelection({
          workspaceId: payload.w,
          actorId: payload.u,
          providerId: provider.id,
          product: payload.p,
          token,
          scopes,
          discovered,
        });
        const { summary } = await this.selectionSummary(payload.w, selection.id);
        return {
          status: 'select',
          workspaceId: payload.w,
          selectionId: selection.id,
          discovered: summary.accounts,
          redirectUrl: `${this.baseUrl}/connection?socialOAuth=select&selection=${selection.id}&product=${payload.p}`,
        };
      }

      const connected = await this.storeDiscoveredAccounts({
        workspaceId: payload.w,
        actorId: payload.u,
        providerId: provider.id,
        product: payload.p,
        token,
        scopes,
        accounts: discovered,
      });
      await this.audit.record({
        action: 'integration.connected',
        targetType: 'integration',
        targetId: provider.id,
        workspaceId: payload.w,
        actorId: payload.u,
        metadata: {
          product: payload.p,
          providerAccountIds: discovered.map((account) => account.providerAccountId),
          scopes,
          ...connected,
        },
      });
      await this.notifications.emitSafe({ event: 'integration.connected', workspaceId: payload.w, variables: { provider_name: SOCIAL_PROVIDER_LABELS[payload.p], account_name: discovered.map((account) => account.displayName).join(', ') }, actionUrl: '/connection', dedupeKey: `integration.connected:${payload.w}:${provider.id}:${discovered.map((account) => account.providerAccountId).sort().join(',')}` });

      const summaries = await this.summariesForWorkspace(payload.w, payload.p);
      return {
        status: 'connected',
        workspaceId: payload.w,
        redirectUrl: `${this.baseUrl}/connection?socialOAuth=connected&product=${payload.p}`,
        accounts: summaries,
      };
    } catch (error) {
      if (error instanceof IntegrationError) {
        this.logger.warn(`OAuth ${payload.p} failed: ${error.code} (HTTP ${error.getStatus()})`);
        return this.errorOutcome(error.code, error.message, payload.w, payload.p);
      }
      if (error instanceof UpstreamHttpError) {
        this.logger.warn(
          `OAuth ${payload.p} provider request failed: ${error.kind} (HTTP ${error.httpStatus ?? 'unknown'}, code ${error.providerCode ?? 'unknown'})`,
        );
      } else {
        this.logger.error(
          `OAuth ${payload.p} failed unexpectedly (${error instanceof Error ? error.name : typeof error})`,
        );
      }
      // A scope the app is not approved for is a configuration issue, not a
      // revoked account — tell the person to fix the product approval.
      if (error instanceof UpstreamHttpError && isScopeErrorCode(error.providerCode)) {
        return this.errorOutcome(
          'SCOPE_NOT_APPROVED',
          `${label} rejected one of the requested permissions. Confirm the product is approved for this app and try again.`,
          payload.w,
          payload.p,
        );
      }
      // An expired/already-used authorization code is not a revoked account:
      // tell the person to start the flow again instead of reconnecting.
      // Spotify uses `invalid_grant`; Slack returns `invalid_code` /
      // `code_already_used` for the same condition.
      if (
        error instanceof UpstreamHttpError &&
        (error.providerCode === 'invalid_grant' ||
          error.providerCode === 'invalid_code' ||
          error.providerCode === 'code_already_used')
      ) {
        return this.errorOutcome(
          'AUTH_EXPIRED',
          'The authorization link expired or was already used. Please start the connection again.',
          payload.w,
          payload.p,
        );
      }
      if (indicatesRevocation(error)) {
        return this.errorOutcome(
          'REVOKED_PERMISSION',
          `${label} rejected the authorization. Please try again.`,
          payload.w,
          payload.p,
        );
      }
      return this.errorOutcome(
        'UPSTREAM_ERROR',
        'The connection could not be completed. Please try again.',
        payload.w,
        payload.p,
      );
    }
  }

  private errorOutcome(code: string, message: string, workspaceId?: string, product?: SocialProduct): CallbackOutcome {
    return {
      status: 'error',
      workspaceId,
      code,
      message,
      redirectUrl: `${this.baseUrl}/connection?socialOAuth=error&code=${encodeURIComponent(code)}${
        product ? `&product=${product}` : ''
      }`,
    };
  }

  // --- reading / lifecycle ---------------------------------------------------

  async list(actor: { userId: string }, workspaceId: string) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'integrations.view');
    const [accounts, usage, permissions] = await Promise.all([
      this.summariesForWorkspace(workspaceId),
      this.entitlements.usage(workspaceId),
      this.access.workspacePermissions(actor, workspaceId),
    ]);
    return {
      accounts,
      available: this.availableProducts(),
      usage: {
        used: usage.used.connectedAccounts,
        limit: usage.limits.connectedAccounts,
        remaining: usage.remaining.connectedAccounts,
        plan: usage.plan?.name ?? 'Free',
      },
      permissions: [...permissions],
    };
  }

  async detail(actor: { userId: string }, workspaceId: string, accountId: string): Promise<AccountDetail> {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'integrations.view');
    const row = await this.prisma.connectedAccount.findFirst({
      where: {
        id: accountId,
        workspaceId,
        deletedAt: null,
        status: { not: 'DISCONNECTED' },
        provider: { key: { in: [...SOCIAL_PROVIDER_KEY_LIST] } },
      },
      include: {
        provider: { select: { key: true, name: true, category: true } },
        capabilities: {
          include: { metric: { select: { key: true, name: true, unit: true, aggregation: true } } },
          orderBy: { id: 'asc' },
        },
      },
    });
    if (!row) throw new IntegrationError('UPSTREAM_ERROR', 'Connected account not found.', 404);

    const [jobs, latest] = await Promise.all([
      this.prisma.syncJob.findMany({
        where: { workspaceId, accountId },
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: {
          id: true,
          jobType: true,
          status: true,
          scheduledAt: true,
          startedAt: true,
          completedAt: true,
          errorCode: true,
          safeError: true,
        },
      }),
      this.latestJobsFor(workspaceId, [accountId]),
    ]);
    const bag = this.vault.open(row.credentialsCiphertext);
    return {
      ...this.summaryFromRow(row, bag, this.syncStateFor(row, latest.get(accountId))),
      metrics: row.capabilities.map((capability) => ({
        key: capability.metric.key,
        name: capability.metric.name,
        unit: capability.metric.unit,
        aggregation: capability.metric.aggregation,
      })),
      recentJobs: jobs.map((job) => ({
        id: job.id,
        jobType: job.jobType,
        status: job.status,
        scheduledAt: job.scheduledAt.toISOString(),
        startedAt: job.startedAt?.toISOString() ?? null,
        completedAt: job.completedAt?.toISOString() ?? null,
        errorCode: job.errorCode,
        safeError: job.safeError,
      })),
    };
  }

  async rename(actor: { userId: string }, workspaceId: string, accountId: string, displayName: string) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'integrations.manage');
    const account = await this.findSocialAccount(workspaceId, accountId);
    const label = displayName.trim();
    if (!label) throw new IntegrationError('UPSTREAM_ERROR', 'A display label is required.', 400);
    await this.prisma.connectedAccount.update({
      where: { id: account.id },
      data: {
        displayName: label,
        providerDisplayName: account.providerDisplayName ?? account.displayName,
        displayNameCustomized: true,
      },
    });
    await this.audit.record({
      action: 'integration.renamed',
      targetType: 'integration',
      targetId: account.providerId,
      workspaceId,
      actorId: actor.userId,
      metadata: { product: account.provider.key, providerAccountId: account.providerAccountId, displayName: label },
    });
    const [summary] = await this.summariesForWorkspace(workspaceId, account.provider.key as SocialProduct, [account.id]);
    return summary;
  }

  /**
   * Refreshes provider credentials in place. Providers without a refresh
   * mechanism keep their long-lived token; an expired/revoked grant surfaces as
   * NEEDS_REAUTH (and the UI offers Reconnect instead).
   */
  async refreshConnection(actor: { userId: string }, workspaceId: string, accountId: string) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'integrations.connect');
    const account = await this.findSocialAccount(workspaceId, accountId);
    const product = account.provider.key as SocialProduct;
    if (!isSocialProduct(product)) throw new IntegrationError('UPSTREAM_ERROR', 'This account is not a social connection.', 400);
    const bag = this.vault.open(account.credentialsCiphertext);
    if (!bag.accessToken && !bag.userToken && !bag.refreshToken) {
      await this.markNeedsReauth(account.id);
      throw new IntegrationError('NEEDS_REAUTH', 'This account must be reconnected before refreshing.', 409);
    }
    const hasExpiry = Boolean(bag.tokenExpiresAt && Number.isFinite(Date.parse(bag.tokenExpiresAt)));
    try {
      const refreshed = hasExpiry || bag.refreshToken ? await this.adapters[product].refresh(bag) : bag;
      const changed = JSON.stringify(refreshed) !== JSON.stringify(bag);
      if (changed) {
        await this.prisma.connectedAccount.update({
          where: { id: account.id },
          data: {
            status: 'CONNECTED',
            credentialsCiphertext: this.vault.seal(refreshed),
            credentialsExpiresAt: refreshed.tokenExpiresAt ? new Date(refreshed.tokenExpiresAt) : null,
            scopes: refreshed.scopes ? [...new Set(parseScopes(refreshed.scopes))] : account.scopes,
            lastSyncError: null,
          },
        });
      } else if (account.status === 'NEEDS_REAUTH') {
        await this.prisma.connectedAccount.update({ where: { id: account.id }, data: { status: 'CONNECTED' } });
      }
      await this.audit.record({
        action: 'integration.refreshed',
        targetType: 'integration',
        targetId: account.providerId,
        workspaceId,
        actorId: actor.userId,
        metadata: { product, providerAccountId: account.providerAccountId, tokenRotated: changed },
      });
      return {
        id: account.id,
        status: 'CONNECTED',
        tokenRotated: changed,
        credentialsExpiresAt: changed ? refreshed.tokenExpiresAt || null : bag.tokenExpiresAt || null,
        message: changed
          ? 'Provider credentials were refreshed.'
          : 'This connection does not need a refresh — the provider token is still valid or does not expire.',
      };
    } catch (error) {
      if (error instanceof IntegrationError && error.code === 'NEEDS_REAUTH') {
        await this.markNeedsReauth(account.id);
      }
      throw error;
    }
  }

  /** Starts a fresh authorization for the SAME provider account (no duplicate row). */
  async reconnect(actor: { userId: string }, workspaceId: string, accountId: string): Promise<AuthorizeStart> {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'integrations.connect');
    const account = await this.findSocialAccount(workspaceId, accountId);
    const product = account.provider.key as SocialProduct;
    if (!isSocialProduct(product)) throw new IntegrationError('UPSTREAM_ERROR', 'This account is not a social connection.', 400);
    return this.authorize(actor, workspaceId, product, {
      reconnectAccountId: accountId,
      selectAccounts: false,
    });
  }

  // --- discovery selection ---------------------------------------------------

  async getSelection(actor: { userId: string }, workspaceId: string, selectionId: string): Promise<SelectionSummary> {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'integrations.view');
    return (await this.selectionSummary(workspaceId, selectionId)).summary;
  }

  async connectSelection(
    actor: { userId: string },
    workspaceId: string,
    selectionId: string,
    providerAccountIds: string[],
  ) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'integrations.connect');
    const { selection, payload } = await this.selectionSummary(workspaceId, selectionId);
    const wanted = [...new Set(providerAccountIds)];
    if (!wanted.length) throw new IntegrationError('UPSTREAM_ERROR', 'Select at least one account to connect.', 400);
    const known = new Set(payload.accounts.map((account) => account.providerAccountId));
    if (wanted.some((id) => !known.has(id))) {
      throw new IntegrationError('UPSTREAM_ERROR', 'One of the selected accounts is not part of this authorization.', 400);
    }
    const selected = payload.accounts.filter((account) => wanted.includes(account.providerAccountId));
    const counts = await this.storeDiscoveredAccounts({
      workspaceId,
      actorId: actor.userId,
      providerId: selection.providerId,
      product: payload.product,
      token: {
        accessToken: payload.token.accessToken,
        expiresAt: payload.token.expiresAt ? new Date(payload.token.expiresAt) : null,
        ...(payload.token.refreshToken ? { refreshToken: payload.token.refreshToken } : {}),
        ...(payload.token.refreshTokenExpiresAt
          ? { refreshTokenExpiresAt: new Date(payload.token.refreshTokenExpiresAt) }
          : {}),
      },
      scopes: payload.token.scopes,
      accounts: selected,
    });
    await this.prisma.integrationSelection.update({
      where: { id: selection.id },
      data: { status: 'CONSUMED', consumedAt: new Date(), payloadCiphertext: null },
    });
    await this.audit.record({
      action: 'integration.connected',
      targetType: 'integration',
      targetId: selection.providerId,
      workspaceId,
      actorId: actor.userId,
      metadata: {
        product: payload.product,
        selectionId: selection.id,
        providerAccountIds: wanted,
        scopes: payload.token.scopes,
        ...counts,
      },
    });
    await this.notifications.emitSafe({ event: 'integration.connected', workspaceId, variables: { provider_name: SOCIAL_PROVIDER_LABELS[payload.product], account_name: selected.map((account) => account.displayName).join(', ') }, actionUrl: '/connection', dedupeKey: `integration.connected:${selection.id}` });
    return {
      id: selection.id,
      status: 'CONSUMED',
      providerAccountIds: wanted,
      ...counts,
      accounts: await this.summariesForWorkspace(workspaceId, payload.product),
    };
  }

  async cancelSelection(actor: { userId: string }, workspaceId: string, selectionId: string) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'integrations.connect');
    const selection = await this.prisma.integrationSelection.findFirst({
      where: { id: selectionId, workspaceId },
    });
    if (!selection) throw new IntegrationError('UPSTREAM_ERROR', 'This account selection no longer exists.', 404);
    await this.prisma.integrationSelection.update({
      where: { id: selection.id },
      data: { status: 'CANCELED', payloadCiphertext: null, consumedAt: new Date() },
    });
    await this.audit.record({
      action: 'integration.selection_canceled',
      targetType: 'integration',
      targetId: selection.providerId,
      workspaceId,
      actorId: actor.userId,
      metadata: { product: selection.product, selectionId: selection.id },
    });
    return { id: selection.id, status: 'CANCELED' };
  }

  async disconnect(actor: { userId: string }, workspaceId: string, accountId: string) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'integrations.disconnect');
    const account = await this.findSocialAccount(workspaceId, accountId);
    const product = account.provider.key as SocialProduct;

    // 1) Revoke the provider grant where the provider exposes an endpoint.
    //    This is best-effort and never blocks local credential destruction.
    const bag = this.vault.open(account.credentialsCiphertext);
    const revocation = isSocialProduct(product)
      ? await this.revocation.revoke(product, bag)
      : 'unsupported';

    // 2) Stop scheduled synchronization: cancel queued/running jobs and disable
    //    future scheduling for this account.
    const now = new Date();
    const canceled = await this.prisma.syncJob.updateMany({
      where: { workspaceId, accountId: account.id, status: { in: ['QUEUED', 'RUNNING'] } },
      data: { status: 'CANCELED', completedAt: now, safeError: 'Account disconnected' },
    });

    // 3) Invalidate credentials. Snapshots/posts are deliberately untouched:
    //    historical analytics remain available under the plan's retention rule
    //    because the row is soft-deleted, not hard-deleted.
    const preserved = await this.prisma.analyticsSnapshot.count({ where: { workspaceId, accountId: account.id } });
    await this.prisma.connectedAccount.update({
      where: { id: account.id },
      data: {
        status: 'DISCONNECTED',
        deletedAt: now,
        disconnectedAt: now,
        credentialsCiphertext: null,
        credentialsExpiresAt: null,
        syncEnabled: false,
        lastSyncStatus: null,
        lastSyncError: null,
      },
    });

    // 4) Record the lifecycle event, including what happened to the token and
    //    the retained history.
    await this.audit.record({
      action: 'integration.disconnected',
      targetType: 'integration',
      targetId: account.providerId,
      workspaceId,
      actorId: actor.userId,
      metadata: {
        product,
        providerAccountId: account.providerAccountId,
        revocation,
        canceledSyncJobs: canceled.count,
        preservedSnapshots: preserved,
      },
    });
    await this.notifications.emitSafe({ event: 'integration.connection_revoked', workspaceId, variables: { provider_name: SOCIAL_PROVIDER_LABELS[product], account_name: account.displayName }, actionUrl: '/connection', dedupeKey: `integration.disconnected:${account.id}:${now.toISOString()}` });
    return {
      id: account.id,
      status: 'DISCONNECTED',
      revocation,
      canceledSyncJobs: canceled.count,
      preservedSnapshots: preserved,
    };
  }

  // --- discovery selection helpers ------------------------------------------

  private credentialBag(
    product: SocialProduct,
    account: SelectionPayload['accounts'][number],
    token: { accessToken: string; expiresAt: Date | null; refreshToken?: string | null; refreshTokenExpiresAt?: Date | null },
    scopes: string[],
  ): IntegrationCredentialBag {
    const now = new Date();
    return {
      accessToken: account.accessToken,
      userToken: token.accessToken,
      tokenExpiresAt: token.expiresAt?.toISOString() ?? '',
      tokenIssuedAt: now.toISOString(),
      grantedAt: now.toISOString(),
      scopes: scopes.join(','),
      ...(token.refreshToken ? { refreshToken: token.refreshToken } : {}),
      ...(token.refreshTokenExpiresAt ? { refreshTokenExpiresAt: token.refreshTokenExpiresAt.toISOString() } : {}),
      ...(product === 'facebook'
        ? {
            pageTasks: account.tasks.join(','),
            ...(account.linkedInstagram
              ? { linkedIgId: account.linkedInstagram.id, linkedIgUsername: account.linkedInstagram.username }
              : {}),
          }
        : { ...(account.accountType ? { accountType: account.accountType } : {}) }),
    };
  }

  private async storeDiscoveredAccounts(input: {
    workspaceId: string;
    actorId?: string;
    providerId: string;
    product: SocialProduct;
    token: { accessToken: string; expiresAt: Date | null; refreshToken?: string | null; refreshTokenExpiresAt?: Date | null };
    scopes: string[];
    accounts: SelectionPayload['accounts'];
  }): Promise<{ created: number; reactivated: number; updated: number }> {
    const { workspaceId, providerId, product, token, scopes, accounts } = input;
    if (!accounts.length) throw new IntegrationError('NO_ACCOUNTS', 'No accounts were selected.', 422);
    const ids = accounts.map((account) => account.providerAccountId);
    const existing = await this.prisma.connectedAccount.findMany({
      where: { workspaceId, providerId, providerAccountId: { in: ids } },
      select: { providerAccountId: true, deletedAt: true, displayName: true, displayNameCustomized: true, connectedAt: true },
    });
    const byProviderId = new Map(existing.map((row) => [row.providerAccountId, row]));
    const newCount = accounts.filter((account) => {
      const row = byProviderId.get(account.providerAccountId);
      return !row || row.deletedAt !== null;
    }).length;
    // Backend enforcement: never trust the UI's remaining-seat counter.
    await this.entitlements.assertCanConnectAccounts(workspaceId, newCount);

    const now = new Date();
    const counts = { created: 0, reactivated: 0, updated: 0 };
    for (const account of accounts) {
      const row = byProviderId.get(account.providerAccountId);
      const bag = this.credentialBag(product, account, token, scopes);
      const label = row?.displayNameCustomized ? row.displayName : account.displayName;
      const data = {
        status: 'CONNECTED' as const,
        credentialsCiphertext: this.vault.seal(bag),
        credentialsExpiresAt: token.expiresAt,
        providerDisplayName: account.displayName,
        displayName: label,
        username: account.username,
        accountType: describeAccountType(account),
        profileUrl: account.profileUrl,
        scopes: [...new Set(scopes)],
        deletedAt: null,
        disconnectedAt: null,
        syncEnabled: true,
        lastSyncError: null,
      };
      if (!row) {
        await this.prisma.connectedAccount.create({
          data: {
            workspaceId,
            providerId,
            providerAccountId: account.providerAccountId,
            ...data,
            displayNameCustomized: false,
            connectedAt: now,
          },
        });
        counts.created += 1;
      } else {
        await this.prisma.connectedAccount.update({
          where: {
            workspaceId_providerId_providerAccountId: {
              workspaceId,
              providerId,
              providerAccountId: account.providerAccountId,
            },
          },
          data: {
            ...data,
            ...(row.deletedAt ? { connectedAt: now } : {}),
          },
        });
        if (row.deletedAt) counts.reactivated += 1;
        else counts.updated += 1;
      }
    }
    return counts;
  }

  private async createSelection(input: {
    workspaceId: string;
    actorId: string;
    providerId: string;
    product: SocialProduct;
    token: { accessToken: string; expiresAt: Date | null; refreshToken?: string | null; refreshTokenExpiresAt?: Date | null };
    scopes: string[];
    discovered: DiscoveredAccount[];
  }) {
    // Retire older unfinished selections so their token material does not sit
    // around longer than necessary.
    await this.prisma.integrationSelection.updateMany({
      where: { workspaceId: input.workspaceId, providerId: input.providerId, status: 'PENDING' },
      data: { status: 'CANCELED', payloadCiphertext: null, consumedAt: new Date() },
    });
    const payload: SelectionPayload = {
      product: input.product,
      token: {
        accessToken: input.token.accessToken,
        ...(input.token.refreshToken ? { refreshToken: input.token.refreshToken } : {}),
        expiresAt: input.token.expiresAt?.toISOString() ?? null,
        ...(input.token.refreshTokenExpiresAt
          ? { refreshTokenExpiresAt: input.token.refreshTokenExpiresAt.toISOString() }
          : {}),
        scopes: [...new Set(input.scopes)],
      },
      accounts: input.discovered.map((account) => ({
        providerAccountId: account.providerAccountId,
        displayName: account.displayName,
        kind: account.kind,
        username: account.username,
        profileUrl: account.profileUrl,
        tasks: account.tasks,
        linkedInstagram: account.linkedInstagram,
        ...(account.accountType ? { accountType: account.accountType } : {}),
        accessToken: account.accessToken,
      })),
    };
    return this.prisma.integrationSelection.create({
      data: {
        workspaceId: input.workspaceId,
        providerId: input.providerId,
        actorId: input.actorId,
        product: input.product,
        payloadCiphertext: this.vault.encrypt(JSON.stringify(payload)),
        scopes: [...new Set(input.scopes)],
        expiresAt: new Date(Date.now() + SELECTION_TTL_MS),
      },
      select: { id: true },
    });
  }

  private async selectionSummary(workspaceId: string, selectionId: string) {
    const selection = await this.prisma.integrationSelection.findFirst({
      where: { id: selectionId, workspaceId },
      include: { provider: { select: { key: true, name: true } } },
    });
    if (!selection || !selection.payloadCiphertext) {
      throw new IntegrationError('SELECTION_EXPIRED', 'This account selection has expired. Please start the connection again.', 410);
    }
    if (selection.status !== 'PENDING' || selection.expiresAt.getTime() <= Date.now()) {
      await this.prisma.integrationSelection.update({
        where: { id: selection.id },
        data: { status: 'CANCELED', payloadCiphertext: null, consumedAt: new Date() },
      });
      throw new IntegrationError('SELECTION_EXPIRED', 'This account selection has expired. Please start the connection again.', 410);
    }
    let payload: SelectionPayload;
    try {
      payload = JSON.parse(this.vault.decrypt(selection.payloadCiphertext)) as SelectionPayload;
    } catch {
      throw new IntegrationError('SELECTION_EXPIRED', 'This account selection could not be read. Please start again.', 410);
    }
    const ids = payload.accounts.map((account) => account.providerAccountId);
    const [existing, usage] = await Promise.all([
      this.prisma.connectedAccount.findMany({
        where: { workspaceId, providerId: selection.providerId, providerAccountId: { in: ids } },
        select: { providerAccountId: true, deletedAt: true },
      }),
      this.entitlements.usage(workspaceId),
    ]);
    const active = new Set(existing.filter((row) => row.deletedAt === null).map((row) => row.providerAccountId));
    const accounts: SelectionAccountPreview[] = payload.accounts.map((account) => ({
      providerAccountId: account.providerAccountId,
      displayName: account.displayName,
      username: account.username,
      accountType: describeAccountType(account),
      profileUrl: account.profileUrl,
      tasks: account.tasks,
      alreadyConnected: active.has(account.providerAccountId),
    }));
    const selectedNew = accounts.filter((account) => !account.alreadyConnected).length;
    const limit = usage.limits.connectedAccounts;
    const remaining = usage.remaining.connectedAccounts;
    return {
      selection,
      payload,
      summary: {
        id: selection.id,
        product: payload.product,
        provider: selection.provider.name,
        scopes: selection.scopes,
        expiresAt: selection.expiresAt.toISOString(),
        accounts,
        usage: {
          used: usage.used.connectedAccounts,
          limit,
          remaining,
          selectedNew,
          canConnect: limit <= 0 || usage.used.connectedAccounts + selectedNew <= limit,
        },
      } satisfies SelectionSummary,
    };
  }

  // --- metrics ---------------------------------------------------------------

  async syncInsights(
    actor: { userId: string },
    workspaceId: string,
    accountId: string,
    query: { since?: string; until?: string; metrics?: string },
  ): Promise<InsightsResult & { requested?: string[] }> {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'analytics.view');
    const account = await this.findSocialAccount(workspaceId, accountId);
    const product = account.provider.key as SocialProduct;
    if (!isSocialProduct(product)) {
      throw new IntegrationError('UPSTREAM_ERROR', 'This account is not a social connection.', 400);
    }
    if (!account.syncEnabled) {
      throw new IntegrationError('NEEDS_REAUTH', 'Synchronization is disabled for this account. Reconnect it to resume.', 409);
    }

    const bag = this.vault.open(account.credentialsCiphertext);
    if (!bag.accessToken && !bag.userToken) {
      throw new IntegrationError('NEEDS_REAUTH', 'This account must be reconnected before syncing.', 409);
    }

    let credentialsChanged = false;
    try {
      const refreshed = await this.ensureFreshToken(product, bag);
      if (refreshed !== bag) {
        credentialsChanged = true;
        Object.assign(bag, refreshed);
      }
    } catch (error) {
      if (error instanceof IntegrationError && error.code === 'NEEDS_REAUTH') {
        await this.markNeedsReauth(account.id);
      }
      throw error;
    }

    if (credentialsChanged) {
      await this.prisma.connectedAccount.update({
        where: { id: account.id },
        data: {
          credentialsCiphertext: this.vault.seal(bag),
          credentialsExpiresAt: bag.tokenExpiresAt ? new Date(bag.tokenExpiresAt) : null,
        },
      });
    }

    const range = resolveRange(query.since, query.until);
    const isMeta = META_PRODUCTS.includes(product);
    const token = isMeta ? (product === 'facebook' ? bag.accessToken || bag.userToken : bag.accessToken) : bag.accessToken;
    const scopes = parseScopes(bag.scopes);
    const accountPayload = {
      id: account.id,
      workspaceId: account.workspaceId,
      providerId: account.providerId,
      providerAccountId: account.providerAccountId,
      displayName: account.displayName,
      product,
    };
    try {
      // Provider calls run inside a capture window so failed (and optionally
      // sampled successful) responses can be stored, sanitized, for debugging
      // and reprocessing. Persistence is best-effort and never fails a sync.
      const result: InsightsResult = await this.providerResponses.capture(
        {
          workspaceId: account.workspaceId,
          accountId: account.id,
          providerKey: account.provider.key,
          product,
          retrievedAt: new Date(),
        },
        async () => {
          if (isMeta) return this.insights.syncAccount(accountPayload, token, range);
          if (product === 'youtube') return this.youtubeInsights.syncAccount(accountPayload, token, range, { scopes });
          if (product === 'linkedin' || product === 'linkedin_page') {
            return this.linkedinInsights.syncAccount(accountPayload, token, range);
          }
          if (product === 'pinterest') return this.pinterestInsights.syncAccount(accountPayload, token, range);
          if (product === 'threads') return this.threadsInsights.syncAccount(accountPayload, token, range);
          if (product === 'snapchat_public_profile') {
            return this.snapchatProfileInsights.syncAccount(accountPayload, token, range);
          }
          if (product === 'snapchat_ads') return this.snapchatAdsInsights.syncAccount(accountPayload, token, range);
          if (product === 'spotify') return this.spotifyInsights.syncAccount(accountPayload, token, range);
          if (product === 'slack') return this.slackInsights.syncAccount(accountPayload, token, range, { scopes });
          return this.socialInsights.syncAccount(accountPayload, token, range);
        },
      );
      await this.prisma.connectedAccount.update({
        where: { id: account.id },
        data: {
          status: account.status === 'NEEDS_REAUTH' ? 'CONNECTED' : account.status,
          lastSyncStatus: 'SUCCEEDED',
          lastSyncError: null,
          lastSyncedAt: new Date(),
        },
      });
      const requested = parseRequestedMetrics(query.metrics);
      if (!requested) return result;
      const wanted = new Set(requested);
      return {
        ...result,
        metrics: result.metrics.filter((metric) => wanted.has(metric.key)),
        unsupported: result.unsupported.filter((metric) => wanted.has(metric.key)),
        requested,
      };
    } catch (error) {
      const revocation =
        (error instanceof IntegrationError && (error.code === 'REVOKED_PERMISSION' || error.code === 'NEEDS_REAUTH')) ||
        indicatesRevocation(error);
      if (revocation) await this.markNeedsReauth(account.id);
      const message = error instanceof Error ? error.message.slice(0, 300) : 'Synchronization failed';
      await this.notifications.emitSafe({ event: revocation ? 'integration.token_expired' : 'integration.sync_failed', workspaceId, variables: { provider_name: SOCIAL_PROVIDER_LABELS[account.provider.key as SocialProduct], account_name: account.displayName, reason: message }, actionUrl: '/connection', dedupeKey: `integration.sync_failed:${account.id}:${new Date().toISOString().slice(0, 13)}` });
      await this.prisma.connectedAccount
        .updateMany({
          where: { id: account.id, status: { not: 'DISCONNECTED' } },
          data: { lastSyncStatus: 'FAILED', lastSyncError: message },
        })
        .catch(() => undefined);
      throw error;
    }
  }

  // --- helpers ---------------------------------------------------------------

  private async ensureProvider(product: SocialProduct) {
    const key = SOCIAL_PROVIDER_KEYS[product];
    return this.prisma.integrationProvider.upsert({
      where: { key },
      update: {},
      create: {
        key,
        name: SOCIAL_PROVIDER_LABELS[product],
        category: providerCategory(product),
        isEnabled: true,
        config: { flow: flowName(product), scopes: [...SOCIAL_SCOPES[product]] },
      },
    });
  }

  private async findSocialAccount(workspaceId: string, accountId: string) {
    const account = await this.prisma.connectedAccount.findFirst({
      where: { id: accountId, workspaceId, deletedAt: null, provider: { key: { in: [...SOCIAL_PROVIDER_KEY_LIST] } } },
      include: { provider: { select: { key: true } } },
    });
    if (!account) throw new IntegrationError('UPSTREAM_ERROR', 'Connected account not found.', 404);
    return account;
  }

  private async summariesForWorkspace(
    workspaceId: string,
    product?: SocialProduct,
    onlyIds?: string[],
  ): Promise<AccountSummary[]> {
    const rows = await this.prisma.connectedAccount.findMany({
      where: {
        workspaceId,
        deletedAt: null,
        status: { not: 'DISCONNECTED' },
        ...(onlyIds ? { id: { in: onlyIds } } : {}),
        provider: { key: product ? SOCIAL_PROVIDER_KEYS[product] : { in: [...SOCIAL_PROVIDER_KEY_LIST] } },
      },
      include: { provider: { select: { key: true } } },
      orderBy: { createdAt: 'asc' },
    });
    const latest = await this.latestJobsFor(workspaceId, rows.map((row) => row.id));
    await Promise.all(rows.map(async (row) => {
      if (!this.vault.needsRotation(row.credentialsCiphertext)) return;
      const credentials = this.vault.open(row.credentialsCiphertext);
      if (Object.keys(credentials).length === 0) return;
      await this.prisma.connectedAccount.updateMany({
        where: { id: row.id, workspaceId, credentialsCiphertext: row.credentialsCiphertext },
        data: { credentialsCiphertext: this.vault.seal(credentials) },
      }).catch(() => undefined);
    }));
    return rows.map((row) =>
      this.summaryFromRow(row, this.vault.open(row.credentialsCiphertext), this.syncStateFor(row, latest.get(row.id))),
    );
  }

  private summaryFromRow(
    row: {
      id: string;
      providerId: string;
      providerAccountId: string;
      displayName: string;
      providerDisplayName: string | null;
      displayNameCustomized: boolean;
      username: string | null;
      status: string;
      credentialsCiphertext: string | null;
      lastSyncedAt: Date | null;
      accountType: string | null;
      profileUrl: string | null;
      scopes: string[];
      syncEnabled: boolean;
      lastSyncStatus: string | null;
      lastSyncError: string | null;
      connectedAt: Date | null;
      createdAt: Date;
      updatedAt: Date;
      provider: { key: string };
    },
    bag: Record<string, string>,
    sync: AccountSyncState,
  ): AccountSummary {
    const linkedId = bag.linkedIgId;
    const linkedUsername = bag.linkedIgUsername;
    return {
      id: row.id,
      product: row.provider.key as SocialProduct,
      providerAccountId: row.providerAccountId,
      displayName: row.displayName,
      providerDisplayName: row.providerDisplayName,
      displayNameCustomized: row.displayNameCustomized,
      username: row.username,
      status: row.status,
      // Rows created before the normalized columns existed still carry the
      // grant inside the encrypted bag; read it as a compatibility fallback.
      scopes: row.scopes.length ? row.scopes : parseScopes(bag.scopes ?? ''),
      grantedAt: row.connectedAt?.toISOString() ?? bag.grantedAt ?? null,
      tokenExpiresAt: bag.tokenExpiresAt || null,
      lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
      tasks: parseScopes(bag.pageTasks ?? ''),
      accountType: row.accountType ?? bag.accountType ?? null,
      profileUrl: row.profileUrl,
      linkedInstagram: linkedId ? { id: linkedId, username: linkedUsername ?? '' } : null,
      sync,
      connectedAt: row.connectedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
      updatedAt: row.updatedAt.toISOString(),
    };
  }

  private async latestJobsFor(workspaceId: string, accountIds: string[]) {
    const result = new Map<
      string,
      { status: string; createdAt: Date; completedAt: Date | null; safeError: string | null }
    >();
    if (!accountIds.length) return result;
    const jobs = await this.prisma.syncJob.findMany({
      where: { workspaceId, accountId: { in: accountIds } },
      orderBy: [{ accountId: 'asc' }, { createdAt: 'desc' }],
      select: { accountId: true, status: true, createdAt: true, completedAt: true, safeError: true },
    });
    for (const job of jobs) {
      if (!job.accountId || result.has(job.accountId)) continue;
      result.set(job.accountId, {
        status: job.status,
        createdAt: job.createdAt,
        completedAt: job.completedAt,
        safeError: job.safeError,
      });
    }
    return result;
  }

  private syncStateFor(
    row: { syncEnabled: boolean; lastSyncStatus: string | null; lastSyncError: string | null; lastSyncedAt: Date | null },
    latest?: { status: string; createdAt: Date; safeError: string | null },
  ): AccountSyncState {
    return {
      enabled: row.syncEnabled,
      status: row.lastSyncStatus ?? latest?.status ?? null,
      lastSyncedAt: row.lastSyncedAt?.toISOString() ?? null,
      lastError: row.lastSyncError ?? (latest?.status === 'FAILED' ? latest.safeError : null),
      lastJobAt: latest?.createdAt.toISOString() ?? null,
      pendingJobs: latest && ['QUEUED', 'RUNNING'].includes(latest.status) ? 1 : 0,
    };
  }

  /**
   * Proactive token maintenance (handle expiration / refresh where supported).
   * Every adapter implements `refresh(bag)` with its own provider rules —
   * Instagram's 24-hour rule, Facebook's fb_exchange_token re-run, TikTok's
   * and X's rotating refresh tokens. Returns a NEW bag when something changed,
   * the same object otherwise. A revoked/expired token raises NEEDS_REAUTH;
   * transient failures keep the current token (it may still be valid).
   */
  private async ensureFreshToken(product: SocialProduct, bag: IntegrationCredentialBag): Promise<IntegrationCredentialBag> {
    const expiresAt = bag.tokenExpiresAt ? Date.parse(bag.tokenExpiresAt) : NaN;
    if (!Number.isFinite(expiresAt)) return bag;
    if (expiresAt - Date.now() > REFRESH_HEAD_START_MS) return bag;

    const adapter = this.adapters[product];
    if (!bag.accessToken && !bag.userToken && !bag.refreshToken) return bag;
    try {
      return await adapter.refresh(bag);
    } catch (error) {
      if (error instanceof IntegrationError && error.code === 'NEEDS_REAUTH') throw error;
      if (indicatesRevocation(error)) {
        throw new IntegrationError(
          'NEEDS_REAUTH',
          `${SOCIAL_PROVIDER_LABELS[product]} no longer grants access to this account. Please reconnect it.`,
          409,
        );
      }
      // Transient failure: keep using the current token; it may still be valid.
      return bag;
    }
  }

  private async markNeedsReauth(accountId: string): Promise<void> {
    await this.prisma.connectedAccount.updateMany({
      where: { id: accountId, status: { not: 'DISCONNECTED' } },
      data: { status: 'NEEDS_REAUTH' },
    });
  }
}

function flowName(product: SocialProduct): string {
  switch (product) {
    case 'instagram':
      return 'instagram_login';
    case 'facebook':
      return 'facebook_login';
    case 'tiktok':
      return 'tiktok_login_kit_display';
    case 'tiktok_business':
      return 'tiktok_business_advertiser';
    case 'youtube':
      return 'youtube_google_oauth2';
    case 'linkedin':
      return 'linkedin_member_oauth2';
    case 'linkedin_page':
      return 'linkedin_organization_oauth2';
    case 'pinterest':
      return 'pinterest_oauth2';
    case 'threads':
      return 'threads_oauth2';
    case 'snapchat_public_profile':
      return 'snapchat_public_profile_oauth2';
    case 'snapchat_ads':
      return 'snapchat_marketing_oauth2';
    case 'spotify':
      return 'spotify_oauth2';
    case 'slack':
      return 'slack_oauth2';
    case 'x':
    default:
      return 'x_oauth2_pkce';
  }
}

/**
 * Provider catalogue bucket. Spotify and Slack are deliberately not filed
 * under "Social": they are media/library and productivity connections, and
 * labelling them social would imply a follower/post metric model they do not
 * have.
 */
function providerCategory(product: SocialProduct): string {
  switch (product) {
    case 'spotify':
      return 'Media';
    case 'slack':
      return 'Productivity';
    default:
      return 'Social';
  }
}

function parseScopes(raw: string | undefined): string[] {
  if (!raw) return [];
  return [...new Set(raw.split(',').map((scope) => scope.trim()).filter(Boolean))];
}

/**
 * Human account type shown in the connections UI. `accountType` from the
 * provider wins (Instagram Business / Media_Creator); otherwise the discovery
 * kind is mapped to a stable label.
 */
function describeAccountType(account: { kind?: string; accountType?: string }): string {
  if (account.accountType) return account.accountType;
  switch (account.kind) {
    case 'INSTAGRAM_ACCOUNT':
      return 'Instagram professional';
    case 'FACEBOOK_PAGE':
      return 'Facebook Page';
    case 'TIKTOK_ACCOUNT':
      return 'TikTok account';
    case 'TIKTOK_BUSINESS_ADVERTISER':
      return 'TikTok advertiser';
    case 'X_ACCOUNT':
      return 'X account';
    case 'YOUTUBE_CHANNEL':
      return 'YouTube channel';
    case 'LINKEDIN_MEMBER':
      return 'LinkedIn member';
    case 'LINKEDIN_ORGANIZATION':
      return 'LinkedIn Page';
    case 'PINTEREST_ACCOUNT':
      return 'Pinterest account';
    case 'PINTEREST_AD_ACCOUNT':
      return 'Pinterest ad account';
    case 'THREADS_ACCOUNT':
      return 'Threads profile';
    case 'SNAPCHAT_PUBLIC_PROFILE':
      return 'Snapchat Public Profile';
    case 'SNAPCHAT_AD_ACCOUNT':
      return 'Snapchat ad account';
    case 'SPOTIFY_ACCOUNT':
      return 'Spotify account';
    case 'SLACK_WORKSPACE':
      return 'Slack workspace';
    default:
      return 'Connected account';
  }
}

/** OAuth/OAuth-adjacent "scope not approved" error codes. */
function isScopeErrorCode(code: string | number | undefined): boolean {
  return code === 'invalid_scope' || code === 'unauthorized_scope' || code === 'insufficient_scope' || code === 'scope_not_authorized';
}

function resolveRange(since?: string, until?: string): InsightsRange {
  const end = until && !Number.isNaN(Date.parse(until)) ? new Date(until) : new Date();
  let start =
    since && !Number.isNaN(Date.parse(since))
      ? new Date(since)
      : new Date(end.getTime() - DEFAULT_RANGE_DAYS * 24 * 60 * 60 * 1000);
  const maxStart = new Date(end.getTime() - MAX_RANGE_DAYS * 24 * 60 * 60 * 1000);
  if (start < maxStart) start = maxStart;
  if (start > end) start = new Date(end.getTime() - 24 * 60 * 60 * 1000);
  return { since: start, until: end };
}

function parseRequestedMetrics(raw?: string): string[] | null {
  if (!raw) return null;
  const keys = raw
    .split(',')
    .map((key) => key.trim())
    .filter(Boolean);
  return keys.length ? keys : null;
}
