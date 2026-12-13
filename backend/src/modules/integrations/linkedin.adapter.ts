import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  IntegrationError,
  SOCIAL_SCOPES,
  UpstreamHttpError,
  type DiscoveredAccount,
  type IntegrationCredentialBag,
  type SocialAdapter,
  type SocialProduct,
  type SocialToken,
} from './integrations.types';
import {
  LINKEDIN_AUTHORIZE_URL,
  LINKEDIN_TOKEN_URL,
  collectLinkedInPages,
  linkedInGet,
  organizationIdFromUrn,
  organizationUrn,
  resolveLinkedInVersion,
} from './linkedin.api';
import { socialGet, socialPostForm } from './social-http.client';

/**
 * LinkedIn has TWO products with different apps/permissions and different
 * analytics endpoints. They share one callback path (`/auth/linkedin/callback`)
 * because the signed state carries the product:
 *
 *  - `linkedin`      — member profile analytics (`memberCreatorPostAnalytics`,
 *                      `memberFollowersCount`). Needs the Community Management
 *                      API product plus `r_member_postAnalytics` /
 *                      `r_member_profileAnalytics`, and LinkedIn approval for
 *                      personal analytics.
 *  - `linkedin_page` — Company/Organization Page analytics. Needs
 *                      `r_organization_admin`, `r_organization_social` and
 *                      `r_organization_followers` and the person must be a Page
 *                      administrator.
 *
 * NOTHING here assumes a permission is available: the requested scope sets are
 * env-overridable (`LINKEDIN_MEMBER_SCOPES` / `LINKEDIN_ORG_SCOPES`) because
 * LinkedIn rejects the ENTIRE authorization when one requested scope is not
 * approved for the app. Analytics that the API refuses are reported as
 * unsupported by `linkedin-insights.service.ts`, never as zero.
 */
abstract class LinkedInOAuthAdapter implements SocialAdapter {
  abstract readonly product: SocialProduct;
  abstract readonly displayName: string;

  protected readonly clientId: string;
  protected readonly clientSecret: string;
  protected readonly redirect: string;
  protected readonly version: string;
  protected readonly scopes: string[];
  protected readonly logger: Logger;

  constructor(
    config: ConfigService,
    defaults: readonly string[],
    scopeEnvKey: string,
    loggerName: string,
  ) {
    this.clientId = nonEmpty(config.get<string>('LINKEDIN_CLIENT_ID'));
    this.clientSecret = nonEmpty(config.get<string>('LINKEDIN_CLIENT_SECRET'));
    this.redirect =
      nonEmpty(config.get<string>('LINKEDIN_REDIRECT_URI')) || fallbackRedirect(config.get<string>('APP_BASE_URL'), '/auth/linkedin/callback');
    this.version = resolveLinkedInVersion(config.get<string>('LINKEDIN_API_VERSION'));
    this.scopes = parseScopes(config.get<string>(scopeEnvKey), defaults);
    this.logger = new Logger(loggerName);
    if (!this.clientId || !this.clientSecret) {
      this.logger.warn(
        `LinkedIn OAuth is incomplete — LINKEDIN_CLIENT_ID is ${this.clientId ? 'set' : 'MISSING'}, ` +
          `LINKEDIN_CLIENT_SECRET is ${this.clientSecret ? 'set' : 'MISSING'}. ` +
          `Register exactly "${this.redirect}" as the authorized redirect URL.`,
      );
    }
  }

  get configured(): boolean {
    return Boolean(this.clientId && this.clientSecret && this.redirect);
  }

  get redirectUri(): string {
    return this.redirect;
  }

  /** Exposed for diagnostics/tests; never credentials. */
  get apiVersion(): string {
    return this.version;
  }

  requestedScopes(): string[] {
    return [...this.scopes];
  }

  buildAuthorizeUrl(state: string): string {
    this.assertConfigured();
    const url = new URL(LINKEDIN_AUTHORIZE_URL);
    url.searchParams.set('response_type', 'code');
    url.searchParams.set('client_id', this.clientId);
    url.searchParams.set('redirect_uri', this.redirect);
    url.searchParams.set('state', state);
    // LinkedIn expects a space-separated scope list, exactly as approved.
    url.searchParams.set('scope', this.scopes.join(' '));
    return url.toString();
  }

