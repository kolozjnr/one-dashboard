"use client";

import { useCallback, useEffect, useState } from "react";

import { AppLogo } from "@/components/app-logo";
import {
  OAUTH_BANNER_PARAMS,
  PRODUCT_META,
  cancelSocialSelection,
  connectSocialSelection,
  disconnectSocialConnection,
  getSocialAccount,
  getSocialSelection,
  listSocialConnections,
  oauthBanner,
  reconnectSocialConnection,
  refreshSocialConnection,
  renameSocialConnection,
  startSocialAuthorization,
  syncSocialInsights,
  type SocialAccountDetail,
  type SocialAccountSummary,
  type SocialAvailableProduct,
  type SocialConnectionUsage,
  type SocialProduct,
  type SocialSelection,
} from "@/lib/integrations/social";

/**
 * Connected external accounts (Instagram, Facebook, TikTok, TikTok for
 * Business, X, YouTube, LinkedIn, Pinterest, Threads, Snapchat Public Profile,
 * Snapchat Ads, Spotify and Slack) on the Connections page.
 *
 * Lifecycle surfaced here: authorize → discover → select → store → rename →
 * refresh credentials → reconnect an expired grant → sync → inspect details →
 * disconnect. Every action calls the workspace-scoped API; tokens never reach
 * the browser, and the subscription's connected-account limit is enforced by
 * the backend (the remaining count here is only a hint).
 */
