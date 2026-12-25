"use client";

import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { errorMessage, formatDateTime } from "@/lib/admin/display";

type Status = "ok" | "degraded" | "unavailable";

type QueueCounts = {
  waiting: number;
  active: number;
  delayed: number;
  failed: number;
  completed: number;
};

type QueueItem = {
  status: Status;
  counts: QueueCounts | null;
};

type Health = {
  status: "ok" | "degraded";
  version: string;
  checkedAt: string;
  api: {
    status: Status;
    uptimeSeconds: number;
  };
  dependencies: {
    database: { status: Status; latencyMs: number };
    redis: { status: Status; latencyMs: number };
  };
  queues: {
    status: Status;
    items: {
      notifications: QueueItem;
      reports: QueueItem;
      websiteEvents: QueueItem;
    };
  };
  email: {
    status: Status;
    provider: string | null;
    name: string | null;
    configured: boolean;
    implemented: boolean;
    missing: string[];
    providers: Array<{ key: string; name: string; configured: boolean; implemented: boolean }>;
  };
  payments: {
    status: Status;
    activeCount: number;
    gateways: Array<{
      provider: string;
      displayName: string;
      status: string;
      configured: boolean;
      missing: string[];
      lastTestedAt: string | null;
    }>;
  };
  integrations: {
    status: Status;
    configuredProducts: number;
    totalProducts: number;
    products: Array<{
      product: string;
      label: string;
      configured: boolean;
      accounts: { connected: number; needsReauth: number; error: number; pending: number };
    }>;
    totals: { connected: number; needsReauth: number; error: number; pending: number };
  };
  backgroundSync: {
    status: Status;
    counts: { queued: number; running: number; succeeded: number; failed: number; canceled: number };
    stale: boolean;
    oldestPendingAt: string | null;
    oldestRunningAt: string | null;
    lastCompletedAt: string | null;
    lastSyncedAt: string | null;
    failedAccounts: number;
  };
};

function statusClass(status: Status | undefined): string {
  if (status === "ok") return "bg-emerald-50 text-emerald-700";
  if (status === "degraded") return "bg-amber-50 text-amber-800";
  return "bg-red-50 text-red-700";
}

function statusLabel(status: Status | undefined): string {
  if (status === "ok") return "Operational";
  if (status === "degraded") return "Degraded";
  return "Unavailable";
}

function formatDuration(seconds: number): string {
  const days = Math.floor(seconds / 86_400);
  const hours = Math.floor((seconds % 86_400) / 3_600);
  const minutes = Math.floor((seconds % 3_600) / 60);
  if (days > 0) return `${days}d ${hours}h`;
  if (hours > 0) return `${hours}h ${minutes}m`;
  return `${minutes}m`;
}

