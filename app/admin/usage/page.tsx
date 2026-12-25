"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { errorMessage, formatMoney } from "@/lib/admin/display";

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
};

export default function Page() {
  const [data, setData] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const controllerRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setError("");
    try {
      const result = await apiRequest<Overview>("admin/dashboard/overview", {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setData(result);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(errorMessage(cause, "Could not load platform usage metrics"));
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Intentional request effect; load owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    return () => controllerRef.current?.abort();
  }, [load]);

  const cards: [string, string, string][] = data
    ? [
        ["Connected social accounts", String(data.connectedAccounts), "Non-deleted connected accounts"],
        ["Subscriber workspaces", String(data.subscribers), "Non-deleted customer workspaces"],
        ["Registered users", String(data.registeredUsers), "Non-deleted user accounts"],
        ["Active subscriptions", String(data.activeSubscriptions), "Entitled and not past period end"],
        ["Pending subscriptions", String(data.pendingSubscriptions), "Awaiting verified payment"],
        ["Cancelled subscriptions", String(data.cancelledSubscriptions), "All-time cancelled count"],
        ["Failed payments", String(data.failedPayments), "Payments with FAILED status"],
        ["Monthly recurring revenue", formatMoney(data.mrr, "USD"), "Active subscriptions, monthly-normalized"],
        ["Annual recurring revenue", formatMoney(data.arr, "USD"), "MRR × 12"],
        ["Gross processed revenue", formatMoney(data.grossRevenue, "USD"), "Succeeded and refunded payments"],
        ["Refunded revenue", formatMoney(data.refundedRevenue, "USD"), "Processed refund amount"],
        ["Net revenue", formatMoney(data.revenue, "USD"), "Gross minus refunded"],
      ]
    : [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Usage</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Usage &amp; resource monitoring</h1>
          <p className="mt-1 text-sm text-muted">Live platform-wide snapshot sourced from persisted accounts, subscriptions and payments.</p>
        </div>
        <button
          onClick={() => void load()}
          disabled={loading}
          aria-busy={loading}
          className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
        >
          {loading ? <LoadingLabel>Refreshing usage</LoadingLabel> : "Refresh"}
        </button>
      </div>

      {error && (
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

      {loading && !data ? (
        <section className="rounded-2xl border border-line bg-surface">
          <LoadingBlock label="Loading platform metrics" className="py-16" />
        </section>
      ) : (
        data && (
          <div className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {cards.map(([label, value, detail]) => (
              <article key={label} className="rounded-2xl border border-line bg-surface p-5">
                <p className="text-xs text-muted">{label}</p>
                <strong className="mt-2 block text-2xl font-bold">{value}</strong>
                <p className="mt-1 text-[10px] text-faint">{detail}</p>
              </article>
            ))}
          </div>
        )
      )}

      <p className="rounded-xl border border-line bg-sunken p-4 text-[11px] leading-5 text-muted">
        These figures are a current all-time snapshot, not a time-series. Storage consumption, API request volume, report
        generation and AI request totals are not tracked by this endpoint and are not shown.
      </p>
    </div>
  );
}
