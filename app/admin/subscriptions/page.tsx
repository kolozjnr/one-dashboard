"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { errorMessage, formatDate, formatDateTime, formatMoney, titleCase } from "@/lib/admin/display";

type BillingInterval = "MONTHLY" | "YEARLY";

type PlanFeature = { key: string; label: string; value: string | null };

type Plan = {
  id: string;
  key: string;
  name: string;
  monthlyAmount: number;
  annualAmount: number | null;
  currency: string;
  interval: BillingInterval;
  isActive: boolean;
  features: PlanFeature[];
};

type SubscriptionRow = {
  id: string;
  workspaceId: string;
  planId: string;
  status: string;
  interval: BillingInterval;
  provider: string | null;
  providerCustomerId: string | null;
  providerSubscriptionId: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  cancelAtPeriodEnd: boolean;
  canceledAt: string | null;
  createdAt: string;
  plan: Plan;
  workspaceName: string;
  ownerEmail: string;
};

type SubscriptionDetail = SubscriptionRow & {
  workspace: { id: string; name: string; slug: string };
  payments: {
    id: string;
    reference: string;
    provider: string;
    amount: number;
    currency: string;
    status: string;
    createdAt: string;
    paidAt: string | null;
  }[];
  events: {
    id: string;
    type: string;
    source: string;
    description: string | null;
    metadata: Record<string, unknown> | null;
    occurredAt: string;
  }[];
  usage: {
    status: string;
    used: {
      members: number;
      pendingInvitations: number;
      connectedAccounts: number;
      websites: number;
      reportsThisMonth: number;
      aiRequestsThisMonth: number;
    };
  };
};

type ListResult = { items: SubscriptionRow[]; total: number; page: number; limit: number };
type Panel = null | "plan" | "cycle" | "extend" | "suspend" | "cancel" | "activate";

const LIVE = ["PENDING", "TRIALING", "ACTIVE", "PAST_DUE"];
const ENTITLED = ["TRIALING", "ACTIVE", "PAST_DUE"];
const RESUMABLE = ["SUSPENDED", "CANCELED", "EXPIRED"];

const statusBadge = (status: string) =>
  ["ACTIVE", "TRIALING"].includes(status)
    ? "bg-emerald-50 text-emerald-700"
    : status === "PENDING"
      ? "bg-amber-50 text-amber-700"
      : ["PAST_DUE", "PAUSED"].includes(status)
        ? "bg-amber-50 text-amber-800"
        : ["CANCELED", "EXPIRED", "SUSPENDED"].includes(status)
          ? "bg-red-50 text-red-700"
          : "bg-sunken text-muted";

