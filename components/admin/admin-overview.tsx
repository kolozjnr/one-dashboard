"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { errorMessage, formatDateTime, formatMoney, titleCase } from "@/lib/admin/display";

type RecentActivity = {
  id: string;
  actorId: string | null;
  actorEmail: string | null;
  action: string;
  targetType: string;
  targetId: string | null;
  workspaceId: string | null;
  workspaceName: string | null;
  createdAt: string;
};

type Overview = {
  registeredUsers: number;
  subscribers: number;
  activeSubscriptions: number;
  pendingSubscriptions: number;
  cancelledSubscriptions: number;
  failedPayments: number;
  connectedAccounts: number;
  revenue: number;
  grossRevenue: number;
  refundedRevenue: number;
  mrr: number;
  arr: number;
  recentActivities: RecentActivity[];
};

function actionLabel(action: string): string {
  return action
    .replace(/[._]/g, " ")
    .replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export function AdminOverview() {
  const [data, setData] = useState<Overview | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const controllerRef = useRef<AbortController | null>(null);

  const reload = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setBusy(true);
    setError("");
    try {
      const next = await apiRequest<Overview>("admin/dashboard/overview", { signal: controller.signal });
      if (!controller.signal.aborted) setData(next);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(errorMessage(cause, "Could not load the platform overview"));
      }
    } finally {
      if (!controller.signal.aborted) setBusy(false);
    }
  }, []);

  useEffect(() => {
    // Intentional request effect; reload owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
    return () => controllerRef.current?.abort();
  }, [reload]);

  if (!data) {
    return (
      <section className="space-y-4">
        <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Platform overview</h1>
        {error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void reload()}
              disabled={busy}
              className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
            >
              {busy ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
            </button>
          </div>
        ) : (
          <LoadingBlock
            label="Loading platform overview"
            className="rounded-2xl border border-line bg-surface py-16"
          />
        )}
      </section>
    );
  }

  const activeRatio = data.subscribers > 0 ? Math.min(100, Math.round((data.activeSubscriptions / data.subscribers) * 100)) : 0;
  const cards: [string, string, string][] = [
    ["Registered users", String(data.registeredUsers), "Non-deleted user accounts"],
    ["Subscriber workspaces", String(data.subscribers), "Non-deleted workspaces"],
    ["Active subscriptions", String(data.activeSubscriptions), "Current billing period"],
    ["Pending subscriptions", String(data.pendingSubscriptions), "Awaiting payment activation"],
    ["Cancelled subscriptions", String(data.cancelledSubscriptions), "Historical cancellations"],
    ["Failed payments", String(data.failedPayments), "Requires review"],
    ["Connected accounts", String(data.connectedAccounts), "Linked social accounts"],
    ["Net revenue", formatMoney(data.revenue, "USD"), `${formatMoney(data.grossRevenue, "USD")} gross`],
    ["Refunded revenue", formatMoney(data.refundedRevenue, "USD"), "Processed refunds"],
    ["Monthly recurring revenue", formatMoney(data.mrr, "USD"), "Active subscriptions, normalized monthly"],
    ["Annual recurring revenue", formatMoney(data.arr, "USD"), "MRR × 12"],
    ["Active subscription ratio", `${activeRatio}%`, "Active vs subscriber workspaces"],
  ];

  return (
    <div className="space-y-7">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Overview</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Platform overview</h1>
          <p className="mt-1 text-sm text-muted">Live snapshot of accounts, subscriptions, revenue and recent administrative activity.</p>
        </div>
        <button
          onClick={() => void reload()}
          disabled={busy}
          aria-busy={busy}
          className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
        >
          {busy ? <LoadingLabel>Refreshing overview</LoadingLabel> : "Refresh"}
        </button>
      </div>

      {error && (
        <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
          {error}
        </div>
      )}

      <div className="grid grid-cols-1 gap-3 sm:grid-cols-2 xl:grid-cols-4">
        {cards.map(([label, value, detail]) => (
          <article key={label} className="rounded-2xl border border-line bg-surface p-4">
            <span className="text-xs font-medium text-muted">{label}</span>
            <strong className="mt-2 block text-[25px] font-bold tracking-tight">{value}</strong>
            <span className="mt-1 block text-[10px] text-faint">{detail}</span>
          </article>
        ))}
      </div>

      <div className="grid gap-4 xl:grid-cols-[1.1fr_1fr]">
        <section className="rounded-2xl border border-line bg-surface p-5">
          <h2 className="text-sm font-bold">Subscription health</h2>
          <p className="mt-1 text-xs text-faint">Counts come from persisted subscription rows.</p>
          <div className="mt-5 space-y-4">
            {[
              ["Active", data.activeSubscriptions, "bg-emerald-500"],
              ["Pending", data.pendingSubscriptions, "bg-amber-500"],
              ["Cancelled", data.cancelledSubscriptions, "bg-rose-500"],
            ].map(([label, count, color]) => {
              const total = Math.max(1, data.activeSubscriptions + data.pendingSubscriptions + data.cancelledSubscriptions);
              const pct = Math.round((Number(count) / total) * 100);
              return (
                <div key={String(label)}>
                  <div className="mb-1 flex justify-between text-xs">
                    <span className="text-muted">{label}</span>
                    <strong>{count} ({pct}%)</strong>
                  </div>
                  <div className="h-2 overflow-hidden rounded-full bg-sunken">
                    <div className={`h-full rounded-full ${color}`} style={{ width: `${pct}%` }} />
                  </div>
                </div>
              );
            })}
          </div>
          <div className="mt-5 grid grid-cols-2 gap-3 border-t border-line pt-4 text-xs">
            <div className="rounded-xl bg-sunken p-3">
              <span className="block text-faint">Gross revenue</span>
              <strong className="mt-1 block text-base">{formatMoney(data.grossRevenue, "USD")}</strong>
            </div>
            <div className="rounded-xl bg-sunken p-3">
              <span className="block text-faint">Refunded</span>
              <strong className="mt-1 block text-base">{formatMoney(data.refundedRevenue, "USD")}</strong>
            </div>
          </div>
        </section>

        <section className="rounded-2xl border border-line bg-surface p-5">
          <div className="flex items-center justify-between">
            <div>
              <h2 className="text-sm font-bold">Recent administrative activity</h2>
              <p className="mt-1 text-xs text-faint">The latest 10 audit entries.</p>
            </div>
            <Link href="/admin/activity-logs" className="rounded-lg border border-line px-3 py-1.5 text-[11px] hover:bg-sunken">
              View all
            </Link>
          </div>
          <div className="mt-4 divide-y divide-line">
            {data.recentActivities.length === 0 && <p className="py-6 text-center text-xs text-muted">No audit activity recorded yet.</p>}
            {data.recentActivities.map((activity) => (
              <div key={activity.id} className="flex items-start gap-3 py-3 first:pt-0">
                <span className="mt-1 h-2 w-2 shrink-0 rounded-full bg-brand" />
                <div className="min-w-0 flex-1">
                  <p className="truncate text-xs font-semibold">{actionLabel(activity.action)}</p>
                  <p className="mt-0.5 truncate text-[11px] text-faint">
                    {activity.actorEmail ?? "System"} · {titleCase(activity.targetType)}
                    {activity.workspaceName ? ` · ${activity.workspaceName}` : ""}
                    {activity.targetId ? ` · ${activity.targetId}` : ""}
                  </p>
                </div>
                <time className="whitespace-nowrap text-[10px] text-faint">{formatDateTime(activity.createdAt)}</time>
              </div>
            ))}
          </div>
        </section>
      </div>
    </div>
  );
}
