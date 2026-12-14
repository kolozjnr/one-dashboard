"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { AppLogo } from "@/components/app-logo";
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

export function LiveSocialDashboard() {
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [workspaceId, setWorkspaceId] = useState("");
  const [metric, setMetric] = useState("followers");
  const [series, setSeries] = useState<Series | null>(null);
  const [content, setContent] = useState<Content | null>(null);
  const [overview, setOverview] = useState<Overview | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  useEffect(() => {
    const today = new Date();
    const monthAgo = new Date(today);
    monthAgo.setDate(monthAgo.getDate() - 29);
    setSince(dateString(monthAgo));
    setUntil(dateString(today));
  }, []);

  const load = useCallback(async () => {
    if (!since || !until) return;
    setLoading(true); setError(null);
    try {
      await workspaceService.initialize();
      const workspaceId = workspaceService.getId();
      if (!workspaceId) { setOverview(null); return; }
      setWorkspaceId(workspaceId);
      const params = new URLSearchParams({ since, until });
      if (accountIds.length) params.set("accountIds", accountIds.join(","));
      const result = await apiRequest<Overview>(`workspaces/${workspaceId}/dashboard/overview?${params}`);
      setOverview(result);
      if (!accountIds.length && result.accounts.length) setAccountIds(result.accounts.map((account) => account.id));
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Dashboard data could not be loaded.");
      setOverview(null);
    } finally { setLoading(false); }
  }, [since, until, accountIds]);

  useEffect(() => { void load(); }, [load]);

  useEffect(() => {
    if (!workspaceId) return;
    const params = new URLSearchParams({ since, until, interval: "daily", metric });
    if (accountIds.length) params.set("accountIds", accountIds.join(","));
    let active = true;
    void Promise.all([
      apiRequest<Series>(`workspaces/${workspaceId}/analytics/timeseries?${params}`),
      apiRequest<Content>(`workspaces/${workspaceId}/analytics/top-content?${new URLSearchParams({ since, until, ...(accountIds.length ? { accountIds: accountIds.join(",") } : {}) })}`),
    ]).then(([nextSeries, nextContent]) => { if (active) { setSeries(nextSeries); setContent(nextContent); } }).catch(() => { if (active) { setSeries(null); setContent(null); } });
    return () => { active = false; };
  }, [workspaceId, since, until, accountIds, metric]);

  const toggleAccount = (id: string) => setAccountIds((selected) => selected.includes(id) ? selected.filter((item) => item !== id) : [...selected, id]);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-3">
        <div><h1 data-tour="dashboard-title" className="text-2xl font-bold text-ink">Dashboard</h1><p className="mt-1 text-sm text-faint">Analytics from your connected accounts · {since} to {until}</p></div>
        <button type="button" onClick={() => void load()} disabled={loading} className="rounded-lg border border-line bg-surface px-4 py-2 text-sm font-medium text-ink hover:bg-sunken disabled:opacity-50">{loading ? "Loading…" : "Refresh data"}</button>
      </div>

      <div className="flex flex-wrap items-end gap-3 rounded-lg border border-line bg-surface p-4">
        <label className="text-xs text-faint">From<input aria-label="Date range start" type="date" value={since} max={until} onChange={(event) => setSince(event.target.value)} className="mt-1 block rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-ink" /></label>
        <label className="text-xs text-faint">To<input aria-label="Date range end" type="date" value={until} min={since} onChange={(event) => setUntil(event.target.value)} className="mt-1 block rounded-md border border-line bg-surface px-2 py-1.5 text-sm text-ink" /></label>
        {overview && <details className="relative"><summary className="cursor-pointer rounded-md border border-line px-3 py-2 text-sm text-ink">Connected Apps ({accountIds.length})</summary><div className="absolute z-10 mt-1 max-h-64 w-72 overflow-auto rounded-lg border border-line bg-surface p-2 shadow-lg">{overview.accounts.map((account) => <label key={account.id} className="flex cursor-pointer items-center gap-2 rounded px-2 py-2 text-sm text-ink hover:bg-sunken"><input type="checkbox" checked={accountIds.includes(account.id)} onChange={() => toggleAccount(account.id)} />{account.platformLabel} · {account.displayName}<span className="ml-auto text-xs text-faint">{account.status.toLowerCase()}</span></label>)}</div></details>}
        {overview && <label className="text-xs text-faint">Metric<select id="dashboard-metric" value={metric} onChange={(event) => setMetric(event.target.value)} className="mt-1 block rounded-md border border-line bg-surface px-2 py-2 text-sm text-ink">{overview.availableMetrics.map((item) => <option key={item.id} value={item.id}>{item.displayName ?? item.name ?? item.id}</option>)}</select></label>}
        <p className="ml-auto text-xs text-faint">{overview?.freshness.lastCollectedAt ? `Data updated ${new Date(overview.freshness.lastCollectedAt).toLocaleString()}` : "No synchronized data yet"}</p>
      </div>

      {error && <p role="alert" className="rounded-lg border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700">{error}</p>}
      {loading ? <div className="rounded-lg border border-line bg-surface p-6 text-sm text-faint">Loading saved analytics…</div> : !overview?.accounts.length ? <section className="rounded-lg border border-line bg-surface px-6 py-12 text-center"><h2 className="text-base font-semibold text-ink">No connected accounts</h2><p className="mt-2 text-sm text-faint">Connect an account to see its synchronized analytics.</p><Link href="/connection" className="mt-4 inline-flex rounded-lg bg-brand px-4 py-2 text-sm font-medium text-white hover:bg-brand-hover">Manage connections</Link></section> : (
        <>
          {overview.partial && <p className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3 text-sm text-amber-800">Some selected accounts do not have data for every metric or date in this range.</p>}
          <section className="grid grid-cols-1 gap-4 sm:grid-cols-2 xl:grid-cols-4">
            {Object.entries(overview.metrics).filter(([, metric]) => metric.available).map(([key, metric]) => <article key={key} className="rounded-lg border border-line bg-surface p-4"><p className="text-xs font-medium text-faint">{metric.displayName}</p><p className="mt-2 text-2xl font-semibold text-ink">{metric.displayValue ?? number(metric.value)}</p><p className="mt-2 text-xs text-faint">Previous period: {number(metric.previous)}{metric.changePct != null ? ` · ${metric.changePct >= 0 ? "+" : ""}${metric.changePct.toFixed(1)}%` : ""}</p>{!metric.complete && <p className="mt-1 text-xs text-amber-700">Partial data</p>}</article>)}
          </section>
          <section className="rounded-lg border border-line bg-surface p-4"><h2 className="text-sm font-semibold text-ink">{overview.availableMetrics.find((item) => item.id === metric)?.displayName ?? metric} over time</h2>{series?.points.some((point) => point.value != null) ? <div className="mt-4 h-48 w-full">{(() => { const values = series.points.map((point) => point.value); const present = values.filter((value): value is number => value != null); const min = Math.min(...present); const max = Math.max(...present); const span = max - min || 1; const coords = values.flatMap((value, index) => value == null ? [] : [`${(index / Math.max(values.length - 1, 1)) * 100},${95 - ((value - min) / span) * 85}`]); return <svg viewBox="0 0 100 100" preserveAspectRatio="none" className="h-full w-full" role="img" aria-label={`${metric} time series`}><polyline points={coords.join(" ")} fill="none" stroke="currentColor" strokeWidth="1.5" className="text-brand" vectorEffect="non-scaling-stroke" /></svg>; })()}</div> : <p className="mt-3 text-sm text-faint">No time-series data for this metric and range.</p>}</section>
          <section className="overflow-hidden rounded-lg border border-line bg-surface"><div className="border-b border-line px-4 py-3"><h2 className="text-sm font-semibold text-ink">Top content</h2></div>{content?.items.length ? <div className="divide-y divide-line">{content.items.slice(0, 10).map((post) => <div key={post.id} className="flex items-center gap-3 px-4 py-3 text-sm"><span className="w-36 shrink-0 truncate text-faint">{post.account?.displayName ?? "Connected account"}</span>{post.permalink ? <a className="min-w-0 flex-1 truncate text-brand hover:underline" href={post.permalink} target="_blank" rel="noreferrer">{post.text || "View post"}</a> : <span className="min-w-0 flex-1 truncate text-ink">{post.text || "Post"}</span>}<time className="shrink-0 text-xs text-faint">{post.publishedAt ? new Date(post.publishedAt).toLocaleDateString() : "—"}</time></div>)}</div> : <p className="p-4 text-sm text-faint">No synchronized content is available for this range.</p>}</section>
          {Object.values(overview.metrics).every((metric) => !metric.available) && <div className="rounded-lg border border-line bg-surface p-8 text-center text-sm text-faint">No analytics are available for the selected accounts and dates yet.</div>}
          <section className="grid gap-4 sm:grid-cols-2 xl:grid-cols-3">{overview.accounts.filter((account) => accountIds.includes(account.id)).map((account) => <article key={account.id} className="flex items-center gap-3 rounded-lg border border-line bg-surface p-4"><AppLogo name={account.platformLabel} className="h-8 w-8"/><div className="min-w-0"><h2 className="truncate text-sm font-semibold text-ink">{account.displayName}</h2><p className="text-xs text-faint">{account.platformLabel} · {account.status.toLowerCase()}</p></div></article>)}</section>
        </>
      )}
    </div>
  );
}
