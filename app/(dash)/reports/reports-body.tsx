"use client";

import { useEffect, useMemo, useState } from "react";
import {
  Area,
  AreaChart,
  CartesianGrid,
  ResponsiveContainer,
  Tooltip,
  XAxis,
  YAxis,
} from "recharts";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { ApiClientError, apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel, MetrispotLoader } from "@/components/ui/metrispot-loader";
import { TableSkeleton } from "@/components/ui/skeletons";
import { formatCompact, formatNumber, formatPercent } from "@/lib/analytics/format";
import { workspaceService } from "@/lib/workspace/service";
import { cn } from "@/lib/utils";
import {
  REPORT_FORMAT_OPTIONS,
  REPORT_TYPE_OPTIONS,
  type ReportCatalog,
  type ReportDetail,
  type ReportDocument,
  type ReportFormatId,
  type ReportListResponse,
  type ReportStatus,
  type ReportSummary,
  type ReportTypeId,
  type ReportWebsite,
} from "@/lib/reports/types";
import { ChartTooltip, SectionHeading } from "../analytics/shared";

/* ------------------------------------------------------------------ helpers */

function isoDate(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function dateLabel(value: string): string {
  return new Date(value).toLocaleDateString("en-GB", { day: "numeric", month: "short", year: "numeric" });
}

function dateTimeLabel(value: string | null): string {
  return value
    ? new Date(value).toLocaleString("en-GB", {
        day: "numeric",
        month: "short",
        year: "numeric",
        hour: "2-digit",
        minute: "2-digit",
      })
    : "—";
}

function bytesLabel(value: number | null): string {
  if (value === null) return "—";
  if (value < 1_024) return `${value} B`;
  if (value < 1_048_576) return `${(value / 1_024).toFixed(1)} KB`;
  return `${(value / 1_048_576).toFixed(1)} MB`;
}

function durationLabel(ms: number | null): string {
  if (ms === null) return "—";
  return ms < 1_000 ? `${ms} ms` : `${(ms / 1_000).toFixed(1)} s`;
}

const STATUS_VARIANT = {
  QUEUED: "neutral",
  PROCESSING: "warning",
  COMPLETED: "success",
  FAILED: "danger",
  EXPIRED: "neutral",
} as const satisfies Record<ReportStatus, string>;

const WEBSITE_METRIC_LABELS: Record<string, string> = {
  sessions: "Sessions",
  visitors: "Website Visitors",
  pageViews: "Page Views",
  conversions: "Conversions",
};

function errorMessage(cause: unknown): string {
  if (cause instanceof ApiClientError) return cause.message;
  if (cause instanceof Error) return cause.message;
  return "The request could not be completed.";
}

/* ------------------------------------------------------------------ controls */

interface Option {
  value: string;
  label: string;
  description?: string;
}

function MultiSelect({
  label,
  options,
  selected,
  onChange,
  emptyLabel,
  disabled,
}: {
  label: string;
  options: Option[];
  selected: string[];
  onChange: (next: string[]) => void;
  emptyLabel: string;
  disabled?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const summary =
    selected.length === 0
      ? emptyLabel
      : selected.length === 1
        ? (options.find((option) => option.value === selected[0])?.label ?? "1 selected")
        : `${selected.length} selected`;

  const toggle = (value: string) => {
    onChange(selected.includes(value) ? selected.filter((item) => item !== value) : [...selected, value]);
  };

  return (
    <div className={cn("flex flex-col gap-1.5", disabled && "opacity-60")}>
      <span className="text-xs font-medium text-faint">{label}</span>
      <div className="relative">
        <button
          type="button"
          disabled={disabled}
          aria-expanded={open}
          onClick={() => setOpen((value) => !value)}
          className="flex w-full items-center justify-between gap-2 rounded-md border border-line bg-surface px-3 py-2 text-left text-sm text-ink transition-colors hover:bg-sunken focus:border-brand focus:outline-none disabled:pointer-events-none"
        >
          <span className="truncate">{summary}</span>
          <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.8} className="h-4 w-4 shrink-0 text-ghost">
            <path strokeLinecap="round" strokeLinejoin="round" d="M6 9l6 6 6-6" />
          </svg>
        </button>
        {open && !disabled && (
          <div className="absolute z-30 mt-1 w-full rounded-lg border border-line bg-surface p-2 shadow-lg">
            <div className="mb-1 flex items-center justify-between gap-2 px-1">
              <button
                type="button"
                onClick={() => onChange(options.map((option) => option.value))}
                className="text-[11px] font-medium text-brand hover:underline"
              >
                Select all
              </button>
              <button
                type="button"
                onClick={() => onChange([])}
                className="text-[11px] text-ghost hover:text-ink"
              >
                Clear
              </button>
            </div>
            <div className="max-h-56 overflow-y-auto">
              {options.length === 0 && <p className="px-2 py-3 text-xs text-faint">No options available.</p>}
              {options.map((option) => (
                <label
                  key={option.value}
                  className="flex cursor-pointer items-start gap-2 rounded px-2 py-1.5 text-sm text-ink hover:bg-sunken"
                >
                  <input
                    type="checkbox"
                    checked={selected.includes(option.value)}
                    onChange={() => toggle(option.value)}
                    className="mt-0.5"
                  />
                  <span className="min-w-0">
                    <span className="block truncate">{option.label}</span>
                    {option.description && <span className="block truncate text-[11px] text-ghost">{option.description}</span>}
                  </span>
                </label>
              ))}
            </div>
            <div className="mt-1 border-t border-line pt-1 text-right">
              <button type="button" onClick={() => setOpen(false)} className="px-1 text-[11px] text-muted hover:text-ink">
                Done
              </button>
            </div>
          </div>
        )}
      </div>
    </div>
  );
}

function FilterSelect<T extends string>({
  label,
  value,
  onChange,
  options,
  disabled,
}: {
  label: string;
  value: T;
  onChange: (value: T) => void;
  options: Array<{ value: T; label: string }>;
  disabled?: boolean;
}) {
  return (
    <label className="flex flex-col gap-1.5">
      <span className="text-xs font-medium text-faint">{label}</span>
      <select
        value={value}
        disabled={disabled}
        onChange={(event) => onChange(event.target.value as T)}
        className="rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink transition-colors hover:bg-sunken focus:border-brand focus:outline-none disabled:pointer-events-none disabled:opacity-60"
      >
        {options.map((option) => (
          <option key={option.value} value={option.value}>
            {option.label}
          </option>
        ))}
      </select>
    </label>
  );
}

/* ------------------------------------------------------------------ document */

function formatCell(value: string | number | null | undefined, key: string): string {
  if (value === null || value === undefined || value === "") return "—";
  if (key === "change" && typeof value === "number") return formatPercent(value, { signed: true });
  if (typeof value === "number") return formatNumber(value);
  return String(value);
}

function ReportDocumentView({ document }: { document: ReportDocument }) {
  const points = document.series?.points ?? [];
  const hasChart = points.some((point) => point.value !== null);

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-center gap-2 text-xs text-faint">
        <Badge variant="neutral">Generated {dateTimeLabel(document.generatedAt)}</Badge>
        <Badge variant="outline">{document.scope.period}</Badge>
        {document.scope.platforms.length > 0 && <Badge variant="outline">{document.scope.platforms.join(", ")}</Badge>}
        {document.scope.accounts.length > 0 && <Badge variant="outline">{document.scope.accounts.join(", ")}</Badge>}
        {document.scope.websites.length > 0 && <Badge variant="outline">{document.scope.websites.join(", ")}</Badge>}
      </div>

      <section>
        <SectionHeading title="Executive summary" />
        <ul className="space-y-2">
          {document.summary.map((bullet) => (
            <li key={bullet} className="flex items-start gap-2 text-sm text-muted">
              <span className="mt-1.5 h-1.5 w-1.5 shrink-0 rounded-full bg-brand" aria-hidden="true" />
              {bullet}
            </li>
          ))}
        </ul>
      </section>

      <section>
        <SectionHeading title="Key metrics" />
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
          {document.metrics.map((metric) => (
            <div key={metric.id} className="rounded-md border border-line bg-sunken px-3 py-2.5">
              <p className="truncate text-[11px] text-faint">{metric.label}</p>
              <p className="mt-1 truncate text-lg font-semibold text-ink">
                {metric.displayValue ?? "—"}
              </p>
              {metric.changePct !== null && (
                <p className={cn("mt-0.5 text-[11px] font-medium", metric.changePct >= 0 ? "text-green-500" : "text-red-500")}>
                  {formatPercent(metric.changePct, { signed: true })}
                  <span className="ml-1 font-normal text-ghost">vs previous</span>
                </p>
              )}
              {!metric.available && <p className="mt-0.5 text-[11px] text-amber-600 dark:text-amber-400">No data</p>}
              {metric.available && !metric.complete && <p className="mt-0.5 text-[11px] text-amber-600 dark:text-amber-400">Partial</p>}
            </div>
          ))}
        </div>
      </section>

      {hasChart && document.series && (
        <section>
          <SectionHeading title={document.series.title} description="Daily buckets for the selected period" />
          <div className="h-[220px] w-full">
            <ResponsiveContainer width="100%" height="100%">
              <AreaChart data={points} margin={{ top: 8, right: 8, bottom: 0, left: 0 }}>
                <defs>
                  <linearGradient id="live-report-fill" x1="0" y1="0" x2="0" y2="1">
                    <stop offset="5%" stopColor="#ff5c39" stopOpacity={0.28} />
                    <stop offset="95%" stopColor="#ff5c39" stopOpacity={0.02} />
                  </linearGradient>
                </defs>
                <CartesianGrid strokeDasharray="3 3" stroke="var(--line)" vertical={false} />
                <XAxis
                  dataKey="label"
                  tick={{ fontSize: 11, fill: "var(--faint)" }}
                  tickLine={false}
                  axisLine={{ stroke: "var(--line)" }}
                  minTickGap={24}
                />
                <YAxis
                  tickFormatter={(value: number) => formatCompact(value)}
                  tick={{ fontSize: 11, fill: "var(--faint)" }}
                  tickLine={false}
                  axisLine={false}
                  width={56}
                />
                <Tooltip content={<ChartTooltip format="compact" />} />
                <Area
                  type="monotone"
                  dataKey="value"
                  name="Value"
                  stroke="#ff5c39"
                  strokeWidth={2}
                  fill="url(#live-report-fill)"
                  connectNulls={false}
                />
              </AreaChart>
            </ResponsiveContainer>
          </div>
        </section>
      )}

      <section>
        <SectionHeading title={document.table.title} />
        <div className="overflow-x-auto rounded-md border border-line">
          <Table>
            <TableHeader>
              <TableRow>
                {document.table.columns.map((column) => (
                  <TableHead key={column.key} className={cn(column.align === "right" && "text-right")}>
                    {column.label}
                  </TableHead>
                ))}
              </TableRow>
            </TableHeader>
            <TableBody>
              {document.table.rows.length === 0 && (
                <TableRow>
                  <TableCell colSpan={document.table.columns.length} className="text-center text-faint">
                    No rows are available for this range.
                  </TableCell>
                </TableRow>
              )}
              {document.table.rows.map((row, index) => (
                <TableRow key={index}>
                  {document.table.columns.map((column) => (
                    <TableCell
                      key={column.key}
                      className={cn(
                        column.align === "right" && "text-right",
                        column.key === "path" && "font-mono text-xs",
                      )}
                    >
                      {formatCell(row[column.key], column.key)}
                    </TableCell>
                  ))}
                </TableRow>
              ))}
            </TableBody>
          </Table>
        </div>
      </section>

      {document.notes.length > 0 && (
        <section>
          <SectionHeading title="Notes" />
          <ul className="space-y-1 text-xs text-faint">
            {document.notes.map((note) => (
              <li key={note}>{note}</li>
            ))}
          </ul>
        </section>
      )}
    </div>
  );
}

