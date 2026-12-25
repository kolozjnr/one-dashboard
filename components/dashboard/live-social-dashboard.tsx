"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { AppLogo } from "@/components/app-logo";
import {
  AreaChartSkeleton,
  MetricGridSkeleton,
  TableSkeleton,
} from "@/components/ui/skeletons";
import { LoadingLabel } from "@/components/ui/metrispot-loader";
import { Skeleton } from "@/components/ui/skeleton";
import { apiRequest } from "@/lib/api-client";
import { workspaceService } from "@/lib/workspace/service";

type Overview = {
  range: { from: string; to: string };
  generatedAt: string;
  freshness: { lastCollectedAt: string | null };
  partial: boolean;
  accounts: Array<{ id: string; platform: string; platformLabel: string; displayName: string; status: string; lastSyncedAt?: string | null }>;
  availableMetrics: Array<{ id: string; displayName?: string; name?: string }>;
  metrics: Record<string, { displayName: string; value: number | null; displayValue: string | null; previous: number | null; changePct: number | null; available: boolean; complete: boolean; note?: string }>;
};
type Series = { points: Array<{ bucketStart: string; value: number | null; available: boolean }> };
type Content = { items: Array<{ id: string; account?: { displayName: string }; text: string | null; permalink: string | null; publishedAt: string | null; metrics: unknown }> };

const dateString = (date: Date) => date.toISOString().slice(0, 10);
const number = (value: number | null) => value == null ? "—" : new Intl.NumberFormat(undefined, { maximumFractionDigits: 2, notation: Math.abs(value) >= 1_000_000 ? "compact" : "standard" }).format(value);