export default function Page() {
  const [health, setHealth] = useState<Health | null>(null);
  const [checkedAt, setCheckedAt] = useState<Date | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setHealth(await apiRequest<Health>("admin/system-health"));
      setCheckedAt(new Date());
    } catch (cause) {
      setHealth(null);
      setError(errorMessage(cause, "Could not load system health"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Intentional polling effect; load owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
    const timer = window.setInterval(() => void load(), 30_000);
    return () => window.clearInterval(timer);
  }, [load]);

  const operational = health?.status === "ok";
  const queueEntries = health
    ? (
        [
          ["Notifications", health.queues.items.notifications, "Email outbox and in-app delivery jobs"],
          ["Reports", health.queues.items.reports, "Generated analytics exports"],
          ["Website events", health.queues.items.websiteEvents, "Tracking ingestion batches"],
        ] as [string, QueueItem, string][]
      )
    : [];

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · System health</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">System health</h1>
          <p className="mt-1 text-sm text-muted">
            Authorized live probes across the API, data stores, queues, email, payments, integrations and
            background synchronization.
          </p>
        </div>
        <button
          onClick={() => void load()}
          disabled={loading}
          aria-busy={loading}
          className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
        >
          {loading ? <LoadingLabel>Checking health</LoadingLabel> : "Check now"}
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

      <section className="rounded-2xl border border-line bg-surface p-5">
        <div className="flex flex-wrap items-center justify-between gap-4">
          <div>
            <span className="text-xs font-medium text-muted">Overall platform status</span>
            <div className="mt-2 flex flex-wrap items-center gap-3">
              <span
                className={`inline-flex items-center gap-2 rounded-full px-3 py-1.5 text-sm font-semibold ${
                  health
                    ? operational
                      ? "bg-emerald-50 text-emerald-700"
                      : "bg-amber-50 text-amber-800"
                    : "bg-sunken text-muted"
                }`}
              >
                <span
                  className={`h-2 w-2 rounded-full ${
                    health ? (operational ? "bg-emerald-500" : "bg-amber-500") : "bg-faint"
                  }`}
                />
                {health ? (
                  operational ? (
                    "Operational"
                  ) : (
                    "Degraded"
                  )
                ) : loading ? (
                  <LoadingLabel>Checking status</LoadingLabel>
                ) : (
                  "Unavailable"
                )}
              </span>
              {health && <span className="text-xs text-muted">API version {health.version}</span>}
              {health && <span className="text-xs text-muted">Uptime {formatDuration(health.api.uptimeSeconds)}</span>}
            </div>
          </div>
          <div className="text-right text-xs text-muted">
            <div>Auto-refreshes every 30 seconds</div>
            <div className="mt-0.5 text-faint">
              Last checked: {checkedAt ? checkedAt.toLocaleTimeString() : "—"}
              {health?.checkedAt ? ` · Server ${formatDateTime(health.checkedAt)}` : ""}
            </div>
          </div>
        </div>
      </section>

      {loading && !health ? (
        <section className="rounded-2xl border border-line bg-surface">
          <LoadingBlock label="Loading system health" className="py-16" />
        </section>
      ) : health ? (
      <div className="grid gap-4 lg:grid-cols-2">
        <article className="rounded-2xl border border-line bg-surface p-5">
          <CardHeader title="API" detail="NestJS HTTP layer and request correlation" status={health?.api.status} loading={loading} />
          <p className="mt-3 text-xs text-muted">
            {health ? `Process uptime ${formatDuration(health.api.uptimeSeconds)}` : "—"}
          </p>
        </article>

        <article className="rounded-2xl border border-line bg-surface p-5">
          <CardHeader title="Database" detail="PostgreSQL connectivity probe" status={health?.dependencies.database.status} loading={loading} />
          <p className="mt-3 text-xs text-muted">
            {health ? `Latency ${health.dependencies.database.latencyMs} ms` : "—"}
          </p>
        </article>

        <article className="rounded-2xl border border-line bg-surface p-5">
          <CardHeader title="Redis" detail="Cache, sessions and BullMQ transport" status={health?.dependencies.redis.status} loading={loading} />
          <p className="mt-3 text-xs text-muted">
            {health ? `Latency ${health.dependencies.redis.latencyMs} ms` : "—"}
          </p>
        </article>

        <article className="rounded-2xl border border-line bg-surface p-5">
          <CardHeader title="Queue processing" detail="Worker queue reachability and backlog" status={health?.queues.status} loading={loading} />
          <div className="mt-3 space-y-2">
            {queueEntries.map(([name, item, detail]) => (
              <div key={name} className="flex flex-wrap items-start justify-between gap-2 rounded-xl bg-sunken px-3 py-2">
                <div>
                  <div className="text-xs font-medium">{name}</div>
                  <div className="text-[11px] text-faint">{detail}</div>
                </div>
                <div className="text-right">
                  <StatusPill status={item.status} />
                  {item.counts && (
                    <div className="mt-1 text-[10px] text-faint">
                      {item.counts.waiting} waiting · {item.counts.active} active · {item.counts.delayed} delayed ·{" "}
                      {item.counts.failed} failed
                    </div>
                  )}
                </div>
              </div>
            ))}
          </div>
        </article>

        <article className="rounded-2xl border border-line bg-surface p-5">
          <CardHeader title="Email provider" detail="Active outbound email adapter configuration" status={health?.email.status} loading={loading} />
          {health && (
            <div className="mt-3 space-y-2 text-xs text-muted">
              <p>
                Active: <span className="font-medium text-ink">{health.email.name ?? "—"}</span>
                {health.email.provider ? ` (${health.email.provider})` : ""}
              </p>
              {health.email.missing.length > 0 && (
                <p>Missing configuration: <span className="font-mono">{health.email.missing.join(", ")}</span></p>
              )}
              <p>
                {health.email.providers.filter((provider) => provider.configured).length} of{" "}
                {health.email.providers.length} provider adapters configured
              </p>
            </div>
          )}
        </article>

        <article className="rounded-2xl border border-line bg-surface p-5">
          <CardHeader title="Payment gateways" detail="Registered adapters and activation status" status={health?.payments.status} loading={loading} />
          {health && (
            <div className="mt-3 space-y-2">
              <p className="text-xs text-muted">{health.payments.activeCount} active gateway(s)</p>
              {health.payments.gateways.map((gateway) => (
                <div key={gateway.provider} className="flex flex-wrap items-start justify-between gap-2 rounded-xl bg-sunken px-3 py-2 text-xs">
                  <div>
                    <div className="font-medium">{gateway.displayName}</div>
                    <div className="text-[11px] text-faint">
                      {gateway.status}
                      {gateway.missing.length > 0 ? ` · missing ${gateway.missing.join(", ")}` : " · configured"}
                    </div>
                  </div>
                  <span className={gateway.status === "ACTIVE" ? "text-emerald-700" : "text-muted"}>{gateway.status}</span>
                </div>
              ))}
            </div>
          )}
        </article>

        <article className="rounded-2xl border border-line bg-surface p-5">
          <CardHeader title="Social integrations" detail="Provider configuration and connected account state" status={health?.integrations.status} loading={loading} />
          {health && (
            <div className="mt-3 space-y-2 text-xs text-muted">
              <p>
                {health.integrations.configuredProducts} of {health.integrations.totalProducts} providers configured ·{" "}
                {health.integrations.totals.connected} connected account(s)
              </p>
              {health.integrations.totals.needsReauth > 0 && (
                <p className="text-amber-800">{health.integrations.totals.needsReauth} account(s) need reauthorization</p>
              )}
              {health.integrations.totals.error > 0 && (
                <p className="text-red-700">{health.integrations.totals.error} account(s) in error state</p>
              )}
              <div className="grid gap-1.5 sm:grid-cols-2">
                {health.integrations.products.map((product) => (
                  <div key={product.product} className="flex items-center justify-between rounded-lg bg-sunken px-2.5 py-1.5 text-[11px]">
                    <span>{product.label}</span>
                    <span className={product.configured ? "text-emerald-700" : "text-faint"}>
                      {product.configured ? `${product.accounts.connected} connected` : "Not configured"}
                    </span>
                  </div>
                ))}
              </div>
            </div>
          )}
        </article>

        <article className="rounded-2xl border border-line bg-surface p-5">
          <CardHeader title="Background synchronization" detail="Integration sync queue and recency" status={health?.backgroundSync.status} loading={loading} />
          {health && (
            <div className="mt-3 space-y-2 text-xs text-muted">
              <p>
                {health.backgroundSync.counts.queued} queued · {health.backgroundSync.counts.running} running ·{" "}
                {health.backgroundSync.counts.failed} failed
                {health.backgroundSync.failedAccounts > 0 ? ` · ${health.backgroundSync.failedAccounts} failed account(s)` : ""}
              </p>
              {health.backgroundSync.stale && (
                <p className="text-amber-800">Stale pending or running synchronization jobs detected.</p>
              )}
              <p>
                Last completed:{" "}
                {health.backgroundSync.lastCompletedAt ? formatDateTime(health.backgroundSync.lastCompletedAt) : "—"}
              </p>
              <p>
                Last account sync:{" "}
                {health.backgroundSync.lastSyncedAt ? formatDateTime(health.backgroundSync.lastSyncedAt) : "—"}
              </p>
            </div>
          )}
        </article>
      </div>
      ) : null}

      <p className="text-[11px] leading-5 text-faint">
        Administrative health responses intentionally exclude credentials, connection strings, provider tokens and raw
        error details. Public <code>/health</code> remains limited to API status and basic dependency availability.
      </p>
    </div>
  );
}

function CardHeader({
  title,
  detail,
  status,
  loading,
}: {
  title: string;
  detail: string;
  status: Status | undefined;
  loading: boolean;
}) {
  return (
    <div className="flex items-start justify-between gap-3">
      <div>
        <h2 className="text-sm font-bold">{title}</h2>
        <p className="mt-1 text-xs text-muted">{detail}</p>
      </div>
      {status ? (
        <StatusPill status={status} />
      ) : (
        <span className="rounded-full px-2.5 py-1 text-[11px] font-medium bg-sunken text-muted">
          {loading ? <LoadingLabel>Checking</LoadingLabel> : "Unknown"}
        </span>
      )}
    </div>
  );
}

function StatusPill({ status }: { status: Status }) {
  return (
    <span className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${statusClass(status)}`}>
      {statusLabel(status)}
    </span>
  );
}