export function SocialConnections() {
  const [accounts, setAccounts] = useState<SocialAccountSummary[]>([]);
  const [available, setAvailable] = useState<SocialAvailableProduct[]>([]);
  const [usage, setUsage] = useState<SocialConnectionUsage | null>(null);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const [banner, setBanner] = useState<{ tone: "success" | "error"; message: string } | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [connectingProduct, setConnectingProduct] = useState<SocialAvailableProduct["product"] | null>(null);
  /** YouTube only: explicitly opt into the monetary analytics scope. */
  const [includeRevenue, setIncludeRevenue] = useState(false);
  /** Pinterest only: explicitly opt into paid ads reporting (ads:read). */
  const [includePinterestAds, setIncludePinterestAds] = useState(false);
  /** Slack only: explicitly opt into public-channel activity counts. */
  const [includeSlackActivity, setIncludeSlackActivity] = useState(false);

  /** Pending discovery returned by the OAuth callback (?selection=…). */
  const [selection, setSelection] = useState<SocialSelection | null>(null);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [selectionBusy, setSelectionBusy] = useState(false);

  /** Expanded detail row and its on-demand payload. */
  const [openDetailId, setOpenDetailId] = useState<string | null>(null);
  const [details, setDetails] = useState<Record<string, SocialAccountDetail | undefined>>({});
  const [detailBusyId, setDetailBusyId] = useState<string | null>(null);

  /** Inline rename. */
  const [renamingId, setRenamingId] = useState<string | null>(null);
  const [renameValue, setRenameValue] = useState("");

  const refresh = useCallback(async () => {
    try {
      const data = await listSocialConnections();
      setAccounts(data.accounts);
      setAvailable(data.available);
      setUsage(data.usage);
      setPermissions(data.permissions);
      setError(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Connections could not be loaded.");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // The `?socialOAuth=` outcome only exists after a full-page redirect from
    // a provider, so it cannot be read during render without mismatching the
    // server HTML — the mount effect is the correct place (same reasoning as
    // the login flash in app/(auth)/login). One extra render is intentional.
    const params = new URLSearchParams(window.location.search);
    const outcome = oauthBanner(params);
    const pendingSelection = params.get("selection");
    if (outcome) {
      // eslint-disable-next-line react-hooks/set-state-in-effect
      setBanner(outcome);
    }
    for (const key of OAUTH_BANNER_PARAMS) params.delete(key);
    const query = params.toString();
    window.history.replaceState(null, "", `${window.location.pathname}${query ? `?${query}` : ""}`);

    if (pendingSelection) {
      void getSocialSelection(pendingSelection)
        .then((pending) => {
          setSelection(pending);
          setSelectedIds(pending.accounts.filter((account) => !account.alreadyConnected).map((account) => account.providerAccountId));
        })
        .catch((err: unknown) => {
          setError(err instanceof Error ? err.message : "The account selection could not be loaded.");
        });
    }
    void refresh();
  }, [refresh]);

  const can = useCallback(
    (permission: string) => permissions.length === 0 || permissions.includes(permission),
    [permissions],
  );

  const handleConnect = async (product: SocialAvailableProduct["product"]) => {
    setError(null);
    setConnectingProduct(product);
    try {
      const url = await startSocialAuthorization(product, {
        includeRevenue: product === "youtube" && includeRevenue,
        includeAds: product === "pinterest" && includePinterestAds,
        includeActivity: product === "slack" && includeSlackActivity,
        // Always choose accounts explicitly: a Facebook login can discover
        // several Pages, and each one consumes a connected-account seat.
        selectAccounts: true,
      });
      window.location.assign(url);
    } catch (err) {
      setConnectingProduct(null);
      setError(err instanceof Error ? err.message : "The connection could not be started.");
    }
  };

  const handleDisconnect = async (account: SocialAccountSummary) => {
    setBusyId(account.id);
    try {
      const result = await disconnectSocialConnection(account.id);
      setAccounts((current) => current.filter((item) => item.id !== account.id));
      setDetails((current) => {
        const next = { ...current };
        delete next[account.id];
        return next;
      });
      setBanner({
        tone: "success",
        message:
          `${account.displayName} disconnected — credentials were deleted` +
          (result.revocation === "revoked"
            ? " and provider access was revoked"
            : result.revocation === "unsupported"
              ? " (the provider has no revocation endpoint)"
              : result.revocation === "failed"
                ? "; provider revocation failed but local credentials were deleted"
                : "") +
          `; ${result.preservedSnapshots} historical snapshot(s) were preserved.`,
      });
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The account could not be disconnected.");
    } finally {
      setBusyId(null);
    }
  };

  const handleRefreshConnection = async (account: SocialAccountSummary) => {
    setBusyId(account.id);
    try {
      const result = await refreshSocialConnection(account.id);
      setBanner({ tone: "success", message: `${account.displayName}: ${result.message}` });
      await refresh();
      if (openDetailId === account.id) await loadDetail(account.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The connection could not be refreshed.");
      await refresh();
    } finally {
      setBusyId(null);
    }
  };

  const handleReconnect = async (account: SocialAccountSummary) => {
    setBusyId(account.id);
    try {
      const url = await reconnectSocialConnection(account.id);
      window.location.assign(url);
    } catch (err) {
      setBusyId(null);
      setError(err instanceof Error ? err.message : "The reconnect flow could not be started.");
    }
  };

  const loadDetail = async (accountId: string) => {
    setDetailBusyId(accountId);
    try {
      const detail = await getSocialAccount(accountId);
      setDetails((current) => ({ ...current, [accountId]: detail }));
      setOpenDetailId(accountId);
    } catch (err) {
      setError(err instanceof Error ? err.message : "Account details could not be loaded.");
    } finally {
      setDetailBusyId(null);
    }
  };

  const handleToggleDetail = async (account: SocialAccountSummary) => {
    if (openDetailId === account.id) {
      setOpenDetailId(null);
      return;
    }
    await loadDetail(account.id);
  };

  const handleSync = async (account: SocialAccountSummary) => {
    setBusyId(account.id);
    try {
      const until = new Date();
      const since = new Date(until.getTime() - 30 * 86_400_000);
      const result = await syncSocialInsights(account.id, since.toISOString(), until.toISOString());
      setBanner({
        tone: "success",
        message: `Synced ${result.metrics.length} metric(s) for ${account.displayName}${
          result.unsupported.length ? ` (${result.unsupported.length} not supported)` : ""
        }.`,
      });
      await refresh();
      if (openDetailId === account.id) await loadDetail(account.id);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The account could not be synchronized.");
      await refresh();
    } finally {
      setBusyId(null);
    }
  };

  const beginRename = (account: SocialAccountSummary) => {
    setRenamingId(account.id);
    setRenameValue(account.displayName);
  };

  const saveRename = async (account: SocialAccountSummary) => {
    const label = renameValue.trim();
    if (!label || label === account.displayName) {
      setRenamingId(null);
      return;
    }
    setBusyId(account.id);
    try {
      const updated = await renameSocialConnection(account.id, label);
      setAccounts((current) => current.map((item) => (item.id === account.id ? updated : item)));
      setBanner({ tone: "success", message: `Display label saved as “${updated.displayName}”.` });
      setRenamingId(null);
    } catch (err) {
      setError(err instanceof Error ? err.message : "The display label could not be saved.");
    } finally {
      setBusyId(null);
    }
  };

  const toggleSelection = (providerAccountId: string) => {
    setSelectedIds((current) =>
      current.includes(providerAccountId)
        ? current.filter((id) => id !== providerAccountId)
        : [...current, providerAccountId],
    );
  };

  const confirmSelection = async () => {
    if (!selection || selectedIds.length === 0) return;
    setSelectionBusy(true);
    try {
      const result = await connectSocialSelection(selection.id, selectedIds);
      const added = result.created + result.reactivated;
      setBanner({
        tone: "success",
        message:
          added > 0
            ? `${added} account(s) connected. ${result.updated} existing connection(s) refreshed.`
            : `${result.updated} existing connection(s) refreshed.`,
      });
      setSelection(null);
      setSelectedIds([]);
      await refresh();
    } catch (err) {
      setError(err instanceof Error ? err.message : "The selected accounts could not be connected.");
    } finally {
      setSelectionBusy(false);
    }
  };

  const cancelSelection = async () => {
    if (!selection) return;
    setSelectionBusy(true);
    try {
      await cancelSocialSelection(selection.id);
      setSelection(null);
      setSelectedIds([]);
      setBanner({ tone: "success", message: "Account selection cancelled — no credentials were stored." });
    } catch (err) {
      setError(err instanceof Error ? err.message : "The selection could not be cancelled.");
    } finally {
      setSelectionBusy(false);
    }
  };

  const selectionAtLimit = selection ? !selection.usage.canConnect : false;
  const atLimit = usage ? usage.remaining === 0 : false;

  return (
    <section className="mt-6" aria-label="Connected integrations">
      <div className="flex flex-wrap items-center justify-between gap-2 mb-3">
        <h2 className="text-sm font-semibold text-ink">Connected accounts</h2>
        <span className="text-xs text-faint">
          Instagram, Facebook, TikTok, X, YouTube, LinkedIn, Pinterest, Threads, Snapchat, Spotify &amp; Slack
        </span>
      </div>

      {usage && (
        <p className="mb-3 text-xs text-faint">
          {usage.used} of {usage.limit > 0 ? usage.limit : "unlimited"} connected account
          {usage.limit === 1 ? "" : "s"} used on the {usage.plan} plan
          {usage.remaining !== null ? ` · ${usage.remaining} remaining` : ""}.
        </p>
      )}

      {banner && (
        <p
          role="status"
          className={`mb-3 rounded-lg border px-3 py-2 text-sm ${
            banner.tone === "success"
              ? "border-green-300 bg-green-50 text-green-700"
              : "border-red-300 bg-red-50 text-red-700"
          }`}
        >
          {banner.message}
        </p>
      )}
      {error && (
        <p role="alert" className="mb-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700">
          {error}
        </p>
      )}

      {selection && (
        <SelectionPanel
          selection={selection}
          selectedIds={selectedIds}
          busy={selectionBusy}
          atLimit={selectionAtLimit}
          onToggle={toggleSelection}
          onConfirm={() => void confirmSelection()}
          onCancel={() => void cancelSelection()}
        />
      )}

      {loading ? (
        <p className="py-6 text-center text-sm text-faint">Loading connections…</p>
      ) : accounts.length === 0 ? (
        <p className="py-6 text-center text-sm text-faint">
          No accounts connected yet. Use a platform&rsquo;s Connect action to authorize it.
        </p>
      ) : (
        <ul className="space-y-3">
          {accounts.map((account) => {
            const meta = PRODUCT_META[account.product] ?? { label: account.product, domain: "", kind: account.product };
            const busy = busyId === account.id;
            const detail = details[account.id];
            return (
              <li key={account.id} className="rounded-lg border border-line bg-surface p-4">
                <div className="flex items-start justify-between gap-3">
                  <div className="flex items-start gap-3 min-w-0">
                    <AppLogo name={meta.label} domain={meta.domain} className="h-7 w-7 shrink-0" />
                    <div className="min-w-0">
                      {renamingId === account.id ? (
                        <div className="flex flex-wrap items-center gap-2">
                          <input
                            value={renameValue}
                            maxLength={180}
                            onChange={(event) => setRenameValue(event.target.value)}
                            onKeyDown={(event) => {
                              if (event.key === "Enter") void saveRename(account);
                              if (event.key === "Escape") setRenamingId(null);
                            }}
                            aria-label="Account display label"
                            className="rounded-lg border border-line bg-surface px-2 py-1 text-sm text-ink"
                          />
                          <button
                            type="button"
                            onClick={() => void saveRename(account)}
                            disabled={busy}
                            className="rounded-lg border border-line px-2 py-1 text-xs font-medium text-muted hover:bg-sunken disabled:opacity-50"
                          >
                            Save
                          </button>
                          <button
                            type="button"
                            onClick={() => setRenamingId(null)}
                            className="rounded-lg border border-line px-2 py-1 text-xs text-muted hover:bg-sunken"
                          >
                            Cancel
                          </button>
                        </div>
                      ) : (
                        <p className="text-sm font-semibold text-ink truncate">
                          {account.displayName}
                          {account.username ? (
                            <span className="ml-2 font-normal text-faint">@{account.username}</span>
                          ) : null}
                          {account.linkedInstagram?.username ? (
                            <span className="ml-2 font-normal text-faint">· IG {account.linkedInstagram.username}</span>
                          ) : null}
                        </p>
                      )}
                      <p className="text-xs text-faint mt-0.5">
                        {meta.kind}
                        {account.accountType ? ` · ${account.accountType}` : ""}
                        {` · ${account.lastSyncedAt ? `synced ${formatDate(account.lastSyncedAt)}` : "not synced yet"}`}
                      </p>
                      <div className="flex flex-wrap gap-1.5 mt-2">
                        <StatusBadge status={account.status} />
                        <SyncBadge sync={account.sync} />
                        {account.scopes.slice(0, 6).map((scope) => (
                          <span
                            key={scope}
                            className="rounded-full bg-sunken border border-line px-2 py-0.5 text-[11px] text-muted"
                            title="Granted permission"
                          >
                            {scope}
                          </span>
                        ))}
                        {account.scopes.length > 6 && (
                          <span className="rounded-full bg-sunken border border-line px-2 py-0.5 text-[11px] text-muted">
                            +{account.scopes.length - 6} scopes
                          </span>
                        )}
                      </div>
                      {account.sync.lastError ? (
                        <p className="mt-2 text-xs text-red-700">Last sync error: {account.sync.lastError}</p>
                      ) : null}
                    </div>
                  </div>
                  <div className="flex shrink-0 flex-wrap justify-end gap-2">
                    <button
                      type="button"
                      onClick={() => void handleToggleDetail(account)}
                      disabled={detailBusyId === account.id}
                      className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-muted hover:bg-sunken transition-colors disabled:opacity-50"
                    >
                      {detailBusyId === account.id ? "Loading…" : openDetailId === account.id ? "Hide details" : "Details"}
                    </button>
                    {can("integrations.manage") && renamingId !== account.id && (
                      <button
                        type="button"
                        onClick={() => beginRename(account)}
                        className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-muted hover:bg-sunken transition-colors"
                      >
                        Rename
                      </button>
                    )}
                    {account.status === "NEEDS_REAUTH" ? (
                      <button
                        type="button"
                        onClick={() => void handleReconnect(account)}
                        disabled={busy || !can("integrations.connect")}
                        className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-medium text-amber-700 hover:bg-amber-100 transition-colors disabled:opacity-50"
                      >
                        {busy ? "Starting…" : "Reconnect"}
                      </button>
                    ) : (
                      <button
                        type="button"
                        onClick={() => void handleRefreshConnection(account)}
                        disabled={busy || !can("integrations.connect")}
                        className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-muted hover:bg-sunken transition-colors disabled:opacity-50"
                      >
                        {busy ? "Refreshing…" : "Refresh connection"}
                      </button>
                    )}
                    <button
                      type="button"
                      onClick={() => void handleSync(account)}
                      disabled={busy || !can("analytics.view")}
                      className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-muted hover:bg-sunken transition-colors disabled:opacity-50"
                    >
                      {busy ? "Working…" : "Sync now"}
                    </button>
                    <button
                      type="button"
                      onClick={() => void handleDisconnect(account)}
                      disabled={busy || !can("integrations.disconnect")}
                      className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-muted hover:bg-sunken transition-colors disabled:opacity-50"
                    >
                      {busy ? "Working…" : "Disconnect"}
                    </button>
                  </div>
                </div>

                {openDetailId === account.id && detail && (
                  <AccountDetails detail={detail} />
                )}
              </li>
            );
          })}
        </ul>
      )}

      {available.some((product) => product.product === "youtube") && (
        <label className="mt-4 flex items-start gap-2 rounded-lg border border-line bg-sunken px-3 py-2 text-xs text-muted">
          <input
            type="checkbox"
            checked={includeRevenue}
            onChange={(event) => setIncludeRevenue(event.target.checked)}
            className="mt-0.5"
          />
          <span>
            Include YouTube revenue analytics. This adds the monetary analytics scope and only returns data when
            the Google account is eligible to see it.
          </span>
        </label>
      )}

      {available.some((product) => product.product === "pinterest") && (
        <label className="mt-4 flex items-start gap-2 rounded-lg border border-line bg-sunken px-3 py-2 text-xs text-muted">
          <input
            type="checkbox"
            checked={includePinterestAds}
            onChange={(event) => setIncludePinterestAds(event.target.checked)}
            className="mt-0.5"
          />
          <span>
            Include Pinterest paid ads reporting. This adds the <code className="font-mono">ads:read</code> scope and
            discovers your ad accounts. Leave it off for organic analytics only.
          </span>
        </label>
      )}

      {available.some((product) => product.product === "slack") && (
        <label className="mt-4 flex items-start gap-2 rounded-lg border border-line bg-sunken px-3 py-2 text-xs text-muted">
          <input
            type="checkbox"
            checked={includeSlackActivity}
            onChange={(event) => setIncludeSlackActivity(event.target.checked)}
            className="mt-0.5"
          />
          <span>
            Include Slack public-channel activity counts. This adds the{" "}
            <code className="font-mono">channels:history</code> scope. Only public channels you are a member of are
            sampled, and only message counts are kept — never message text, private channels or DMs.
          </span>
        </label>
      )}

      {available.length > 0 && (
        <div className="mt-4 flex flex-wrap items-center gap-2">
          {atLimit && (
            <p className="w-full rounded-lg border border-amber-300 bg-amber-50 px-3 py-2 text-xs text-amber-700">
              Your plan&rsquo;s connected-account limit is reached. Disconnect an account or upgrade the plan to
              connect another one.
            </p>
          )}
          {available.map((product) => {
            const alreadyConnected = accounts.some((account) => account.product === product.product);
            return (
              <button
                key={product.product}
                type="button"
                onClick={() => void handleConnect(product.product)}
                disabled={!product.configured || connectingProduct !== null || atLimit || !can("integrations.connect")}
                title={
                  (product.configured
                    ? `Request: ${product.scopes.length ? product.scopes.join(", ") : "account authorization"}` +
                      (product.product === "tiktok_business"
                        ? " (advertiser analytics — separate app and review)"
                        : product.product === "tiktok"
                          ? " (profile and videos only — no business analytics)"
                          : "")
                    : `${product.label} login is not configured on this server`) +
                  `\nCallback URI to register with ${product.label}, exactly: ${product.redirectUri}`
                }
                className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium text-muted hover:bg-sunken transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              >
                {connectingProduct === product.product
                  ? "Connecting…"
                  : alreadyConnected
                    ? `Connect another ${product.label}`
                    : `Connect ${product.label}`}
              </button>
            );
          })}
        </div>
      )}
    </section>
  );
}

function SelectionPanel({
  selection,
  selectedIds,
  busy,
  atLimit,
  onToggle,
  onConfirm,
  onCancel,
}: {
  selection: SocialSelection;
  selectedIds: string[];
  busy: boolean;
  atLimit: boolean;
  onToggle: (providerAccountId: string) => void;
  onConfirm: () => void;
  onCancel: () => void;
}) {
  const meta = PRODUCT_META[selection.product] ?? { label: selection.product, domain: "", kind: selection.product };
  return (
    <div className="mb-4 rounded-lg border border-line bg-surface p-4">
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <p className="text-sm font-semibold text-ink">Choose {meta.label} accounts to connect</p>
          <p className="mt-0.5 text-xs text-faint">
            {selection.accounts.length} account(s) discovered · {selection.usage.used} of{" "}
            {selection.usage.limit > 0 ? selection.usage.limit : "unlimited"} seats used · selection expires{" "}
            {formatDate(selection.expiresAt)}
          </p>
        </div>
        <button
          type="button"
          onClick={onCancel}
          disabled={busy}
          className="rounded-lg border border-line px-3 py-1.5 text-xs text-muted hover:bg-sunken disabled:opacity-50"
        >
          Cancel
        </button>
      </div>

      <ul className="mt-3 space-y-2">
        {selection.accounts.map((account) => {
          const checked = selectedIds.includes(account.providerAccountId);
          return (
            <li key={account.providerAccountId}>
              <label className="flex items-start gap-2 rounded-lg border border-line bg-sunken px-3 py-2 text-xs text-muted">
                <input
                  type="checkbox"
                  checked={checked}
                  onChange={() => onToggle(account.providerAccountId)}
                  className="mt-0.5"
                />
                <span className="min-w-0">
                  <span className="block text-sm font-medium text-ink truncate">
                    {account.displayName}
                    {account.username ? <span className="ml-1 font-normal text-faint">@{account.username}</span> : null}
                  </span>
                  <span className="block">
                    {account.accountType ?? "Account"}
                    {account.alreadyConnected ? " · already connected (refreshes credentials)" : ""}
                  </span>
                </span>
              </label>
            </li>
          );
        })}
      </ul>

      {atLimit && (
        <p className="mt-3 rounded-lg border border-red-300 bg-red-50 px-3 py-2 text-xs text-red-700">
          Selecting these accounts would exceed your plan&rsquo;s connected-account limit. Disconnect an account or
          upgrade before connecting them.
        </p>
      )}

      <div className="mt-3 flex items-center gap-2">
        <button
          type="button"
          onClick={onConfirm}
          disabled={busy || selectedIds.length === 0 || atLimit}
          className="rounded-lg border border-line bg-ink px-3 py-1.5 text-xs font-medium text-surface hover:opacity-90 disabled:opacity-50"
        >
          {busy ? "Connecting…" : `Connect ${selectedIds.length} account(s)`}
        </button>
        <span className="text-xs text-faint">{selection.scopes.length} granted scope(s)</span>
      </div>
    </div>
  );
}

function AccountDetails({ detail }: { detail: SocialAccountDetail }) {
  return (
    <div className="mt-3 rounded-lg border border-line bg-sunken p-3 text-xs text-muted">
      <div className="grid gap-3 sm:grid-cols-2">
        <div>
          <p className="font-semibold text-ink">Connection</p>
          <dl className="mt-1 space-y-0.5">
            <DetailRow label="Provider account" value={detail.providerAccountId} />
            <DetailRow label="Account type" value={detail.accountType ?? "—"} />
            <DetailRow label="Connected" value={formatDate(detail.connectedAt)} />
            <DetailRow label="Token expires" value={formatDate(detail.tokenExpiresAt)} />
            <DetailRow label="Updated" value={formatDate(detail.updatedAt)} />
            <DetailRow label="Sync enabled" value={detail.sync.enabled ? "Yes" : "No"} />
            <DetailRow label="Sync status" value={detail.sync.status ?? "Never synced"} />
            <DetailRow label="Last synced" value={formatDate(detail.sync.lastSyncedAt)} />
          </dl>
        </div>
        <div>
          <p className="font-semibold text-ink">Granted scopes</p>
          <p className="mt-1 break-words">
            {detail.scopes.length ? detail.scopes.join(", ") : "No scopes recorded"}
          </p>
          <p className="mt-3 font-semibold text-ink">Available metrics</p>
          {detail.metrics.length ? (
            <ul className="mt-1 space-y-0.5">
              {detail.metrics.map((metric) => (
                <li key={metric.key}>
                  <span className="font-mono">{metric.key}</span> — {metric.name}
                  {metric.unit ? ` (${metric.unit})` : ""}
                </li>
              ))}
            </ul>
          ) : (
            <p className="mt-1">Metrics appear after the first successful sync.</p>
          )}
        </div>
      </div>

      <p className="mt-3 font-semibold text-ink">Recent synchronization jobs</p>
      {detail.recentJobs.length ? (
        <ul className="mt-1 space-y-1">
          {detail.recentJobs.map((job) => (
            <li key={job.id} className="flex flex-wrap gap-x-2">
              <span className="font-mono">{job.jobType}</span>
              <span>{job.status}</span>
              <span className="text-faint">{formatDate(job.startedAt ?? job.scheduledAt)}</span>
              {job.safeError ? <span className="text-red-700">{job.safeError}</span> : null}
            </li>
          ))}
        </ul>
      ) : (
        <p className="mt-1">No sync jobs have run for this account yet.</p>
      )}
    </div>
  );
}

function DetailRow({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex gap-2">
      <dt className="shrink-0 text-faint">{label}:</dt>
      <dd className="min-w-0 break-words text-ink">{value}</dd>
    </div>
  );
}

function StatusBadge({ status }: { status: string }) {
  const tone =
    status === "CONNECTED"
      ? "border-green-300 bg-green-50 text-green-700"
      : status === "NEEDS_REAUTH"
        ? "border-amber-300 bg-amber-50 text-amber-700"
        : "border-line bg-sunken text-muted";
  const label =
    status === "CONNECTED" ? "Connected" : status === "NEEDS_REAUTH" ? "Reconnect required" : status.toLowerCase();
  return (
    <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${tone}`}>{label}</span>
  );
}

function SyncBadge({ sync }: { sync: SocialAccountSummary["sync"] }) {
  const status = !sync.enabled ? "STOPPED" : sync.status;
  const tone =
    status === "SUCCEEDED"
      ? "border-green-300 bg-green-50 text-green-700"
      : status === "FAILED"
        ? "border-red-300 bg-red-50 text-red-700"
        : status === "RUNNING" || status === "QUEUED"
          ? "border-blue-300 bg-blue-50 text-blue-700"
          : "border-line bg-sunken text-muted";
  const label =
    status === "SUCCEEDED"
      ? "Sync healthy"
      : status === "FAILED"
        ? "Sync failed"
        : status === "RUNNING"
          ? "Syncing"
          : status === "QUEUED"
            ? "Sync queued"
            : status === "STOPPED"
              ? "Sync stopped"
              : "Never synced";
  return <span className={`rounded-full border px-2 py-0.5 text-[11px] font-medium ${tone}`}>{label}</span>;
}

function formatDate(value: string | null | undefined): string {
  return value ? new Date(value).toLocaleString() : "—";
}

/** Re-exported for pages that need the product union in props. */
export type { SocialProduct };