function errorText(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

function WidgetError({
  message,
  onRetry,
  busy = false,
}: {
  message: string;
  onRetry: () => void;
  busy?: boolean;
}) {
  return (
    <div
      role="alert"
      className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-300 bg-red-50 px-3 py-2 text-sm text-red-700"
    >
      <span>{message}</span>
      <button
        type="button"
        onClick={onRetry}
        disabled={busy}
        className="rounded-md border border-red-300 px-3 py-1 text-xs font-medium hover:bg-red-100 disabled:opacity-50"
      >
        {busy ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
      </button>
    </div>
  );
}

export function LiveSocialDashboard() {
  const [since, setSince] = useState(() => {
    const monthAgo = new Date();
    monthAgo.setDate(monthAgo.getDate() - 29);
    return dateString(monthAgo);
  });
  const [until, setUntil] = useState(() => dateString(new Date()));
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const accountIdsRef = useRef<string[]>([]);
  const [workspaceId, setWorkspaceId] = useState("");
  const [metric, setMetric] = useState("followers");

  const [series, setSeries] = useState<Series | null>(null);
  const [seriesLoading, setSeriesLoading] = useState(false);
  const [seriesError, setSeriesError] = useState<string | null>(null);

  const [content, setContent] = useState<Content | null>(null);
  const [contentLoading, setContentLoading] = useState(false);
  const [contentError, setContentError] = useState<string | null>(null);

  const [overview, setOverview] = useState<Overview | null>(null);
  const [overviewLoading, setOverviewLoading] = useState(true);
  const [overviewError, setOverviewError] = useState<string | null>(null);

  const overviewController = useRef<AbortController | null>(null);
  const seriesController = useRef<AbortController | null>(null);
  const contentController = useRef<AbortController | null>(null);

  const applyAccountIds = useCallback((next: string[]) => {
    accountIdsRef.current = next;
    setAccountIds(next);
  }, []);

  const loadOverview = useCallback(async (overrideAccountIds?: string[]) => {
    if (!since || !until) return;
    overviewController.current?.abort();
    const controller = new AbortController();
    overviewController.current = controller;
    const selectedAccountIds = overrideAccountIds ?? accountIdsRef.current;
    setOverviewLoading(true);
    setOverviewError(null);
    try {
      await workspaceService.initialize(controller.signal);
      if (controller.signal.aborted) return;
      const id = workspaceService.getId();
      if (!id) {
        setOverviewError("No workspace is available for this account.");
        return;
      }
      setWorkspaceId(id);
      const params = new URLSearchParams({ since, until });
      if (selectedAccountIds.length) params.set("accountIds", selectedAccountIds.join(","));
      const result = await apiRequest<Overview>(`workspaces/${id}/dashboard/overview?${params}`, { signal: controller.signal });
      if (controller.signal.aborted) return;
      setOverview(result);
      if (!selectedAccountIds.length && result.accounts.length) {
        applyAccountIds(result.accounts.map((account) => account.id));
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        // Keep any previously loaded overview visible; the banner offers retry.
        setOverviewError(errorText(cause, "Dashboard data could not be loaded."));
      }
    } finally {
      if (!controller.signal.aborted) setOverviewLoading(false);
    }
  }, [since, until, applyAccountIds]);

  const loadSeries = useCallback(async () => {
    if (!workspaceId || !since || !until) return;
    seriesController.current?.abort();
    const controller = new AbortController();
    seriesController.current = controller;
    setSeriesLoading(true);
    setSeriesError(null);
    const params = new URLSearchParams({ since, until, interval: "daily", metric });
    if (accountIdsRef.current.length) params.set("accountIds", accountIdsRef.current.join(","));
    try {
      const next = await apiRequest<Series>(`workspaces/${workspaceId}/analytics/timeseries?${params}`, { signal: controller.signal });
      if (!controller.signal.aborted) setSeries(next);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setSeriesError(errorText(cause, "The time series could not be loaded."));
      }
    } finally {
      if (!controller.signal.aborted) setSeriesLoading(false);
    }
  }, [workspaceId, since, until, metric]);

  const loadContent = useCallback(async () => {
    if (!workspaceId || !since || !until) return;
    contentController.current?.abort();
    const controller = new AbortController();
    contentController.current = controller;
    setContentLoading(true);
    setContentError(null);
    const params = new URLSearchParams({ since, until });
    if (accountIdsRef.current.length) params.set("accountIds", accountIdsRef.current.join(","));
    try {
      const next = await apiRequest<Content>(`workspaces/${workspaceId}/analytics/top-content?${params}`, { signal: controller.signal });
      if (!controller.signal.aborted) setContent(next);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setContentError(errorText(cause, "Top content could not be loaded."));
      }
    } finally {
      if (!controller.signal.aborted) setContentLoading(false);
    }
  }, [workspaceId, since, until]);

  useEffect(() => {
    // Intentional request effect; loadOverview owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadOverview();
    return () => overviewController.current?.abort();
  }, [loadOverview]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadSeries();
    return () => seriesController.current?.abort();
  }, [loadSeries]);

  useEffect(() => {
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadContent();
    return () => contentController.current?.abort();
  }, [loadContent]);

  const toggleAccount = (id: string) => {
    const next = accountIdsRef.current.includes(id)
      ? accountIdsRef.current.filter((item) => item !== id)
      : [...accountIdsRef.current, id];
    applyAccountIds(next);
    void loadOverview(next);
  };

  const refreshAll = () => {
    void loadOverview();
    void loadSeries();
    void loadContent();
  };

  const workspacePending = !workspaceId && overviewLoading;
  const chartPending = seriesLoading || workspacePending || (!series && !seriesError && Boolean(workspaceId));
  const contentPending = contentLoading || workspacePending || (!content && !contentError && Boolean(workspaceId));
  const showWidgets = Boolean(overview && overview.accounts.length > 0);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div>
          <h1 data-tour="dashboard-title" className="text-2xl font-bold text-ink">Dashboard</h1>
          <p className="mt-1 text-sm text-faint">Analytics from your connected accounts · {since} to {until}</p>
        </div>
        <button
          type="button"
          onClick={refreshAll}
          disabled={overviewLoading}
          aria-busy={overviewLoading}
          className="rounded-lg border border-line bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-sunken disabled:opacity-50"
        >
          {overviewLoading ? <LoadingLabel>Refreshing analytics</LoadingLabel> : "Refresh data"}
        </button>
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-surface p-4">
        <label className="text-xs text-faint">From<input aria-label="Date range start" type="date" value={since} max={until} onChange={(event) => setSince(event.target.value)} className="mt-1 block rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-ink" /></label>
        <label className="text-xs text-faint">To<input aria-label="Date range end" type="date" value={until} min={since} onChange={(event) => setUntil(event.target.value)} className="mt-1 block rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-ink" /></label>
        <details className="relative">
          <summary className="cursor-pointer rounded-md border border-line px-3 py-2 text-sm text-ink">Connected Apps ({accountIds.length})</summary>
          <div className="absolute z-10 mt-1 max-h-64 w-72 overflow-auto rounded-lg border border-line bg-surface p-2 shadow-lg">
            {!overview && overviewLoading && (
              <div className="space-y-2 p-2" aria-label="Loading connected apps">
                <Skeleton className="h-5 w-full" />
                <Skeleton className="h-5 w-4/5" />
              </div>
            )}
            {overview?.accounts.map((account) => (
              <label key={account.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 text-sm text-ink hover:bg-sunken">
                <input type="checkbox" checked={accountIds.includes(account.id)} onChange={() => toggleAccount(account.id)} />
                {account.platformLabel} · {account.displayName}
                <span className="ml-auto text-xs text-faint">{account.status.toLowerCase()}</span>
              </label>
            ))}
          </div>
        </details>
        {overview && (
          <label className="text-xs text-faint">Metric
            <select id="dashboard-metric" value={metric} onChange={(event) => setMetric(event.target.value)} className="mt-1 block rounded-md border border-line bg-surface px-2 py-2 text-sm text-ink">
              {overview.availableMetrics.map((item) => <option key={item.id} value={item.id}>{item.displayName ?? item.name ?? item.id}</option>)}
            </select>
          </label>
        )}
        {!overview && overviewLoading && (
          <div className="space-y-1.5" aria-label="Loading metrics">
            <Skeleton className="h-3 w-12" />
            <Skeleton className="h-8 w-28" />
          </div>
        )}
        <p className="ml-auto text-xs text-faint">{overview?.freshness.lastCollectedAt ? `Data updated ${new Date(overview.freshness.lastCollectedAt).toLocaleString()}` : overview ? "No synchronized data yet" : ""}</p>
      </div>

      {overviewError && (
        <WidgetError
          message={overviewError}
          busy={overviewLoading}
          onRetry={() => void loadOverview()}
        />
      )}

      {!overview && overviewLoading && (
        <section aria-label="Loading dashboard metrics" className="rounded-lg border border-line bg-surface p-4">
          <MetricGridSkeleton count={4} className="grid-cols-1 sm:grid-cols-2 xl:grid-cols-4" />
        </section>
      )}

      {!overview && !overviewLoading && !overviewError && (
        <section className="rounded-lg border border-line bg-surface px-6 py-12 text-center">
          <h2 className="text-base font-semibold text-ink">Dashboard unavailable</h2>
          <p className="mt-2 text-sm text-faint">No dashboard data could be loaded for this workspace.</p>
        </section>
      )}

      {!overviewLoading && overview && overview.accounts.length === 0 && (
        <section className="rounded-lg border border-line bg-surface px-6 py-12 text-center">
          <h2 className="text-base font-semibold text-ink">No connected accounts</h2>
          <p className="mt-2 text-sm text-faint">Connect an account to see its synchronized analytics.</p>
          <Link href="/connection" className="mt-4 inline-flex rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand-hover">Manage connections</Link>
        </section>
      )}

      {showWidgets && overview && (
        <>
          {overview.partial && <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">Some selected accounts do not have data for every metric or date in this range.</p>}

          <section
            aria-label="Key metrics"
            aria-busy={overviewLoading}
            className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4"
          >
            {Object.entries(overview.metrics).filter(([, item]) => item.available).map(([key, item]) => (
              <article key={key} className="rounded-lg border border-line bg-surface p-4">
                <p className="text-xs font-medium text-faint">{item.displayName}</p>
                <p className="mt-2 text-2xl font-semibold text-ink">{item.displayValue ?? number(item.value)}</p>
                <p className="mt-2 text-xs text-faint">Previous period: {number(item.previous)}{item.changePct != null ? ` · ${item.changePct >= 0 ? "+" : ""}${item.changePct.toFixed(1)}%` : ""}</p>
                {!item.complete && <p className="mt-1 text-xs text-amber-700">Partial data</p>}
              </article>
            ))}
          </section>

          <section className="rounded-lg border border-line bg-surface p-4" aria-busy={chartPending}>
            <h2 className="text-sm font-semibold text-ink">{overview.availableMetrics.find((item) => item.id === metric)?.displayName ?? metric} over time</h2>
            <div className="mt-3 space-y-3">
              {seriesError && <WidgetError message={seriesError} busy={seriesLoading} onRetry={() => void loadSeries()} />}
              {chartPending ? (
                <AreaChartSkeleton height="h-48" />
              ) : series?.points.some((point) => point.value != null) ? (
                <div className="h-48 w-full">
                  {(() => {
                    const values = series.points.map((point) => point.value);
                    const present = values.filter((value): value is number => value != null);
                    const min = Math.min(...present);
                    const max = Math.max(...present);
                    const span = max - min || 1;
                    const coords = values.flatMap((value, index) => value == null ? [] : [`${(index / Math.max(values.length - 1, 1)) * 100},${95 - ((value - min) / span) * 85}`]);
                    return (
                      <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full w-full" role="img" aria-label={`${metric} time series`}>
                        <polyline points={coords.join(" ")} fill="none" stroke="currentColor" strokeWidth="1.5" className="text-brand" vectorEffect="non-scaling-stroke" />
                      </svg>
                    );
                  })()}
                </div>
              ) : !seriesError ? (
                <p className="text-sm text-faint">No time-series data for this metric and range.</p>
              ) : null}
            </div>
          </section>

          <section className="overflow-hidden rounded-lg border border-line bg-surface" aria-busy={contentPending}>
            <div className="border-b border-line px-4 py-3">
              <h2 className="text-sm font-semibold text-ink">Top content</h2>
            </div>
            {contentError && (
              <div className="border-b border-line p-3">
                <WidgetError message={contentError} busy={contentLoading} onRetry={() => void loadContent()} />
              </div>
            )}
            {contentPending ? (
              <div className="p-4">
                <TableSkeleton rows={4} columns={3} />
              </div>
            ) : content?.items.length ? (
              <div className="divide-y divide-line">
                {content.items.slice(0, 10).map((post) => (
                  <div key={post.id} className="flex items-center gap-3 px-4 py-3 text-sm">
                    <span className="w-36 shrink-0 truncate text-faint">{post.account?.displayName ?? "Connected account"}</span>
                    {post.permalink ? (
                      <a className="min-w-0 flex-1 truncate text-brand hover:underline" href={post.permalink} target="_blank" rel="noreferrer">{post.text || "View post"}</a>
                    ) : (
                      <span className="min-w-0 flex-1 truncate text-ink">{post.text || "Post"}</span>
                    )}
                    <time className="shrink-0 text-xs text-faint">{post.publishedAt ? new Date(post.publishedAt).toLocaleDateString() : "—"}</time>
                  </div>
                ))}
              </div>
            ) : !contentError ? (
              <p className="p-4 text-sm text-faint">No synchronized content is available for this range.</p>
            ) : null}
          </section>

          {Object.values(overview.metrics).every((item) => !item.available) && (
            <div className="rounded-lg border border-line bg-surface p-8 text-center text-sm text-faint">No analytics are available for the selected accounts and dates yet.</div>
          )}

          <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">
            {overview.accounts.filter((account) => accountIds.includes(account.id)).map((account) => (
              <article key={account.id} className="flex items-center gap-3 rounded-lg border border-line bg-surface p-4">
                <AppLogo name={account.platformLabel} className="h-8 w-8" />
                <div className="min-w-0">
                  <h2 className="truncate text-sm font-semibold text-ink">{account.displayName}</h2>
                  <p className="text-xs text-faint">{account.platformLabel} · {account.status.toLowerCase()}</p>
                </div>
              </article>
            ))}
          </section>
        </>
      )}
    </div>
  );
}
