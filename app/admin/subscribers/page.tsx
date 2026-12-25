"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { errorMessage, formatDate, formatDateTime, formatMoney, titleCase } from "@/lib/admin/display";

type WorkspaceStatus = "ACTIVE" | "SUSPENDED";

type SubscriberRow = {
  id: string;
  name: string;
  slug: string;
  status: WorkspaceStatus;
  ownerEmail: string;
  ownerName: string;
  createdAt: string;
  members: number;
  connectedAccounts: number;
  plan: string;
  planKey: string;
  cycle: string | null;
  subscriptionStatus: string;
};

type ListResult = {
  items: SubscriberRow[];
  total: number;
  page: number;
  limit: number;
};

type SubscriberDetail = {
  id: string;
  name: string;
  slug: string;
  status: WorkspaceStatus;
  createdAt: string;
  owner: { id: string; email: string; name: string | null };
  subscription: {
    id: string;
    status: string;
    interval: string;
    currentPeriodStart: string | null;
    currentPeriodEnd: string | null;
    cancelAtPeriodEnd: boolean;
    plan: { key: string; name: string; monthlyAmount: number; annualAmount: number | null; currency: string };
  } | null;
  usage: {
    status: string;
    plan: { key: string; name: string } | null;
    used: {
      members: number;
      pendingInvitations: number;
      connectedAccounts: number;
      websites: number;
      reportsThisMonth: number;
      aiRequestsThisMonth: number;
    };
  };
  members: { id: string; userId: string; email: string; name: string; status: string; roles: string[] }[];
  payments:
    | {
        id: string;
        reference: string;
        provider: string;
        amount: number;
        currency: string;
        status: string;
        planName: string;
        createdAt: string;
      }[]
    | null;
  paymentsRestricted: boolean;
  connectedAccounts: {
    id: string;
    displayName: string | null;
    username: string | null;
    accountType: string;
    status: string;
    lastSyncedAt: string | null;
    provider: { key: string; name: string };
  }[];
  activity: { id: string; actorId: string | null; action: string; targetType: string; targetId: string | null; createdAt: string }[];
};

type Panel = null | "rename" | "suspend" | "delete";

const statusBadge = (value: string) =>
  value === "ACTIVE"
    ? "bg-emerald-50 text-emerald-700"
    : value === "SUSPENDED"
      ? "bg-red-50 text-red-700"
      : "bg-sunken text-muted";