/* ------------------------------------------------------------------ page body */

export function ReportsBody() {
  const [workspaceId, setWorkspaceId] = useState("");
  const [reports, setReports] = useState<ReportSummary[]>([]);
  const [permissions, setPermissions] = useState<string[]>([]);
  const [usage, setUsage] = useState<ReportListResponse["usage"] | null>(null);
  const [catalog, setCatalog] = useState<ReportCatalog | null>(null);
  const [websites, setWebsites] = useState<ReportWebsite[]>([]);

  const [typeId, setTypeId] = useState<ReportTypeId>("overall");
  const [format, setFormat] = useState<ReportFormatId>("PDF");
  const [since, setSince] = useState("");
  const [until, setUntil] = useState("");
  const [accountIds, setAccountIds] = useState<string[]>([]);
  const [platforms, setPlatforms] = useState<string[]>([]);
  const [metrics, setMetrics] = useState<string[]>([]);
  const [websiteIds, setWebsiteIds] = useState<string[]>([]);
  const [name, setName] = useState("");

  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [reloadKey, setReloadKey] = useState(0);
  const [detailState, setDetailState] = useState<ReportDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState<string | null>(null);
  const [detailRetryKey, setDetailRetryKey] = useState(0);
  const [loading, setLoading] = useState(true);
  const [loadError, setLoadError] = useState<string | null>(null);
  const [submitting, setSubmitting] = useState(false);
  const [downloading, setDownloading] = useState<string | null>(null);
  const [deleting, setDeleting] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [message, setMessage] = useState<string | null>(null);

  const type = REPORT_TYPE_OPTIONS.find((option) => option.id === typeId) ?? REPORT_TYPE_OPTIONS[0];
  const canCreate = permissions.includes("reports.create");
  const canExport = permissions.includes("reports.export");
  const canDelete = permissions.includes("reports.delete");

  // The selected report drives the preview; a stale detail for a different row is
  // never shown while the new request is in flight.
  const detail = detailState && detailState.id === selectedId ? detailState : null;

  const chooseReport = (id: string | null) => {
    setSelectedId(id);
    setDetailLoading(id !== null);
    setDetailError(null);
    if (id === null) setDetailState(null);
  };

  // Date defaults are set after mount so the server render and client render
  // cannot disagree across a midnight/timezone boundary. The frame callback also
  // keeps the state update out of the effect body.
  useEffect(() => {
    const frame = requestAnimationFrame(() => {
      const today = new Date();
      const start = new Date(today);
      start.setDate(start.getDate() - 29);
      setSince(isoDate(start));
      setUntil(isoDate(today));
    });
    return () => cancelAnimationFrame(frame);
  }, []);

  useEffect(() => {
    let active = true;
    const controller = new AbortController();
    (async () => {
      try {
        await workspaceService.initialize(controller.signal);
        const id = workspaceService.getId();
        if (!id) throw new Error("No workspace is available for this account.");
        setWorkspaceId(id);
        const [list, catalogData, siteRows] = await Promise.all([
          apiRequest<ReportListResponse>(`workspaces/${id}/reports`, { signal: controller.signal }),
          apiRequest<ReportCatalog>(`workspaces/${id}/analytics/catalog`, { signal: controller.signal }),
          apiRequest<ReportWebsite[]>(`workspaces/${id}/websites`, { signal: controller.signal }).catch(() => []),
        ]);
        if (!active) return;
        setReports(list.reports);
        setPermissions(list.permissions);
        setUsage(list.usage);
        setCatalog(catalogData);
        setWebsites(siteRows);
        setLoadError(null);
        if (list.reports[0]) chooseReport(list.reports[0].id);
      } catch (cause) {
        if (active) setLoadError(errorMessage(cause));
      } finally {
        if (active) setLoading(false);
      }
    })();
    return () => {
      active = false;
      controller.abort();
    };
  }, [reloadKey]);

  useEffect(() => {
    if (!workspaceId || !selectedId) return;
    let active = true;
    const controller = new AbortController();
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setDetailLoading(true);
    setDetailError(null);
    apiRequest<ReportDetail>(`workspaces/${workspaceId}/reports/${selectedId}`, { signal: controller.signal })
      .then((data) => {
        if (active) setDetailState(data);
      })
      .catch((cause) => {
        if (active) setDetailError(errorMessage(cause));
      })
      .finally(() => {
        if (active) setDetailLoading(false);
      });
    return () => {
      active = false;
      controller.abort();
    };
  }, [workspaceId, selectedId, detailRetryKey]);

  const pending = reports.some((report) => report.status === "QUEUED" || report.status === "PROCESSING");

  // Poll while any report is queued or processing. The detail view follows the
  // selected report so an inline or worker-generated report appears without a reload.
  useEffect(() => {
    if (!workspaceId || !pending) return;
    const timer = setInterval(async () => {
      try {
        const list = await apiRequest<ReportListResponse>(`workspaces/${workspaceId}/reports`);
        setReports(list.reports);
        setPermissions(list.permissions);
        setUsage(list.usage);
        if (selectedId && list.reports.some((report) => report.id === selectedId)) {
          const next = await apiRequest<ReportDetail>(`workspaces/${workspaceId}/reports/${selectedId}`);
          setDetailState(next);
          setDetailError(null);
        }
      } catch {
        // Keep the previous snapshot; the next tick or a manual refresh retries.
      }
    }, 2_500);
    return () => clearInterval(timer);
  }, [workspaceId, pending, selectedId]);

  const accountOptions: Option[] = useMemo(
    () =>
      (catalog?.accounts ?? []).map((account) => ({
        value: account.id,
        label: account.displayName,
        description: `${account.platformLabel} · ${account.status.toLowerCase()}`,
      })),
    [catalog],
  );

  const platformOptions: Option[] = useMemo(
    () =>
      (catalog?.catalog.platforms ?? [])
        .filter((platform) => platform.platform !== "website")
        .map((platform) => ({ value: platform.platform, label: platform.label })),
    [catalog],
  );

  const metricOptions: Option[] = useMemo(() => {
    const labels = new Map<string, string>();
    for (const metric of [...(catalog?.catalog.common ?? []), ...(catalog?.catalog.platformSpecific ?? [])]) {
      labels.set(metric.id, metric.displayName);
    }
    for (const [id, label] of Object.entries(WEBSITE_METRIC_LABELS)) labels.set(id, label);

    const ids = new Set<string>();
    for (const account of catalog?.accounts ?? []) {
      for (const capability of account.capabilities) {
        if (capability.availability !== "UNAVAILABLE") ids.add(capability.metricId);
      }
    }
    for (const defaultMetric of type.defaultMetrics) ids.add(defaultMetric);

    return [...ids]
      .map((id) => ({
        value: id,
        label: labels.get(id) ?? id,
        description: catalog?.catalog.common.some((metric) => metric.id === id) ? "Common metric" : "Source-specific",
      }))
      .sort((a, b) => a.label.localeCompare(b.label));
  }, [catalog, type.defaultMetrics]);

  const websiteOptions: Option[] = useMemo(
    () => websites.map((site) => ({ value: site.id, label: site.name, description: site.domain })),
    [websites],
  );

  const selectType = (next: ReportTypeId) => {
    setTypeId(next);
    setMetrics([]);
    if (next !== "website") setWebsiteIds([]);
  };

  const handleGenerate = async () => {
    if (!workspaceId) return;
    if (!since || !until) {
      setError("Select a start and end date before generating the report.");
      return;
    }
    if (since > until) {
      setError("The start date must be on or before the end date.");
      return;
    }
    setSubmitting(true);
    setError(null);
    setMessage(null);
    try {
      const created = await apiRequest<ReportSummary>(`workspaces/${workspaceId}/reports`, {
        method: "POST",
        body: {
          name: name.trim() || undefined,
          type: typeId,
          format,
          since,
          until,
          accountIds: type.usesAccounts && accountIds.length ? accountIds : undefined,
          platforms: type.usesPlatforms && platforms.length ? platforms : undefined,
          metrics: metrics.length ? metrics : undefined,
          websiteIds: type.usesWebsites && websiteIds.length ? websiteIds : undefined,
        },
      });
      setReports((current) => [created, ...current.filter((report) => report.id !== created.id)]);
      chooseReport(created.id);
      setName("");
      setMessage(
        created.status === "COMPLETED"
          ? `Report generated — ${created.name}`
          : `Report queued in the background — ${created.name}. Its status updates automatically.`,
      );
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setSubmitting(false);
    }
  };

  const handleDownload = async (report: ReportSummary) => {
    if (!workspaceId) return;
    setDownloading(report.id);
    setError(null);
    try {
      const response = await fetch(`/api/backend/workspaces/${workspaceId}/reports/${report.id}/download`, {
        credentials: "same-origin",
        cache: "no-store",
      });
      if (!response.ok) {
        const body = (await response.json().catch(() => null)) as { error?: { message?: string } } | null;
        throw new Error(body?.error?.message ?? "The report could not be downloaded.");
      }
      const blob = await response.blob();
      const url = URL.createObjectURL(blob);
      const anchor = document.createElement("a");
      anchor.href = url;
      anchor.download = report.fileName ?? `report-${report.id}.${report.format.toLowerCase()}`;
      document.body.appendChild(anchor);
      anchor.click();
      anchor.remove();
      URL.revokeObjectURL(url);
      setMessage(`Downloaded ${anchor.download}.`);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setDownloading(null);
    }
  };

  const handleDelete = async (report: ReportSummary) => {
    if (!workspaceId || !canDelete) return;
    if (!window.confirm(`Delete “${report.name}”? The generated file will be removed.`)) return;
    setDeleting(report.id);
    setError(null);
    try {
      await apiRequest(`workspaces/${workspaceId}/reports/${report.id}`, { method: "DELETE" });
      setReports((current) => current.filter((item) => item.id !== report.id));
      if (selectedId === report.id) chooseReport(null);
      setMessage(`Deleted ${report.name}.`);
    } catch (cause) {
      setError(errorMessage(cause));
    } finally {
      setDeleting(null);
    }
  };

  const usageLabel = usage
    ? usage.limit > 0
      ? `${usage.reportsThisMonth} of ${usage.limit} reports used this month`
      : "Unlimited reports on this plan"
    : null;

  return (
    <div className="space-y-6">
      <header className="flex flex-wrap items-start justify-between gap-4">
        <div>
          <h1 className="text-xl font-semibold text-ink">Reports</h1>
          <p className="mt-1 text-sm text-faint">
            Build a report from synchronized analytics, choose PDF, CSV or XLSX, and keep it in this workspace.
          </p>
          {usageLabel && <p className="mt-1 text-xs text-ghost">{usageLabel}</p>}
        </div>
        <div className="flex flex-wrap gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={!detail || detail.status !== "COMPLETED" || !canExport || downloading !== null}
            aria-busy={downloading !== null}
            onClick={() => detail && void handleDownload(detail)}
          >
            {downloading ? <LoadingLabel>Downloading</LoadingLabel> : "Download selected"}
          </Button>
          <Button
            type="button"
            disabled={!canCreate || submitting || !since || !until}
            onClick={() => void handleGenerate()}
          >
            {submitting ? <LoadingLabel>Generating report</LoadingLabel> : "Generate report"}
          </Button>
        </div>
      </header>

      {(error || message) && (
        <div
          role={error ? "alert" : "status"}
          className={cn(
            "flex items-center justify-between gap-3 rounded-lg border px-4 py-2.5 text-sm",
            error
              ? "border-red-300 bg-red-50 text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-300"
              : "border-line bg-sunken text-muted",
          )}
        >
          <span className="flex items-center gap-2">
            <span className={cn("h-1.5 w-1.5 shrink-0 rounded-full", error ? "bg-red-500" : "bg-brand")} aria-hidden="true" />
            {error ?? message}
          </span>
          <button type="button" onClick={() => (error ? setError(null) : setMessage(null))} className="text-xs text-ghost hover:text-ink">
            Dismiss
          </button>
        </div>
      )}

      {!canCreate && !loading && !loadError && (
        <p className="rounded-lg border border-line bg-sunken px-4 py-3 text-sm text-faint">
          Your role can view and download reports but cannot create new ones. Ask a workspace administrator for the
          reports.create permission.
        </p>
      )}

      <section>
        <SectionHeading title="Report type" description="Templates choose sensible default metrics; every filter stays editable" />
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-3 xl:grid-cols-5">
          {REPORT_TYPE_OPTIONS.map((option) => {
            const active = option.id === typeId;
            return (
              <button
                key={option.id}
                type="button"
                onClick={() => selectType(option.id)}
                aria-pressed={active}
                disabled={!canCreate}
                className={cn(
                  "flex flex-col gap-1.5 rounded-lg border p-4 text-left transition-colors disabled:opacity-60",
                  active ? "border-brand bg-brand/5" : "border-line bg-surface hover:bg-sunken",
                )}
              >
                <span className="flex items-center justify-between gap-2">
                  <span className={cn("text-sm font-medium", active ? "text-brand" : "text-ink")}>{option.label}</span>
                  <span
                    className={cn(
                      "flex h-4 w-4 shrink-0 items-center justify-center rounded-full border",
                      active ? "border-brand bg-brand" : "border-line",
                    )}
                  >
                    {active && (
                      <svg viewBox="0 0 12 12" className="h-2.5 w-2.5 text-white" fill="none" stroke="currentColor" strokeWidth={2.2}>
                        <path d="M2.5 6.2l2.3 2.3 4.7-5" strokeLinecap="round" strokeLinejoin="round" />
                      </svg>
                    )}
                  </span>
                </span>
                <span className="text-xs text-faint">{option.description}</span>
              </button>
            );
          })}
        </div>
      </section>

      <section className="rounded-lg border border-line bg-surface p-4">
        <SectionHeading title="Report filters" description="Scope, metrics and file format apply when you generate" />
        <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-faint">Start date</span>
            <input
              type="date"
              value={since}
              max={until || undefined}
              onChange={(event) => setSince(event.target.value)}
              className="rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
            />
          </label>
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-faint">End date</span>
            <input
              type="date"
              value={until}
              min={since || undefined}
              onChange={(event) => setUntil(event.target.value)}
              className="rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink focus:border-brand focus:outline-none"
            />
          </label>
          <FilterSelect
            label="Format"
            value={format}
            onChange={setFormat}
            options={REPORT_FORMAT_OPTIONS.map((option) => ({ value: option.value, label: option.label }))}
          />
          <label className="flex flex-col gap-1.5">
            <span className="text-xs font-medium text-faint">Report name (optional)</span>
            <input
              type="text"
              value={name}
              maxLength={200}
              placeholder={type.label}
              onChange={(event) => setName(event.target.value)}
              className="rounded-md border border-line bg-surface px-3 py-2 text-sm text-ink placeholder:text-ghost focus:border-brand focus:outline-none"
            />
          </label>

          {type.usesAccounts && (
            <MultiSelect
              label="Connected accounts"
              options={accountOptions}
              selected={accountIds}
              onChange={setAccountIds}
              emptyLabel="All connected accounts"
              disabled={!canCreate}
            />
          )}
          {type.usesPlatforms && (
            <MultiSelect
              label="Platforms"
              options={platformOptions}
              selected={platforms}
              onChange={setPlatforms}
              emptyLabel="All platforms"
              disabled={!canCreate}
            />
          )}
          <MultiSelect
            label="Metrics"
            options={metricOptions}
            selected={metrics}
            onChange={setMetrics}
            emptyLabel={`Template defaults (${type.defaultMetrics.length})`}
            disabled={!canCreate}
          />
          {type.usesWebsites && (
            <MultiSelect
              label="Websites"
              options={websiteOptions}
              selected={websiteIds}
              onChange={setWebsiteIds}
              emptyLabel="All tracked websites"
              disabled={!canCreate}
            />
          )}
        </div>
        <p className="mt-3 text-xs text-ghost">
          Scope: {since || "…"} to {until || "…"} · {type.usesAccounts ? (accountIds.length ? `${accountIds.length} account(s)` : "all accounts") : "no account filter"} ·{" "}
          {type.usesPlatforms ? (platforms.length ? `${platforms.length} platform(s)` : "all platforms") : "no platform filter"} ·{" "}
          {metrics.length ? `${metrics.length} metric(s)` : `${type.defaultMetrics.length} template metric(s)`}
          {type.usesWebsites && ` · ${websiteIds.length ? `${websiteIds.length} website(s)` : "all websites"}`}
        </p>
        {format !== "PDF" && (
          <p className="mt-1 text-xs text-ghost">{REPORT_FORMAT_OPTIONS.find((option) => option.value === format)?.description}</p>
        )}
      </section>

      <section>
        <SectionHeading title="Previous reports" description="Every report is scoped to this workspace and expires automatically" />
        <div className="overflow-hidden rounded-lg border border-line bg-surface">
          {loading ? (
            <div className="p-4">
              <TableSkeleton rows={5} columns={5} />
            </div>
          ) : loadError ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 px-4 py-6 text-sm text-red-700"
            >
              <span>{loadError}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setLoadError(null);
                  setLoading(true);
                  setReloadKey((key) => key + 1);
                }}
              >
                Retry
              </Button>
            </div>
          ) : reports.length === 0 ? (
            <p className="px-4 py-8 text-center text-sm text-faint">
              No reports yet. Choose a type and generate your first export above.
            </p>
          ) : (
            <Table>
              <TableHeader>
                <TableRow>
                  <TableHead>Report</TableHead>
                  <TableHead>Status</TableHead>
                  <TableHead>Period</TableHead>
                  <TableHead>Requested by</TableHead>
                  <TableHead>Generated</TableHead>
                  <TableHead>Expires</TableHead>
                  <TableHead className="text-right">Actions</TableHead>
                </TableRow>
              </TableHeader>
              <TableBody>
                {reports.map((report) => {
                  const selected = report.id === selectedId;
                  return (
                    <TableRow key={report.id} className={cn(selected && "bg-brand/5")}>
                      <TableCell>
                        <button type="button" onClick={() => chooseReport(report.id)} className="text-left">
                          <span className="block max-w-[260px] truncate font-medium text-ink hover:text-brand">{report.name}</span>
                          <span className="mt-0.5 block text-[11px] text-faint">
                            {report.typeLabel} · {report.format} · {bytesLabel(report.sizeBytes)}
                          </span>
                        </button>
                      </TableCell>
                      <TableCell>
                        <Badge variant={STATUS_VARIANT[report.status]}>
                          {report.status === "PROCESSING" && (
                            <MetrispotLoader size="sm" decorative className="mr-1 align-middle" />
                          )}
                          {report.status.toLowerCase()}
                        </Badge>
                        {report.status === "FAILED" && report.error && (
                          <span className="mt-1 block max-w-[220px] text-[11px] text-red-600 dark:text-red-400">{report.error}</span>
                        )}
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted">{report.period}</TableCell>
                      <TableCell className="text-xs text-muted">
                        <span className="block">{report.requestedBy?.name ?? "—"}</span>
                        <span className="block text-[11px] text-ghost">{report.workspace.name}</span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted">
                        <span className="block">{dateTimeLabel(report.completedAt ?? report.createdAt)}</span>
                        <span className="block text-[11px] text-ghost">
                          {report.generationMs !== null ? `Took ${durationLabel(report.generationMs)}` : report.status === "QUEUED" ? "Waiting for worker" : "—"}
                        </span>
                      </TableCell>
                      <TableCell className="whitespace-nowrap text-xs text-muted">{dateLabel(report.expiresAt)}</TableCell>
                      <TableCell>
                        <div className="flex justify-end gap-1.5">
                          <Button type="button" size="sm" variant="ghost" onClick={() => chooseReport(report.id)}>
                            View
                          </Button>
                          <Button
                            type="button"
                            size="sm"
                            variant="outline"
                            disabled={!canExport || report.status !== "COMPLETED" || downloading === report.id}
                            aria-busy={downloading === report.id}
                            onClick={() => void handleDownload(report)}
                          >
                            {downloading === report.id ? <LoadingLabel>Downloading</LoadingLabel> : "Download"}
                          </Button>
                          {canDelete && (
                            <Button
                              type="button"
                              size="sm"
                              variant="ghost"
                              disabled={deleting === report.id}
                              aria-busy={deleting === report.id}
                              className="text-red-600 hover:text-red-700 dark:text-red-400"
                              onClick={() => void handleDelete(report)}
                            >
                              {deleting === report.id ? <LoadingLabel>Deleting</LoadingLabel> : "Delete"}
                            </Button>
                          )}
                        </div>
                      </TableCell>
                    </TableRow>
                  );
                })}
              </TableBody>
            </Table>
          )}
        </div>
      </section>

      <section>
        <SectionHeading
          title="Report preview"
          description={
            detail
              ? `${detail.name} · ${detail.format} · requested by ${detail.requestedBy?.name ?? "a workspace member"}`
              : "Select a report above to inspect its contents"
          }
        />
        <div className="rounded-lg border border-line bg-surface p-5">
          {detailLoading ? (
            <LoadingBlock label="Loading report preview" className="py-12" />
          ) : detailError ? (
            <div
              role="alert"
              className="flex flex-wrap items-center justify-between gap-3 rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700"
            >
              <span>{detailError}</span>
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => {
                  setDetailError(null);
                  setDetailLoading(true);
                  setDetailRetryKey((key) => key + 1);
                }}
              >
                Retry
              </Button>
            </div>
          ) : !detail ? (
            <p className="py-8 text-center text-sm text-faint">No report selected.</p>
          ) : detail.status === "QUEUED" || detail.status === "PROCESSING" ? (
            <LoadingBlock label={`Report is ${detail.status.toLowerCase()}`} size="sm" className="py-8">
              <span className="text-sm text-muted">
                This report is {detail.status.toLowerCase()}. It will appear automatically when the worker finishes.
              </span>
            </LoadingBlock>
          ) : detail.status === "FAILED" ? (
            <div className="rounded-md border border-red-300 bg-red-50 px-4 py-3 text-sm text-red-700 dark:border-red-500/40 dark:bg-red-500/10 dark:text-red-300">
              {detail.error ?? "The report failed to generate."}
            </div>
          ) : detail.status === "EXPIRED" ? (
            <div className="rounded-md border border-line bg-sunken px-4 py-3 text-sm text-muted">
              This report expired on {dateLabel(detail.expiresAt)}. Generate a new report to download fresh data.
            </div>
          ) : detail.document ? (
            <ReportDocumentView document={detail.document} />
          ) : (
            <p className="py-8 text-center text-sm text-faint">This report has no stored preview data.</p>
          )}
        </div>
      </section>
    </div>
  );
}
