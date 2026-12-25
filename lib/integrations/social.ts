import { apiRequest } from "@/lib/api-client";
import { workspaceService } from "@/lib/workspace/service";

/** External OAuth products supported by the backend integrations module. */
export type SocialProduct =
  | "instagram"
  | "facebook"
  | "tiktok"
  | "tiktok_business"
  | "x"
  | "youtube"
  | "linkedin"
  | "linkedin_page"
  | "pinterest"
  | "threads"
  | "snapchat_public_profile"
  | "snapchat_ads"
  | "spotify"
  | "slack";

export interface SocialAccountSyncState {
  enabled: boolean;
  status: string | null;
  lastSyncedAt: string | null;
  lastError: string | null;
  lastJobAt: string | null;
  pendingJobs: number;
}

export interface SocialAccountSummary {
  id: string;
  product: SocialProduct;
  providerAccountId: string;
  displayName: string;
  providerDisplayName: string | null;
  displayNameCustomized: boolean;
  username: string | null;
  status: string;
  /** Scopes the person granted (never the access token itself). */
  scopes: string[];
  grantedAt: string | null;
  tokenExpiresAt: string | null;
  lastSyncedAt: string | null;
  tasks: string[];
  accountType: string | null;
  profileUrl: string | null;
  linkedInstagram: { id: string; username: string } | null;
  sync: SocialAccountSyncState;
  connectedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface SocialAccountMetric {
  key: string;
  name: string;
  unit: string | null;
  aggregation: string;
}

export interface SocialAccountJob {
  id: string;
  jobType: string;
  status: string;
  scheduledAt: string;
  startedAt: string | null;
  completedAt: string | null;
  errorCode: string | null;
  safeError: string | null;
}

export interface SocialAccountDetail extends SocialAccountSummary {
  metrics: SocialAccountMetric[];
  recentJobs: SocialAccountJob[];
}

export interface SocialConnectionUsage {
  used: number;
  limit: number;
  /** null means unlimited on this plan. */
  remaining: number | null;
  plan: string;
}

export interface SocialAvailableProduct {
  product: SocialProduct;
  label: string;
  configured: boolean;
  scopes: string[];
  /** Callback URL the provider must have registered, exactly as sent. */
  redirectUri: string;
}

export interface SocialSelectionAccount {
  providerAccountId: string;
  displayName: string;
  username: string | null;
  accountType: string | null;
  profileUrl: string | null;
  tasks: string[];
  alreadyConnected: boolean;
}

export interface SocialSelection {
  id: string;
  product: SocialProduct;
  provider: string;
  scopes: string[];
  expiresAt: string;
  accounts: SocialSelectionAccount[];
  usage: {
    used: number;
    limit: number;
    remaining: number | null;
    selectedNew: number;
    canConnect: boolean;
  };
}

/** Display copy + favicon domain per product (used by the connections UI). */
export const PRODUCT_META: Record<
  SocialProduct,
  { label: string; domain: string; kind: string }
> = {
  instagram: { label: "Instagram", domain: "instagram.com", kind: "Instagram professional account" },
  facebook: { label: "Facebook", domain: "facebook.com", kind: "Facebook Page" },
  tiktok: { label: "TikTok", domain: "tiktok.com", kind: "TikTok (Display API)" },
  tiktok_business: { label: "TikTok for Business", domain: "tiktok.com", kind: "TikTok advertiser" },
  x: { label: "X", domain: "x.com", kind: "X account" },
  youtube: { label: "YouTube", domain: "youtube.com", kind: "YouTube channel" },
  linkedin: { label: "LinkedIn", domain: "linkedin.com", kind: "LinkedIn member profile" },
  linkedin_page: { label: "LinkedIn Page", domain: "linkedin.com", kind: "LinkedIn Company Page" },
  pinterest: { label: "Pinterest", domain: "pinterest.com", kind: "Pinterest account (Business preferred)" },
  threads: { label: "Threads", domain: "threads.net", kind: "Threads profile" },
  snapchat_public_profile: {
    label: "Snapchat Public Profile",
    domain: "snapchat.com",
    kind: "Snapchat Public Profile (organic)",
  },
  snapchat_ads: { label: "Snapchat Ads", domain: "snapchat.com", kind: "Snapchat ad account" },
  spotify: { label: "Spotify", domain: "spotify.com", kind: "Spotify account (library + listening)" },
  slack: { label: "Slack", domain: "slack.com", kind: "Slack workspace (public channel metadata)" },
};

export function isSocialProduct(value: string | null | undefined): value is SocialProduct {
  return (
    value === "instagram" ||
    value === "facebook" ||
    value === "tiktok" ||
    value === "tiktok_business" ||
    value === "x" ||
    value === "youtube" ||
    value === "linkedin" ||
    value === "linkedin_page" ||
    value === "pinterest" ||
    value === "threads" ||
    value === "snapchat_public_profile" ||
    value === "snapchat_ads" ||
    value === "spotify" ||
    value === "slack"
  );
}

async function currentWorkspaceId(signal?: AbortSignal): Promise<string> {
  let id = workspaceService.getId();
  if (!id) {
    try {
      await workspaceService.initialize(signal);
    } catch (cause) {
      if (signal?.aborted) throw cause;
    }
    id = workspaceService.getId();
  }
  if (!id) throw new Error("Select a workspace before connecting an account.");
  return id;
}

/** Starts a provider authorization flow; returns the URL the browser must open. */
export async function startSocialAuthorization(
  product: SocialProduct,
  options: {
    includeRevenue?: boolean;
    includeAds?: boolean;
    includeActivity?: boolean;
    selectAccounts?: boolean;
  } = {},
  signal?: AbortSignal,
): Promise<string> {
  const workspaceId = await currentWorkspaceId(signal);
  const result = await apiRequest<{ url: string; product: SocialProduct; scopes: string[] }>(
    `workspaces/${workspaceId}/integrations/authorize`,
    {
      method: "POST",
      signal,
      body: {
        product,
        ...(options.includeRevenue ? { includeRevenue: true } : {}),
        ...(options.includeAds ? { includeAds: true } : {}),
        ...(options.includeActivity ? { includeActivity: true } : {}),
        ...(options.selectAccounts ? { selectAccounts: true } : {}),
      },
    },
  );
  return result.url;
}

export async function listSocialConnections(signal?: AbortSignal): Promise<{
  accounts: SocialAccountSummary[];
  available: SocialAvailableProduct[];
  usage: SocialConnectionUsage;
  permissions: string[];
}> {
  const workspaceId = await currentWorkspaceId(signal);
  return apiRequest(`workspaces/${workspaceId}/integrations`, { signal });
}

/** Pending discovery produced by the OAuth callback, with safe account metadata only. */
export async function getSocialSelection(selectionId: string, signal?: AbortSignal): Promise<SocialSelection> {
  const workspaceId = await currentWorkspaceId(signal);
  return apiRequest(`workspaces/${workspaceId}/integrations/selections/${selectionId}`, { signal });
}

export async function connectSocialSelection(
  selectionId: string,
  providerAccountIds: string[],
  signal?: AbortSignal,
): Promise<{
  id: string;
  status: string;
  providerAccountIds: string[];
  created: number;
  reactivated: number;
  updated: number;
  accounts: SocialAccountSummary[];
}> {
  const workspaceId = await currentWorkspaceId(signal);
  return apiRequest(`workspaces/${workspaceId}/integrations/selections/${selectionId}/connect`, {
    method: "POST",
    signal,
    body: { providerAccountIds },
  });
}

export async function cancelSocialSelection(selectionId: string, signal?: AbortSignal): Promise<{ id: string; status: string }> {
  const workspaceId = await currentWorkspaceId(signal);
  return apiRequest(`workspaces/${workspaceId}/integrations/selections/${selectionId}/cancel`, { method: "POST", signal });
}

export async function getSocialAccount(accountId: string, signal?: AbortSignal): Promise<SocialAccountDetail> {
  const workspaceId = await currentWorkspaceId(signal);
  return apiRequest(`workspaces/${workspaceId}/integrations/${accountId}`, { signal });
}

export async function renameSocialConnection(
  accountId: string,
  displayName: string,
  signal?: AbortSignal,
): Promise<SocialAccountSummary> {
  const workspaceId = await currentWorkspaceId(signal);
  return apiRequest(`workspaces/${workspaceId}/integrations/${accountId}`, {
    method: "PATCH",
    signal,
    body: { displayName },
  });
}

export async function refreshSocialConnection(accountId: string, signal?: AbortSignal): Promise<{
  id: string;
  status: string;
  tokenRotated: boolean;
  credentialsExpiresAt: string | null;
  message: string;
}> {
  const workspaceId = await currentWorkspaceId(signal);
  return apiRequest(`workspaces/${workspaceId}/integrations/${accountId}/refresh`, { method: "POST", signal });
}

/** Starts the provider dialog again for the SAME account; returns its URL. */
export async function reconnectSocialConnection(accountId: string, signal?: AbortSignal): Promise<string> {
  const workspaceId = await currentWorkspaceId(signal);
  const result = await apiRequest<{ url: string }>(
    `workspaces/${workspaceId}/integrations/${accountId}/reconnect`,
    { method: "POST", signal },
  );
  return result.url;
}

export interface SocialInsightMetric {
  key: string;
  value: number;
  dimensions?: Record<string, string | number>;
}

export interface SocialInsights {
  metrics: SocialInsightMetric[];
  unsupported: Array<{ key: string; reason: string }>;
  range: { since: string; until: string };
  /**
   * Provider content retrieved alongside the sync (Spotify playlists/top
   * items, Slack public channel names). Presentation-only; never persisted.
   */
  details?: Array<{ label: string; items: string[] }>;
}

/** Fetches a fresh, provider-backed snapshot for one connected account. */
export async function syncSocialInsights(
  accountId: string,
  since: string,
  until: string,
  signal?: AbortSignal,
): Promise<SocialInsights> {
  const workspaceId = await currentWorkspaceId(signal);
  const query = new URLSearchParams({ since, until });
  return apiRequest(
    `workspaces/${workspaceId}/integrations/${accountId}/insights?${query.toString()}`,
    { signal },
  );
}

export async function disconnectSocialConnection(accountId: string, signal?: AbortSignal): Promise<{
  id: string;
  status: string;
  revocation: "revoked" | "unsupported" | "failed";
  canceledSyncJobs: number;
  preservedSnapshots: number;
}> {
  const workspaceId = await currentWorkspaceId(signal);
  return apiRequest(`workspaces/${workspaceId}/integrations/${accountId}/disconnect`, { method: "POST", signal });
}

/** Query keys the callback routes append to /connection; cleared after reading. */
export const OAUTH_BANNER_PARAMS = ["socialOAuth", "product", "code", "selection"] as const;

/** Friendly copy for the `?socialOAuth=` codes the callback routes redirect with. */
export function oauthBanner(params: URLSearchParams): { tone: "success" | "error"; message: string } | null {
  const status = params.get("socialOAuth");
  if (!status) return null;
  const rawProduct = params.get("product");
  const label = isSocialProduct(rawProduct) ? PRODUCT_META[rawProduct].label : "The provider";

  if (status === "connected") {
    return { tone: "success", message: `${label} connected. Your accounts are now being synced.` };
  }
  if (status === "reconnected") {
    return { tone: "success", message: `${label} reconnected with fresh credentials.` };
  }
  if (status === "select") {
    return { tone: "success", message: `${label} authorization complete. Choose which accounts to connect.` };
  }
  if (status === "denied") {
    return { tone: "error", message: "Authorization was cancelled — nothing was connected." };
  }
  switch (params.get("code")) {
    case "STATE_INVALID":
      return { tone: "error", message: "The sign-in link expired or was invalid. Please start the connection again." };
    case "NOT_CONFIGURED":
      return { tone: "error", message: `${label} login is not configured on this server yet.` };
    case "SCOPE_NOT_APPROVED":
      return {
        tone: "error",
        message: `${label} rejected one of the requested permissions. Confirm the API product is approved for this app, then try again.`,
      };
    case "NO_ACCOUNTS":
      return { tone: "error", message: `No eligible accounts were found for this ${label} login.` };
    case "UNSUPPORTED_ACCOUNT":
      return { tone: "error", message: "This account type cannot be connected — no analytics are available for it." };
    case "ACCESS_DENIED":
      return { tone: "error", message: "Authorization was cancelled — nothing was connected." };
    case "AUTH_EXPIRED":
      return { tone: "error", message: "The authorization link expired or was already used. Please start the connection again." };
    case "REVOKED_PERMISSION":
      return { tone: "error", message: `${label} revoked access. Please reconnect the account.` };
    case "UPSTREAM_ERROR":
      return { tone: "error", message: `${label} did not complete the authorization. Please try again.` };
    default:
      return { tone: "error", message: "The connection could not be completed. Please try again." };
  }
}