export default function Page() {
  const [result, setResult] = useState<ListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [workspaceStatus, setWorkspaceStatus] = useState("");
  const [subscriptionStatus, setSubscriptionStatus] = useState("");
  const [page, setPage] = useState(1);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SubscriberDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionKind, setActionKind] = useState<"rename" | "suspend" | "reactivate" | "delete" | null>(null);
  const [panel, setPanel] = useState<Panel>(null);
  const [nameInput, setNameInput] = useState("");
  const [reason, setReason] = useState("");
  const detailRequestRef = useRef(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ page: String(page), limit: "20" });
      if (appliedSearch.trim()) query.set("q", appliedSearch.trim());
      if (workspaceStatus) query.set("workspaceStatus", workspaceStatus);
      if (subscriptionStatus) query.set("status", subscriptionStatus);
      setResult(await apiRequest<ListResult>(`admin/subscribers?${query.toString()}`));
    } catch (cause) {
      setError(errorMessage(cause, "Could not load subscribers"));
    } finally {
      setLoading(false);
    }
  }, [appliedSearch, page, subscriptionStatus, workspaceStatus]);

  useEffect(() => {
    // Intentional request effect; load owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const refreshDetail = useCallback(async (id: string) => {
    const requestId = ++detailRequestRef.current;
    setDetailLoading(true);
    setDetailError("");
    try {
      const next = await apiRequest<SubscriberDetail>(`admin/subscribers/${id}`);
      if (requestId !== detailRequestRef.current) return;
      setDetail(next);
      setNameInput(next.name);
    } catch (cause) {
      if (requestId !== detailRequestRef.current) return;
      setDetailError(errorMessage(cause, "Could not load subscriber details"));
    } finally {
      if (requestId === detailRequestRef.current) setDetailLoading(false);
    }
  }, []);

  function closeDetail() {
    detailRequestRef.current += 1;
    setDetailId(null);
    setDetail(null);
    setDetailLoading(false);
    setDetailError("");
    setPanel(null);
    setReason("");
  }

  function openSubscriber(id: string) {
    setDetailId(id);
    setDetail(null);
    setPanel(null);
    setReason("");
    setDetailError("");
    setDetailLoading(true);
    void refreshDetail(id);
  }

  async function afterMutation(message: string, id: string) {
    setNotice(message);
    await load();
    await refreshDetail(id);
  }

  async function runAction(
    fn: () => Promise<unknown>,
    message: string,
    kind: NonNullable<typeof actionKind>,
  ) {
    if (!detail) return;
    setBusy(true);
    setActionKind(kind);
    setError("");
    setDetailError("");
    setNotice("");
    try {
      await fn();
      setPanel(null);
      if (kind === "delete") {
        closeDetail();
        setNotice(message);
        await load();
        return;
      }
      await afterMutation(message, detail.id);
    } catch (cause) {
      const text = errorMessage(cause, "Action failed");
      setDetailError(text);
      setError(text);
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  }

  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.limit)) : 1;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Subscribers</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Subscribers</h1>
          <p className="mt-1 text-sm text-muted">Inspect customer workspaces, subscription state and entitlement usage.</p>
        </div>
        <button
          onClick={() => void load()}
          disabled={loading}
          aria-busy={loading}
          className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
        >
          {loading ? <LoadingLabel>Refreshing subscribers</LoadingLabel> : "Refresh"}
        </button>
      </div>

      {notice && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}
      {error && !detailId && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void load()}
            disabled={loading}
            className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
          >
            {loading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
          </button>
        </div>
      )}

      <form
        onSubmit={(event) => {
          event.preventDefault();
          setPage(1);
          setAppliedSearch(searchInput);
        }}
        className="grid gap-3 rounded-2xl border border-line bg-surface p-4 sm:grid-cols-2 xl:grid-cols-[1fr_180px_190px_auto]"
      >
        <input
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder="Search workspace name, slug or owner email"
          className="min-w-0 rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm outline-none focus:border-brand"
        />
        <select
          value={workspaceStatus}
          onChange={(event) => {
            setWorkspaceStatus(event.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm outline-none focus:border-brand"
        >
          <option value="">Workspace: all</option>
          <option value="ACTIVE">Active</option>
          <option value="SUSPENDED">Suspended</option>
        </select>
        <select
          value={subscriptionStatus}
          onChange={(event) => {
            setSubscriptionStatus(event.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm outline-none focus:border-brand"
        >
          <option value="">Subscription: all</option>
          {["PENDING", "TRIALING", "ACTIVE", "PAST_DUE", "SUSPENDED", "CANCELED", "EXPIRED"].map((value) => (
            <option key={value} value={value}>
              {titleCase(value)}
            </option>
          ))}
        </select>
        <button type="submit" className="rounded-xl bg-brand px-5 py-2.5 text-sm font-medium text-white">
          Search
        </button>
      </form>

      <section className="overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-left text-xs">
            <thead className="border-b border-line bg-sunken text-[11px] font-medium uppercase tracking-wide text-faint">
              <tr>
                <th className="px-4 py-3">Workspace</th>
                <th className="px-4 py-3">Owner</th>
                <th className="px-4 py-3">Workspace status</th>
                <th className="px-4 py-3">Plan</th>
                <th className="px-4 py-3">Subscription</th>
                <th className="px-4 py-3">Members / accounts</th>
                <th className="px-4 py-3">Created</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {loading && !result && (
                <tr>
                  <td colSpan={8} className="p-4">
                    <LoadingBlock label="Loading subscribers" className="py-10" />
                  </td>
                </tr>
              )}
              {result?.items.length === 0 && (
                <tr>
                  <td colSpan={8} className="px-4 py-10 text-center text-sm text-muted">
                    No subscriber workspaces match these filters.
                  </td>
                </tr>
              )}
              {result?.items.map((item) => (
                <tr key={item.id} className="hover:bg-sunken/50">
                  <td className="px-4 py-3">
                    <div className="font-semibold">{item.name}</div>
                    <div className="mt-0.5 text-[11px] text-faint">{item.slug}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium">{item.ownerName}</div>
                    <div className="mt-0.5 text-[11px] text-muted">{item.ownerEmail}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex rounded-full px-2.5 py-1 font-medium ${statusBadge(item.status)}`}>
                      {titleCase(item.status)}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium">{item.plan}</div>
                    {item.cycle && <div className="mt-0.5 text-[11px] text-faint">{titleCase(item.cycle)}</div>}
                  </td>
                  <td className="px-4 py-3 text-muted">{titleCase(item.subscriptionStatus)}</td>
                  <td className="px-4 py-3 text-muted">
                    {item.members} / {item.connectedAccounts}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted">{formatDate(item.createdAt)}</td>
                  <td className="px-4 py-3 text-right">
                    <button
                      onClick={() => openSubscriber(item.id)}
                      className="rounded-lg border border-line px-3 py-1.5 text-[11px] font-medium hover:bg-sunken"
                    >
                      View
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-xs text-muted">
          <span>{result ? `${result.total} subscribers · Page ${result.page} of ${totalPages}` : "—"}</span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              disabled={page <= 1 || loading}
              className="rounded-lg border border-line px-3 py-1.5 disabled:opacity-40"
            >
              Previous
            </button>
            <button
              onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
              disabled={page >= totalPages || loading}
              className="rounded-lg border border-line px-3 py-1.5 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </section>

      {detailId && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8">
          <div className="w-full max-w-4xl rounded-2xl border border-line bg-surface shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-line p-5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-lg font-bold">{detail?.name ?? "Workspace details"}</h2>
                  {detail && (
                    <span className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-medium ${statusBadge(detail.status)}`}>
                      {titleCase(detail.status)}
                    </span>
                  )}
                </div>
                {detail ? (
                  <p className="mt-1 text-xs text-muted">
                    {detail.slug} · Owned by {detail.owner.name ?? detail.owner.email} ({detail.owner.email})
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-muted">Loading workspace record</p>
                )}
              </div>
              <button
                onClick={closeDetail}
                className="rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-sunken"
              >
                Close
              </button>
            </div>

            <div className="max-h-[72vh] space-y-5 overflow-y-auto p-5">
              {detailError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800"
                >
                  <span>{detailError}</span>
                  {!detail && detailId && (
                    <button
                      type="button"
                      onClick={() => void refreshDetail(detailId)}
                      disabled={detailLoading}
                      className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
                    >
                      {detailLoading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
                    </button>
                  )}
                </div>
              )}

              {detailLoading && !detail ? (
                <LoadingBlock label="Loading workspace details" className="py-10" />
              ) : detail ? (
                <>
              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => setPanel(panel === "rename" ? null : "rename")}
                  className="rounded-xl border border-line px-3 py-2 text-xs font-medium"
                >
                  Rename workspace
                </button>
                {detail.status === "ACTIVE" ? (
                  <button
                    onClick={() => setPanel(panel === "suspend" ? null : "suspend")}
                    className="rounded-xl border border-amber-200 px-3 py-2 text-xs font-medium text-amber-800"
                  >
                    Suspend workspace
                  </button>
                ) : (
                  <button
                    onClick={() =>
                      void runAction(
                        () => apiRequest(`admin/subscribers/${detail.id}/status`, { method: "PATCH", body: { status: "ACTIVE" } }),
                        "Workspace reactivated",
                        "reactivate",
                      )
                    }
                    disabled={busy}
                    aria-busy={actionKind === "reactivate"}
                    className="rounded-xl border border-emerald-200 px-3 py-2 text-xs font-medium text-emerald-700 disabled:opacity-50"
                  >
                    {actionKind === "reactivate" ? <LoadingLabel>Reactivating</LoadingLabel> : "Reactivate workspace"}
                  </button>
                )}
                <button
                  onClick={() => setPanel(panel === "delete" ? null : "delete")}
                  className="rounded-xl border border-red-200 px-3 py-2 text-xs font-medium text-red-700"
                >
                  Delete workspace
                </button>
              </div>

              {panel === "rename" && (
                <div className="flex flex-wrap items-end gap-3 rounded-xl border border-line bg-sunken p-4">
                  <label className="min-w-[220px] flex-1 text-xs">
                    <span className="mb-1 block font-medium text-muted">Workspace name</span>
                    <input
                      value={nameInput}
                      onChange={(event) => setNameInput(event.target.value)}
                      minLength={2}
                      maxLength={160}
                      className="w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand"
                    />
                  </label>
                  <button
                    onClick={() =>
                      void runAction(
                        () =>
                          apiRequest(`admin/subscribers/${detail.id}`, {
                            method: "PATCH",
                            body: { name: nameInput.trim() },
                          }),
                        "Workspace renamed",
                        "rename",
                      )
                    }
                    disabled={busy || nameInput.trim().length < 2}
                    aria-busy={actionKind === "rename"}
                    className="rounded-lg bg-brand px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
                  >
                    {actionKind === "rename" ? <LoadingLabel>Saving name</LoadingLabel> : "Save name"}
                  </button>
                </div>
              )}

              {panel === "suspend" && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
                  <h3 className="text-sm font-semibold text-amber-900">Suspend workspace access</h3>
                  <p className="mt-1 text-xs text-amber-800">
                    Members will be blocked by tenant access checks until the workspace is reactivated.
                  </p>
                  <textarea
                    value={reason}
                    onChange={(event) => setReason(event.target.value)}
                    rows={2}
                    maxLength={500}
                    placeholder="Optional reason recorded in the audit log"
                    className="mt-3 w-full rounded-xl border border-amber-200 bg-surface px-3 py-2 text-sm outline-none"
                  />
                  <div className="mt-3 flex justify-end gap-2">
                    <button onClick={() => setPanel(null)} className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs">
                      Cancel
                    </button>
                    <button
                      onClick={() =>
                        void runAction(
                          () =>
                            apiRequest(`admin/subscribers/${detail.id}/status`, {
                              method: "PATCH",
                              body: { status: "SUSPENDED", ...(reason.trim() ? { reason: reason.trim() } : {}) },
                            }),
                          "Workspace suspended",
                          "suspend",
                        )
                      }
                      disabled={busy}
                      aria-busy={actionKind === "suspend"}
                      className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                    >
                      {actionKind === "suspend" ? <LoadingLabel>Suspending</LoadingLabel> : "Confirm suspension"}
                    </button>
                  </div>
                </div>
              )}

              {panel === "delete" && (
                <div className="rounded-xl border border-red-200 bg-red-50/60 p-4">
                  <h3 className="text-sm font-semibold text-red-900">Delete this workspace</h3>
                  <p className="mt-1 text-xs text-red-800">
                    This soft-deletes the workspace from active admin views. Billing and audit records remain retained.
                  </p>
                  <div className="mt-3 flex justify-end gap-2">
                    <button onClick={() => setPanel(null)} className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs">
                      Cancel
                    </button>
                    <button
                      onClick={() =>
                        void runAction(
                          () => apiRequest(`admin/subscribers/${detail.id}`, { method: "DELETE" }),
                          "Workspace deleted",
                          "delete",
                        )
                      }
                      disabled={busy}
                      aria-busy={actionKind === "delete"}
                      className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                    >
                      {actionKind === "delete" ? <LoadingLabel>Deleting</LoadingLabel> : "Confirm delete"}
                    </button>
                  </div>
                </div>
              )}

                  {detailLoading && <LoadingLabel className="text-xs text-muted">Refreshing workspace details</LoadingLabel>}

                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {[
                      ["Workspace status", titleCase(detail.status)],
                      [
                        "Current plan",
                        detail.subscription
                          ? `${detail.subscription.plan.name} · ${titleCase(detail.subscription.interval)}`
                          : detail.usage.plan?.name ?? "Free",
                      ],
                      ["Subscription status", titleCase(detail.subscription?.status ?? detail.usage.status)],
                      ["Period ends", formatDate(detail.subscription?.currentPeriodEnd)],
                    ].map(([label, value]) => (
                      <div key={label} className="rounded-xl border border-line bg-sunken p-3">
                        <span className="block text-[10px] font-medium uppercase tracking-wide text-faint">{label}</span>
                        <strong className="mt-1 block text-sm">{value}</strong>
                      </div>
                    ))}
                  </div>

                  {detail.subscription && (
                    <div className="rounded-xl border border-line bg-sunken p-4 text-xs text-muted">
                      <span className="font-medium text-ink">{detail.subscription.plan.name}</span> costs{" "}
                      {formatMoney(detail.subscription.plan.monthlyAmount, detail.subscription.plan.currency)} monthly
                      {detail.subscription.plan.annualAmount !== null
                        ? ` or ${formatMoney(detail.subscription.plan.annualAmount, detail.subscription.plan.currency)} annually`
                        : ""}
                      {detail.subscription.cancelAtPeriodEnd ? " · cancellation scheduled at period end" : ""}.
                    </div>
                  )}

                  <div>
                    <h3 className="text-sm font-bold">Current usage</h3>
                    <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                      {[
                        ["Members", detail.usage.used.members],
                        ["Pending invites", detail.usage.used.pendingInvitations],
                        ["Connected accounts", detail.usage.used.connectedAccounts],
                        ["Websites", detail.usage.used.websites],
                        ["Reports / month", detail.usage.used.reportsThisMonth],
                        ["AI requests / month", detail.usage.used.aiRequestsThisMonth],
                      ].map(([label, value]) => (
                        <div key={String(label)} className="rounded-xl border border-line p-3">
                          <span className="block text-[10px] uppercase tracking-wide text-faint">{label}</span>
                          <strong className="mt-1 block text-lg">{value}</strong>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div>
                    <h3 className="text-sm font-bold">Members</h3>
                    <div className="mt-2 overflow-hidden rounded-xl border border-line">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-sunken text-[10px] uppercase tracking-wide text-faint">
                          <tr>
                            <th className="px-3 py-2">Member</th>
                            <th className="px-3 py-2">Status</th>
                            <th className="px-3 py-2">Roles</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line">
                          {detail.members.length === 0 && (
                            <tr>
                              <td colSpan={3} className="px-3 py-5 text-center text-muted">
                                No active members.
                              </td>
                            </tr>
                          )}
                          {detail.members.map((member) => (
                            <tr key={member.id}>
                              <td className="px-3 py-2.5">
                                <div className="font-medium">{member.name}</div>
                                <div className="text-[11px] text-muted">{member.email}</div>
                              </td>
                              <td className="px-3 py-2.5 text-muted">{titleCase(member.status)}</td>
                              <td className="px-3 py-2.5 text-muted">{member.roles.join(", ") || "—"}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div className="grid gap-4 lg:grid-cols-2">
                    <div>
                      <h3 className="text-sm font-bold">Connected accounts</h3>
                      <div className="mt-2 overflow-hidden rounded-xl border border-line">
                        <table className="w-full text-left text-xs">
                          <tbody className="divide-y divide-line">
                            {detail.connectedAccounts.length === 0 && (
                              <tr>
                                <td className="px-3 py-5 text-center text-muted">No connected accounts.</td>
                              </tr>
                            )}
                            {detail.connectedAccounts.map((account) => (
                              <tr key={account.id}>
                                <td className="px-3 py-2.5">
                                  <div className="font-medium">{account.displayName ?? account.username ?? account.id}</div>
                                  <div className="text-[11px] text-muted">
                                    {account.provider.name} · {titleCase(account.accountType)}
                                  </div>
                                </td>
                                <td className="px-3 py-2.5 text-right text-muted">
                                  {titleCase(account.status)}
                                  <div className="text-[10px] text-faint">{formatDateTime(account.lastSyncedAt)}</div>
                                </td>
                              </tr>
                            ))}
                          </tbody>
                        </table>
                      </div>
                    </div>

                    <div>
                      <h3 className="text-sm font-bold">Recent payments</h3>
                      {detail.paymentsRestricted || detail.payments === null ? (
                        <p className="mt-2 rounded-xl border border-line bg-sunken p-4 text-xs text-muted">
                          Payment history is hidden for your role. It requires the <code>admin.payments.view</code> permission.
                        </p>
                      ) : (
                        <div className="mt-2 overflow-hidden rounded-xl border border-line">
                          <table className="w-full text-left text-xs">
                            <tbody className="divide-y divide-line">
                              {detail.payments.length === 0 && (
                                <tr>
                                  <td className="px-3 py-5 text-center text-muted">No payments recorded.</td>
                                </tr>
                              )}
                              {detail.payments.map((payment) => (
                                <tr key={payment.id}>
                                  <td className="px-3 py-2.5">
                                    <div className="font-medium">{formatMoney(payment.amount, payment.currency)}</div>
                                    <div className="font-mono text-[10px] text-faint">{payment.reference}</div>
                                  </td>
                                  <td className="px-3 py-2.5 text-right text-muted">
                                    {titleCase(payment.status)}
                                    <div className="text-[10px] text-faint">{formatDate(payment.createdAt)}</div>
                                  </td>
                                </tr>
                              ))}
                            </tbody>
                          </table>
                        </div>
                      )}
                    </div>
                  </div>

                  <div>
                    <h3 className="text-sm font-bold">Recent activity</h3>
                    <div className="mt-2 divide-y divide-line rounded-xl border border-line">
                      {detail.activity.length === 0 && (
                        <p className="px-3 py-5 text-center text-xs text-muted">No workspace activity recorded.</p>
                      )}
                      {detail.activity.map((entry) => (
                        <div key={entry.id} className="flex items-start justify-between gap-3 px-3 py-2.5 text-xs">
                          <span className="font-medium">{entry.action.replace(/[._]/g, " ")}</span>
                          <time className="whitespace-nowrap text-[10px] text-faint">{formatDateTime(entry.createdAt)}</time>
                        </div>
                      ))}
                    </div>
                  </div>
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