  async exchangeCode(code: string): Promise<SocialToken> {
    this.assertConfigured();
    const body = await socialPostForm<LinkedInTokenResponse>(LINKEDIN_TOKEN_URL, {
      grant_type: 'authorization_code',
      code,
      redirect_uri: this.redirect,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });
    if (!body.access_token) {
      throw new IntegrationError('UPSTREAM_ERROR', 'LinkedIn did not return an access token. Please try again.', 502);
    }
    return {
      accessToken: body.access_token,
      expiresAt: secondsFromNow(body.expires_in),
      // LinkedIn commonly omits `scope` in the token response; record what we
      // actually requested so the UI can show the granted product boundary.
      scopes: parseScopes(body.scope, this.scopes),
      refreshToken: body.refresh_token ?? null,
      refreshTokenExpiresAt: secondsFromNow(body.refresh_token_expires_in),
    };
  }

  async refresh(bag: IntegrationCredentialBag): Promise<IntegrationCredentialBag> {
    if (!bag.refreshToken) {
      // Refresh tokens exist only for apps approved for the refresh-token
      // program; without one the person must re-authorize when the ~60-day
      // access token expires.
      throw new IntegrationError(
        'NEEDS_REAUTH',
        `${this.displayName} must be reconnected — this app was not issued a refresh token.`,
        409,
      );
    }
    const body = await socialPostForm<LinkedInTokenResponse>(LINKEDIN_TOKEN_URL, {
      grant_type: 'refresh_token',
      refresh_token: bag.refreshToken,
      client_id: this.clientId,
      client_secret: this.clientSecret,
    });
    if (!body.access_token) {
      throw new IntegrationError('NEEDS_REAUTH', `${this.displayName} must be reconnected to keep syncing.`, 409);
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

  abstract discoverAccounts(accessToken: string): Promise<DiscoveredAccount[]>;

  protected assertConfigured(): void {
    if (this.configured) return;
    throw new IntegrationError(
      'NOT_CONFIGURED',
      `${this.displayName} login is not configured on this server: LINKEDIN_CLIENT_ID / LINKEDIN_CLIENT_SECRET are missing in backend/.env.`,
      503,
    );
  }
}

interface LinkedInTokenResponse {
  access_token?: string;
  expires_in?: number;
  refresh_token?: string;
  refresh_token_expires_in?: number;
  scope?: string;
  token_type?: string;
}

/** Personal profile analytics (Community Management API member product). */
@Injectable()
export class LinkedInMemberAdapter extends LinkedInOAuthAdapter {
  readonly product: SocialProduct = 'linkedin';
  readonly displayName = 'LinkedIn';

  constructor(config: ConfigService) {
    super(config, SOCIAL_SCOPES.linkedin, 'LINKEDIN_MEMBER_SCOPES', LinkedInMemberAdapter.name);
  }

  async discoverAccounts(accessToken: string): Promise<DiscoveredAccount[]> {
    const profile = await socialGet<LinkedInUserInfo>(
      'https://api.linkedin.com/v2/userinfo',
      {},
      { authorization: `Bearer ${accessToken}` },
    );
    if (!profile.sub) {
      throw new IntegrationError('NO_ACCOUNTS', 'LinkedIn did not return a member profile for this login.', 422);
    }
    const name = profile.name || [profile.given_name, profile.family_name].filter(Boolean).join(' ') || 'LinkedIn member';
    return [
      {
        providerAccountId: profile.sub,
        displayName: name,
        kind: 'LINKEDIN_MEMBER',
        username: null,
        profileUrl: null,
        tasks: [],
        linkedInstagram: null,
        accountType: 'Member profile',
        accessToken,
        expiresAt: null, // carried by the token bag
      },
    ];
  }
}

interface LinkedInUserInfo {
  sub?: string;
  name?: string;
  given_name?: string;
  family_name?: string;
  picture?: string;
  locale?: string;
}

/** Company/Organization Page analytics (Community Management API Page product). */
@Injectable()
export class LinkedInPageAdapter extends LinkedInOAuthAdapter {
  readonly product: SocialProduct = 'linkedin_page';
  readonly displayName = 'LinkedIn Page';

  constructor(config: ConfigService) {
    super(config, SOCIAL_SCOPES.linkedin_page, 'LINKEDIN_ORG_SCOPES', LinkedInPageAdapter.name);
  }

  async discoverAccounts(accessToken: string): Promise<DiscoveredAccount[]> {
    const acls = await listAdministeredOrganizations(accessToken, this.version);
    const ids = [...new Set(acls.map((acl) => organizationIdFromUrn(acl.organization ?? acl.organizationalTarget)).filter(isString))];
    if (!ids.length) {
      throw new IntegrationError(
        'NO_ACCOUNTS',
        'No LinkedIn Company Pages were found for this login. The app needs the Community Management API product and you must be a Page administrator.',
        422,
      );
    }

    const organizations = await fetchOrganizations(accessToken, this.version, ids);
    return ids.map((id) => {
      const organization = organizations.get(id);
      const acl = acls.find((entry) => organizationIdFromUrn(entry.organization ?? entry.organizationalTarget) === id);
      const vanity = organization?.vanityName?.trim() || null;
      return {
        providerAccountId: id,
        displayName: organizationDisplayName(organization, id),
        kind: 'LINKEDIN_ORGANIZATION' as const,
        username: vanity,
        profileUrl: vanity ? `https://www.linkedin.com/company/${vanity}` : `https://www.linkedin.com/company/${id}`,
        tasks: acl?.role ? [acl.role] : ['ADMINISTRATOR'],
        linkedInstagram: null,
        accountType: 'Company Page',
        accessToken,
        expiresAt: null,
      };
    });
  }
}

interface OrganizationAcl {
  organization?: string;
  organizationalTarget?: string;
  role?: string;
  state?: string;
}

export interface LinkedInOrganization {
  id?: number | string;
  localizedName?: string;
  name?: { localized?: Record<string, string> };
  vanityName?: string;
  localizedDescription?: string;
  logoV2?: { croppedImage?: string; originalImage?: string };
}

/** `GET /rest/organizationAcls?q=roleAssignee&role=ADMINISTRATOR&state=APPROVED`. */
export async function listAdministeredOrganizations(token: string, version: string): Promise<OrganizationAcl[]> {
  try {
    return await collectLinkedInPages<OrganizationAcl>(
      '/rest/organizationAcls',
      { q: 'roleAssignee', role: 'ADMINISTRATOR', state: 'APPROVED' },
      token,
      version,
    );
  } catch (error) {
    if (error instanceof UpstreamHttpError && error.httpStatus === 401) throw error;
    if (error instanceof UpstreamHttpError && error.httpStatus === 403) {
      throw new IntegrationError(
        'UNSUPPORTED_ACCOUNT',
        'LinkedIn did not grant organization access. The app needs the Community Management API product and the member must be a Page administrator.',
        403,
      );
    }
    throw error;
  }
}

/** Batch lookup, falling back to one request per organization. */
export async function fetchOrganizations(
  token: string,
  version: string,
  ids: string[],
): Promise<Map<string, LinkedInOrganization>> {
  const result = new Map<string, LinkedInOrganization>();
  const batches = chunk(ids, 100);
  for (const batch of batches) {
    try {
      const body = await linkedInGet<{ results?: Record<string, LinkedInOrganization>; errors?: Record<string, unknown> }>(
        '/rest/organizations',
        { ids: `List(${batch.map(organizationUrn).join(',')})` },
        token,
        version,
      );
      for (const [urn, organization] of Object.entries(body.results ?? {})) {
        const id = organizationIdFromUrn(urn) ?? (organization.id !== undefined ? String(organization.id) : null);
        if (id) result.set(id, organization);
      }
      for (const urn of Object.keys(body.errors ?? {})) {
        const id = organizationIdFromUrn(urn);
        if (!id) continue;
        const organization = await fetchOrganization(token, version, id);
        if (organization) result.set(id, organization);
      }
    } catch (error) {
      if (error instanceof UpstreamHttpError && error.httpStatus === 401) throw error;
      // Batch shape varies by version; fall back per id instead of failing.
      for (const id of batch) {
        if (result.has(id)) continue;
        const organization = await fetchOrganization(token, version, id);
        if (organization) result.set(id, organization);
      }
    }
  }
  return result;
}

async function fetchOrganization(token: string, version: string, id: string): Promise<LinkedInOrganization | null> {
  try {
    return await linkedInGet<LinkedInOrganization>(`/rest/organizations/${encodeURIComponent(id)}`, {}, token, version);
  } catch (error) {
    if (error instanceof UpstreamHttpError && error.httpStatus === 401) throw error;
    return null;
  }
}

function organizationDisplayName(organization: LinkedInOrganization | undefined, id: string): string {
  const localized = organization?.name?.localized;
  const fromMap = localized ? localized.en_US ?? Object.values(localized)[0] : undefined;
  return organization?.localizedName?.trim() || fromMap?.trim() || `LinkedIn Page ${id}`;
}

function chunk<T>(items: T[], size: number): T[][] {
  const chunks: T[][] = [];
  for (let index = 0; index < items.length; index += size) chunks.push(items.slice(index, index + size));
  return chunks;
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

function isString(value: string | null): value is string {
  return typeof value === 'string' && value.length > 0;
}