export default function Page() {
  const [result, setResult] = useState<ListResult | null>(null);
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<SubscriptionDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detailNotice, setDetailNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionKind, setActionKind] = useState<string | null>(null);
  const [creating, setCreating] = useState(false);
  const [panel, setPanel] = useState<Panel>(null);
  const detailRequestRef = useRef(0);

  const [newPlanKey, setNewPlanKey] = useState("");
  const [newCycle, setNewCycle] = useState<BillingInterval>("MONTHLY");
  const [extendDays, setExtendDays] = useState("30");
  const [suspendReason, setSuspendReason] = useState("");
  const [cancelAtPeriodEnd, setCancelAtPeriodEnd] = useState(true);
  const [activateMode, setActivateMode] = useState<"reference" | "evidence">("reference");
  const [paymentReference, setPaymentReference] = useState("");
  const [evAmount, setEvAmount] = useState("");
  const [evCurrency, setEvCurrency] = useState("USD");
  const [evMethod, setEvMethod] = useState("bank transfer");
  const [evReference, setEvReference] = useState("");
  const [evNotes, setEvNotes] = useState("");
  const [activateReason, setActivateReason] = useState("");
  const [activateConfirm, setActivateConfirm] = useState(false);

  const [createOpen, setCreateOpen] = useState(false);
  const [workspaceOptions, setWorkspaceOptions] = useState<{ id: string; name: string; ownerEmail: string }[]>([]);
  const [workspaceOptionsLoading, setWorkspaceOptionsLoading] = useState(false);
  const [workspaceOptionsError, setWorkspaceOptionsError] = useState("");
  const [createWorkspaceId, setCreateWorkspaceId] = useState("");
  const [createPlanKey, setCreatePlanKey] = useState("");
  const [createInterval, setCreateInterval] = useState<BillingInterval>("MONTHLY");
  const [createError, setCreateError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ page: String(page), limit: "20" });
      if (appliedSearch.trim()) query.set("q", appliedSearch.trim());
      if (status) query.set("status", status);
      const [list, planList] = await Promise.all([
        apiRequest<ListResult>(`admin/subscriptions?${query.toString()}`),
        apiRequest<Plan[]>("admin/plans"),
      ]);
      setResult(list);
      setPlans(planList);
    } catch (cause) {
      setError(errorMessage(cause, "Could not load subscriptions"));
    } finally {
      setLoading(false);
    }
  }, [appliedSearch, page, status]);

  useEffect(() => {
    // Intentional request effect; load owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const loadDetail = useCallback(async (id: string) => {
    const requestId = ++detailRequestRef.current;
    setDetailLoading(true);
    setDetailError("");
    try {
      const data = await apiRequest<SubscriptionDetail>(`admin/subscriptions/${id}`);
      if (requestId !== detailRequestRef.current) return;
      setDetail(data);
      setError("");
    } catch (cause) {
      if (requestId !== detailRequestRef.current) return;
      const text = errorMessage(cause, "Could not load subscription details");
      setDetailError(text);
      setError(text);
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
    setDetailNotice("");
    resetPanels();
  }

  function resetPanels() {
    setPanel(null);
    setNewPlanKey("");
    setNewCycle("MONTHLY");
    setExtendDays("30");
    setSuspendReason("");
    setCancelAtPeriodEnd(true);
    setActivateMode("reference");
    setPaymentReference("");
    setEvAmount("");
    setEvCurrency("USD");
    setEvMethod("bank transfer");
    setEvReference("");
    setEvNotes("");
    setActivateReason("");
    setActivateConfirm(false);
  }

  function openSubscription(id: string) {
    setDetailId(id);
    setDetail(null);
    setError("");
    setDetailError("");
    setDetailNotice("");
    setDetailLoading(true);
    resetPanels();
    void loadDetail(id);
  }

  async function refreshAfterChange(message: string, updated?: SubscriptionDetail | null) {
    setDetailNotice(message);
    setPanel(null);
    if (updated) setDetail(updated);
    await load();
    if (updated?.id ?? detail?.id) {
      const id = updated?.id ?? detail!.id;
      if (!updated) await loadDetail(id);
    }
  }

  async function mutate(fn: () => Promise<unknown>, message: string, kind: string) {
    if (!detail) return;
    setBusy(true);
    setActionKind(kind);
    setDetailError("");
    setDetailNotice("");
    try {
      const response = await fn();
      const responseRecord =
        response && typeof response === "object" ? (response as Record<string, unknown>) : {};
      const overLimit = Array.isArray(responseRecord.overLimit)
        ? responseRecord.overLimit.filter((value): value is string => typeof value === "string")
        : [];
      await refreshAfterChange(
        overLimit.length ? `${message}. Existing usage exceeds the new plan limits: ${overLimit.join(", ")}` : message,
      );
    } catch (cause) {
      setDetailError(errorMessage(cause, "Action failed"));
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  }

  const loadWorkspaceOptions = useCallback(async () => {
    setWorkspaceOptionsLoading(true);
    setWorkspaceOptionsError("");
    try {
      const subscribers = await apiRequest<{
        items: { id: string; name: string; ownerEmail: string }[];
      }>("admin/subscribers?limit=100");
      setWorkspaceOptions(subscribers.items);
    } catch (cause) {
      setWorkspaceOptionsError(errorMessage(cause, "Could not load workspaces"));
    } finally {
      setWorkspaceOptionsLoading(false);
    }
  }, []);

  async function openCreate() {
    setCreateOpen(true);
    setCreateError("");
    setWorkspaceOptionsError("");
    setCreateWorkspaceId("");
    setCreatePlanKey(plans.find((plan) => plan.isActive)?.key ?? "");
    setCreateInterval("MONTHLY");
    await loadWorkspaceOptions();
  }

  async function createSubscription(event: React.FormEvent) {
    event.preventDefault();
    setCreating(true);
    setCreateError("");
    try {
      await apiRequest("admin/subscriptions", {
        method: "POST",
        body: { workspaceId: createWorkspaceId, planKey: createPlanKey, interval: createInterval },
      });
      setCreateOpen(false);
      setNotice("Subscription created");
      await load();
    } catch (cause) {
      setCreateError(errorMessage(cause, "Could not create subscription"));
    } finally {
      setCreating(false);
    }
  }

  async function submitPanel() {
    if (!detail) return;
    if (panel === "plan") {
      await mutate(
        () => apiRequest(`admin/subscriptions/${detail.id}/plan`, { method: "PATCH", body: { planKey: newPlanKey } }),
        "Subscription plan changed",
        "plan",
      );
    } else if (panel === "cycle") {
      await mutate(
        () => apiRequest(`admin/subscriptions/${detail.id}/cycle`, { method: "PATCH", body: { interval: newCycle } }),
        "Billing cycle changed",
        "cycle",
      );
    } else if (panel === "extend") {
      await mutate(
        () => apiRequest(`admin/subscriptions/${detail.id}/extend`, { method: "POST", body: { days: Number(extendDays) } }),
        `Subscription extended by ${extendDays} day(s)`,
        "extend",
      );
    } else if (panel === "suspend") {
      await mutate(
        () =>
          apiRequest(`admin/subscriptions/${detail.id}/suspend`, {
            method: "POST",
            body: { ...(suspendReason.trim() ? { reason: suspendReason.trim() } : {}) },
          }),
        "Subscription suspended",
        "suspend",
      );
    } else if (panel === "cancel") {
      await mutate(
        () => apiRequest(`admin/subscriptions/${detail.id}/cancel`, { method: "POST", body: { atPeriodEnd: cancelAtPeriodEnd } }),
        cancelAtPeriodEnd ? "Cancellation scheduled at period end" : "Subscription cancelled",
        "cancel",
      );
    } else if (panel === "activate") {
      const payload: Record<string, unknown> = {
        reason: activateReason.trim(),
        confirm: activateConfirm,
      };
      if (activateMode === "reference") {
        payload.paymentReference = paymentReference.trim();
      } else {
        payload.evidence = {
          amount: Number(evAmount),
          currency: evCurrency.trim().toUpperCase(),
          method: evMethod.trim(),
          ...(evReference.trim() ? { reference: evReference.trim() } : {}),
          ...(evNotes.trim() ? { notes: evNotes.trim() } : {}),
        };
      }
      await mutate(
        () => apiRequest(`admin/subscriptions/${detail.id}/activate`, { method: "POST", body: payload }),
        "Subscription activated manually",
        "activate",
      );
    }
  }

  async function quickAction(path: string, message: string) {
    if (!detail) return;
    await mutate(() => apiRequest(`admin/subscriptions/${detail.id}/${path}`, { method: "POST" }), message, path);
  }

  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.limit)) : 1;
  const activePlans = plans.filter((plan) => plan.isActive);
  const canSubmitPanel =
    panel === "plan"
      ? Boolean(newPlanKey)
      : panel === "cycle"
        ? newCycle !== detail?.interval
        : panel === "extend"
          ? Number(extendDays) >= 1 && Number(extendDays) <= 365
          : panel === "activate"
            ? activateConfirm &&
              activateReason.trim().length >= 10 &&
              (activateMode === "reference"
                ? paymentReference.trim().length > 0
                : Number(evAmount) > 0 && evCurrency.trim().length === 3 && evMethod.trim().length >= 3)
            : true;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Subscriptions</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Subscriptions</h1>
          <p className="mt-1 text-sm text-muted">Manage subscription lifecycle, billing cycles, manual activation and history.</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => void load()}
            disabled={loading}
            aria-busy={loading}
            className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
          >
            {loading ? <LoadingLabel>Refreshing subscriptions</LoadingLabel> : "Refresh"}
          </button>
          <button onClick={() => void openCreate()} className="rounded-xl bg-brand px-4 py-2.5 text-xs font-medium text-white">
            New subscription
          </button>
        </div>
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
        className="grid gap-3 rounded-2xl border border-line bg-surface p-4 sm:grid-cols-[1fr_190px_auto]"
      >
        <input
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder="Search workspace, owner email or plan"
          className="min-w-0 rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm outline-none focus:border-brand"
        />
        <select
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-line bg-surface px-3 py-2.5 text-sm outline-none focus:border-brand"
        >
          <option value="">All statuses</option>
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
          <table className="w-full min-w-[1050px] text-left text-xs">
            <thead className="border-b border-line bg-sunken text-[11px] font-medium uppercase tracking-wide text-faint">
              <tr>
                <th className="px-4 py-3">Workspace</th>
                <th className="px-4 py-3">Plan</th>
                <th className="px-4 py-3">Cycle</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Current period</th>
                <th className="px-4 py-3">Created</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {loading && !result && (
                <tr>
                  <td colSpan={7} className="p-4">
                    <LoadingBlock label="Loading subscriptions" className="py-10" />
                  </td>
                </tr>
              )}
              {result?.items.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-sm text-muted">
                    No subscriptions match these filters.
                  </td>
                </tr>
              )}
              {result?.items.map((item) => (
                <tr key={item.id} className="hover:bg-sunken/50">
                  <td className="px-4 py-3">
                    <div className="font-semibold">{item.workspaceName}</div>
                    <div className="mt-0.5 text-[11px] text-muted">{item.ownerEmail}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium">{item.plan.name}</div>
                    <div className="mt-0.5 text-[10px] text-faint">
                      {formatMoney(item.interval === "YEARLY" ? item.plan.annualAmount ?? item.plan.monthlyAmount * 12 : item.plan.monthlyAmount, item.plan.currency)}
                    </div>
                  </td>
                  <td className="px-4 py-3 text-muted">{titleCase(item.interval)}</td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex rounded-full px-2.5 py-1 font-medium ${statusBadge(item.status)}`}>
                      {titleCase(item.status)}
                    </span>
                    {item.cancelAtPeriodEnd && <div className="mt-1 text-[10px] text-amber-700">Cancels at period end</div>}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted">
                    {formatDate(item.currentPeriodStart)} → {formatDate(item.currentPeriodEnd)}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted">{formatDate(item.createdAt)}</td>
                  <td className="px-4 py-3 text-right">
                    <button
                      onClick={() => openSubscription(item.id)}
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
          <span>{result ? `${result.total} subscriptions · Page ${result.page} of ${totalPages}` : "—"}</span>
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

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8">
          <form onSubmit={(event) => void createSubscription(event)} className="w-full max-w-xl rounded-2xl border border-line bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-line p-5">
              <h2 className="text-lg font-bold">New subscription</h2>
              <button type="button" onClick={() => setCreateOpen(false)} className="rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-sunken">
                Close
              </button>
            </div>
            <div className="space-y-4 p-5">
              {createError && (
                <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  {createError}
                </div>
              )}
              {workspaceOptionsError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800"
                >
                  <span>{workspaceOptionsError}</span>
                  <button
                    type="button"
                    onClick={() => void loadWorkspaceOptions()}
                    disabled={workspaceOptionsLoading}
                    className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
                  >
                    {workspaceOptionsLoading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
                  </button>
                </div>
              )}
              <label className="block text-[11px] font-medium text-muted">
                Workspace
                <select
                  value={createWorkspaceId}
                  onChange={(event) => setCreateWorkspaceId(event.target.value)}
                  required
                  disabled={workspaceOptionsLoading}
                  className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand"
                >
                  <option value="">
                    {workspaceOptionsLoading ? "Loading workspaces" : "Select a workspace"}
                  </option>
                  {workspaceOptions.map((workspace) => (
                    <option key={workspace.id} value={workspace.id}>
                      {workspace.name} · {workspace.ownerEmail}
                    </option>
                  ))}
                </select>
                {workspaceOptionsLoading && (
                  <LoadingLabel className="mt-2 text-[11px] text-muted">Loading workspaces</LoadingLabel>
                )}
              </label>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="block text-[11px] font-medium text-muted">
                  Plan
                  <select
                    value={createPlanKey}
                    onChange={(event) => {
                      setCreatePlanKey(event.target.value);
                      const plan = activePlans.find((item) => item.key === event.target.value);
                      if (plan) setCreateInterval(plan.interval);
                    }}
                    required
                    className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand"
                  >
                    <option value="">Select a plan</option>
                    {activePlans.map((plan) => (
                      <option key={plan.key} value={plan.key}>
                        {plan.name}
                      </option>
                    ))}
                  </select>
                </label>
                <label className="block text-[11px] font-medium text-muted">
                  Billing interval
                  <select
                    value={createInterval}
                    onChange={(event) => setCreateInterval(event.target.value as BillingInterval)}
                    className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand"
                  >
                    <option value="MONTHLY">Monthly</option>
                    <option value="YEARLY">Yearly</option>
                  </select>
                </label>
              </div>
              <p className="text-[11px] leading-5 text-faint">
                Creating a subscription does not grant paid entitlement until payment is verified, except free and trial plans which are applied according to plan rules.
              </p>
            </div>
            <div className="flex justify-end gap-2 border-t border-line p-5">
              <button type="button" onClick={() => setCreateOpen(false)} className="rounded-xl border border-line px-4 py-2.5 text-xs font-medium">
                Cancel
              </button>
              <button
                type="submit"
                disabled={creating || workspaceOptionsLoading || !createWorkspaceId || !createPlanKey}
                aria-busy={creating}
                className="rounded-xl bg-brand px-5 py-2.5 text-xs font-medium text-white disabled:opacity-50"
              >
                {creating ? <LoadingLabel>Creating subscription</LoadingLabel> : "Create subscription"}
              </button>
            </div>
          </form>
        </div>
      )}

      {detailId && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8">
          <div className="w-full max-w-4xl rounded-2xl border border-line bg-surface shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-line p-5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="truncate text-lg font-bold">{detail?.workspace.name ?? "Subscription details"}</h2>
                  {detail && (
                    <span className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-medium ${statusBadge(detail.status)}`}>
                      {titleCase(detail.status)}
                    </span>
                  )}
                </div>
                {detail ? (
                  <p className="mt-1 text-xs text-muted">
                    {detail.plan.name} · {titleCase(detail.interval)} · {detail.workspace.slug}
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-muted">Loading subscription record</p>
                )}
              </div>
              <button onClick={closeDetail} className="rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-sunken">
                Close
              </button>
            </div>

            <div className="max-h-[72vh] space-y-5 overflow-y-auto p-5">
              {detailNotice && (
                <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-xs text-emerald-800">
                  {detailNotice}
                </div>
              )}
              {detailError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800"
                >
                  <span>{detailError}</span>
                  {!detail && detailId && (
                    <button
                      type="button"
                      onClick={() => void loadDetail(detailId)}
                      disabled={detailLoading}
                      className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
                    >
                      {detailLoading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
                    </button>
                  )}
                </div>
              )}

              {detailLoading && !detail ? (
                <LoadingBlock label="Loading subscription details" className="py-10" />
              ) : detail ? (
                <>
              {detailLoading && (
                <LoadingLabel className="text-xs text-muted">Refreshing subscription details</LoadingLabel>
              )}

              <div className="flex flex-wrap gap-2">
                {LIVE.includes(detail.status) && activePlans.length > 0 && (
                  <button onClick={() => setPanel(panel === "plan" ? null : "plan")} className="rounded-xl border border-line px-3 py-2 text-xs font-medium">
                    Change plan
                  </button>
                )}
                {ENTITLED.includes(detail.status) && (
                  <button onClick={() => setPanel(panel === "cycle" ? null : "cycle")} className="rounded-xl border border-line px-3 py-2 text-xs font-medium">
                    Change cycle
                  </button>
                )}
                {ENTITLED.includes(detail.status) && (
                  <button
                    onClick={() => void quickAction("renew", "Subscription renewed")}
                    disabled={busy}
                    aria-busy={actionKind === "renew"}
                    className="rounded-xl border border-line px-3 py-2 text-xs font-medium disabled:opacity-50"
                  >
                    {actionKind === "renew" ? <LoadingLabel>Renewing</LoadingLabel> : "Renew"}
                  </button>
                )}
                {(ENTITLED.includes(detail.status) || detail.status === "SUSPENDED") && (
                  <button onClick={() => setPanel(panel === "extend" ? null : "extend")} className="rounded-xl border border-line px-3 py-2 text-xs font-medium">
                    Extend
                  </button>
                )}
                {LIVE.includes(detail.status) && (
                  <button onClick={() => setPanel(panel === "suspend" ? null : "suspend")} className="rounded-xl border border-amber-200 px-3 py-2 text-xs font-medium text-amber-800">
                    Suspend
                  </button>
                )}
                {LIVE.includes(detail.status) && (
                  <button onClick={() => setPanel(panel === "cancel" ? null : "cancel")} className="rounded-xl border border-red-200 px-3 py-2 text-xs font-medium text-red-700">
                    Cancel
                  </button>
                )}
                {RESUMABLE.includes(detail.status) && (
                  <button
                    onClick={() => void quickAction("reactivate", "Subscription reactivated")}
                    disabled={busy}
                    aria-busy={actionKind === "reactivate"}
                    className="rounded-xl border border-emerald-200 px-3 py-2 text-xs font-medium text-emerald-700 disabled:opacity-50"
                  >
                    {actionKind === "reactivate" ? <LoadingLabel>Reactivating</LoadingLabel> : "Reactivate"}
                  </button>
                )}
                {detail.status === "PENDING" && (
                  <button onClick={() => setPanel(panel === "activate" ? null : "activate")} className="rounded-xl border border-brand px-3 py-2 text-xs font-medium text-brand">
                    Manual activation
                  </button>
                )}
              </div>

              {panel === "plan" && (
                <div className="rounded-xl border border-line bg-sunken p-4">
                  <h3 className="text-sm font-semibold">Change plan</h3>
                  <div className="mt-3 flex flex-wrap items-end gap-3">
                    <label className="min-w-[220px] flex-1 text-[11px] font-medium text-muted">
                      New plan
                      <select
                        value={newPlanKey}
                        onChange={(event) => setNewPlanKey(event.target.value)}
                        className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none"
                      >
                        <option value="">Select a plan</option>
                        {activePlans
                          .filter((plan) => plan.key !== detail.plan.key)
                          .map((plan) => (
                            <option key={plan.key} value={plan.key}>
                              {plan.name} · {formatMoney(plan.monthlyAmount, plan.currency)}/mo
                            </option>
                          ))}
                      </select>
                    </label>
                    <button onClick={() => void submitPanel()} disabled={busy || !canSubmitPanel} aria-busy={actionKind === "plan"} className="rounded-lg bg-brand px-4 py-2 text-xs font-medium text-white disabled:opacity-50">
                      {actionKind === "plan" ? <LoadingLabel>Changing plan</LoadingLabel> : "Change plan"}
                    </button>
                  </div>
                </div>
              )}

              {panel === "cycle" && (
                <div className="rounded-xl border border-line bg-sunken p-4">
                  <h3 className="text-sm font-semibold">Change billing cycle</h3>
                  <div className="mt-3 flex flex-wrap items-end gap-3">
                    <label className="min-w-[180px] text-[11px] font-medium text-muted">
                      New interval
                      <select
                        value={newCycle}
                        onChange={(event) => setNewCycle(event.target.value as BillingInterval)}
                        className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none"
                      >
                        <option value="MONTHLY">Monthly</option>
                        <option value="YEARLY">Yearly</option>
                      </select>
                    </label>
                    <button onClick={() => void submitPanel()} disabled={busy || !canSubmitPanel} aria-busy={actionKind === "cycle"} className="rounded-lg bg-brand px-4 py-2 text-xs font-medium text-white disabled:opacity-50">
                      {actionKind === "cycle" ? <LoadingLabel>Changing cycle</LoadingLabel> : "Change cycle"}
                    </button>
                  </div>
                </div>
              )}

              {panel === "extend" && (
                <div className="rounded-xl border border-line bg-sunken p-4">
                  <h3 className="text-sm font-semibold">Extend subscription</h3>
                  <div className="mt-3 flex flex-wrap items-end gap-3">
                    <label className="text-[11px] font-medium text-muted">
                      Days (1–365)
                      <input
                        type="number"
                        min="1"
                        max="365"
                        step="1"
                        value={extendDays}
                        onChange={(event) => setExtendDays(event.target.value)}
                        className="mt-1.5 w-36 rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none"
                      />
                    </label>
                    <button onClick={() => void submitPanel()} disabled={busy || !canSubmitPanel} aria-busy={actionKind === "extend"} className="rounded-lg bg-brand px-4 py-2 text-xs font-medium text-white disabled:opacity-50">
                      {actionKind === "extend" ? <LoadingLabel>Extending period</LoadingLabel> : "Extend period"}
                    </button>
                  </div>
                </div>
              )}

              {panel === "suspend" && (
                <div className="rounded-xl border border-amber-200 bg-amber-50/60 p-4">
                  <h3 className="text-sm font-semibold text-amber-900">Suspend subscription</h3>
                  <textarea
                    value={suspendReason}
                    onChange={(event) => setSuspendReason(event.target.value)}
                    rows={2}
                    maxLength={500}
                    placeholder="Optional reason recorded in the audit log"
                    className="mt-3 w-full rounded-lg border border-amber-200 bg-surface px-3 py-2 text-sm outline-none"
                  />
                  <div className="mt-3 flex justify-end gap-2">
                    <button onClick={() => setPanel(null)} className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs">Cancel</button>
                    <button onClick={() => void submitPanel()} disabled={busy} aria-busy={actionKind === "suspend"} className="rounded-lg bg-amber-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
                      {actionKind === "suspend" ? <LoadingLabel>Suspending</LoadingLabel> : "Suspend"}
                    </button>
                  </div>
                </div>
              )}

              {panel === "cancel" && (
                <div className="rounded-xl border border-red-200 bg-red-50/60 p-4">
                  <h3 className="text-sm font-semibold text-red-900">Cancel subscription</h3>
                  <div className="mt-3 space-y-2 text-xs text-red-900">
                    <label className="flex items-center gap-2">
                      <input type="radio" checked={cancelAtPeriodEnd} onChange={() => setCancelAtPeriodEnd(true)} />
                      Schedule cancellation at period end (keep access until {formatDate(detail.currentPeriodEnd)})
                    </label>
                    <label className="flex items-center gap-2">
                      <input type="radio" checked={!cancelAtPeriodEnd} onChange={() => setCancelAtPeriodEnd(false)} />
                      Cancel immediately and revoke entitlement
                    </label>
                  </div>
                  <div className="mt-3 flex justify-end gap-2">
                    <button onClick={() => setPanel(null)} className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs">Back</button>
                    <button onClick={() => void submitPanel()} disabled={busy} aria-busy={actionKind === "cancel"} className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
                      {actionKind === "cancel" ? <LoadingLabel>Cancelling</LoadingLabel> : "Confirm cancellation"}
                    </button>
                  </div>
                </div>
              )}

              {panel === "activate" && (
                <div className="rounded-xl border border-line bg-sunken p-4">
                  <h3 className="text-sm font-semibold">Manual activation</h3>
                  <p className="mt-1 text-[11px] text-muted">
                    Manual activation requires a verified payment reference or matching offline payment evidence, a reason, and explicit confirmation. Every activation is attributed in the audit log.
                  </p>
                  <div className="mt-3 flex gap-4 text-xs">
                    <label className="flex items-center gap-1.5">
                      <input type="radio" checked={activateMode === "reference"} onChange={() => setActivateMode("reference")} />
                      Payment reference
                    </label>
                    <label className="flex items-center gap-1.5">
                      <input type="radio" checked={activateMode === "evidence"} onChange={() => setActivateMode("evidence")} />
                      Manual payment evidence
                    </label>
                  </div>
                  {activateMode === "reference" ? (
                    <label className="mt-3 block text-[11px] font-medium text-muted">
                      Payment reference
                      <input
                        value={paymentReference}
                        onChange={(event) => setPaymentReference(event.target.value)}
                        placeholder="mp_…"
                        className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none"
                      />
                    </label>
                  ) : (
                    <div className="mt-3 grid gap-3 sm:grid-cols-2 lg:grid-cols-3">
                      <label className="text-[11px] font-medium text-muted">
                        Received amount
                        <input type="number" min="0.01" step="0.01" value={evAmount} onChange={(event) => setEvAmount(event.target.value)} className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none" />
                      </label>
                      <label className="text-[11px] font-medium text-muted">
                        Currency
                        <input value={evCurrency} onChange={(event) => setEvCurrency(event.target.value.toUpperCase())} maxLength={3} className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none" />
                      </label>
                      <label className="text-[11px] font-medium text-muted">
                        Method
                        <input value={evMethod} onChange={(event) => setEvMethod(event.target.value)} placeholder="bank transfer" className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none" />
                      </label>
                      <label className="text-[11px] font-medium text-muted">
                        Evidence reference
                        <input value={evReference} onChange={(event) => setEvReference(event.target.value)} placeholder="Optional transfer / receipt number" className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none" />
                      </label>
                      <label className="text-[11px] font-medium text-muted sm:col-span-2">
                        Notes
                        <input value={evNotes} onChange={(event) => setEvNotes(event.target.value)} placeholder="Optional notes" className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none" />
                      </label>
                    </div>
                  )}
                  <label className="mt-3 block text-[11px] font-medium text-muted">
                    Reason (10–500 characters)
                    <textarea
                      value={activateReason}
                      onChange={(event) => setActivateReason(event.target.value)}
                      rows={2}
                      minLength={10}
                      maxLength={500}
                      placeholder="Explain why this subscription is being activated manually"
                      className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none"
                    />
                  </label>
                  <label className="mt-3 flex items-start gap-2 text-xs">
                    <input type="checkbox" checked={activateConfirm} onChange={(event) => setActivateConfirm(event.target.checked)} className="mt-0.5" />
                    I confirm the evidence has been reviewed and this activation should grant the plan entitlement.
                  </label>
                  <div className="mt-3 flex justify-end gap-2">
                    <button onClick={() => setPanel(null)} className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs">Cancel</button>
                    <button onClick={() => void submitPanel()} disabled={busy || !canSubmitPanel} aria-busy={actionKind === "activate"} className="rounded-lg bg-brand px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50">
                      {actionKind === "activate" ? <LoadingLabel>Activating</LoadingLabel> : "Activate manually"}
                    </button>
                  </div>
                </div>
              )}

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  ["Status", titleCase(detail.status)],
                  ["Plan", detail.plan.name],
                  ["Billing cycle", titleCase(detail.interval)],
                  ["Provider", detail.provider ?? "Manual / none"],
                  ["Period start", formatDate(detail.currentPeriodStart)],
                  ["Period end", formatDate(detail.currentPeriodEnd)],
                  ["Cancel at period end", detail.cancelAtPeriodEnd ? "Yes" : "No"],
                  ["Created", formatDate(detail.createdAt)],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-xl border border-line bg-sunken p-3">
                    <span className="block text-[10px] font-medium uppercase tracking-wide text-faint">{label}</span>
                    <strong className="mt-1 block truncate text-sm">{value}</strong>
                  </div>
                ))}
              </div>

              {detail.plan.features.length > 0 && (
                <div>
                  <h3 className="text-sm font-bold">Plan features</h3>
                  <div className="mt-2 flex flex-wrap gap-1.5">
                    {detail.plan.features.map((feature) => (
                      <span key={feature.key} className="rounded-full bg-sunken px-2.5 py-1 text-[10px] text-muted">
                        {feature.label}
                        {feature.value ? `: ${feature.value}` : ""}
                      </span>
                    ))}
                  </div>
                </div>
              )}

              <div>
                <h3 className="text-sm font-bold">Usage against current plan</h3>
                <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
                  {[
                    ["Members", detail.usage?.used.members],
                    ["Pending invites", detail.usage?.used.pendingInvitations],
                    ["Connected accounts", detail.usage?.used.connectedAccounts],
                    ["Websites", detail.usage?.used.websites],
                    ["Reports / month", detail.usage?.used.reportsThisMonth],
                    ["AI requests / month", detail.usage?.used.aiRequestsThisMonth],
                  ].map(([label, value]) => (
                    <div key={String(label)} className="rounded-xl border border-line p-3">
                      <span className="block text-[10px] uppercase tracking-wide text-faint">{label}</span>
                      <strong className="mt-1 block text-base">{value ?? "—"}</strong>
                    </div>
                  ))}
                </div>
              </div>

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-line">
                  <h3 className="border-b border-line px-4 py-3 text-sm font-bold">Payments</h3>
                  <div className="max-h-72 divide-y divide-line overflow-y-auto text-xs">
                    {detail.payments.length === 0 && <p className="px-4 py-5 text-center text-muted">No payments recorded.</p>}
                    {detail.payments.map((payment) => (
                      <div key={payment.id} className="flex items-start justify-between gap-3 px-4 py-2.5">
                        <div className="min-w-0">
                          <div className="font-semibold">{formatMoney(payment.amount, payment.currency)}</div>
                          <div className="truncate font-mono text-[10px] text-faint">{payment.reference}</div>
                          <div className="mt-0.5 text-[10px] text-muted">{payment.provider}</div>
                        </div>
                        <div className="text-right">
                          <span className="rounded-full bg-sunken px-2 py-0.5 text-[10px] text-muted">{titleCase(payment.status)}</span>
                          <div className="mt-1 text-[10px] text-faint">{formatDate(payment.createdAt)}</div>
                        </div>
                      </div>
                    ))}
                  </div>
                </div>

                <div className="rounded-xl border border-line">
                  <h3 className="border-b border-line px-4 py-3 text-sm font-bold">Lifecycle events</h3>
                  <div className="max-h-72 divide-y divide-line overflow-y-auto text-xs">
                    {detail.events.length === 0 && <p className="px-4 py-5 text-center text-muted">No events recorded.</p>}
                    {detail.events.map((event) => (
                      <div key={event.id} className="px-4 py-2.5">
                        <div className="flex items-center justify-between gap-2">
                          <strong>{titleCase(event.type)}</strong>
                          <span className="text-[10px] text-faint">{formatDateTime(event.occurredAt)}</span>
                        </div>
                        <div className="mt-0.5 text-[11px] text-muted">
                          {event.description ?? "—"} · source: {event.source}
                        </div>
                      </div>
                    ))}
                  </div>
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
