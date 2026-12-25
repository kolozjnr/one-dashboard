"use client";

import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { errorMessage, formatDateTime, titleCase } from "@/lib/admin/display";

type Activity = {
  id: string;
  action: string;
  targetType: string;
  targetId: string | null;
  workspaceId: string | null;
  workspaceName: string | null;
  actorId: string | null;
  actorEmail: string | null;
  actorName: string | null;
  metadata: Record<string, unknown> | null;
  requestId: string | null;
  ipAddress: string | null;
  createdAt: string;
};

type ActorOption = { id: string; email: string; name: string | null };

type Result = {
  items: Activity[];
  total: number;
  page: number;
  limit: number;
  actions: string[];
  actors: ActorOption[];
};

function actionLabel(action: string): string {
  return action.replace(/[._]/g, " ").replace(/\b\w/g, (letter) => letter.toUpperCase());
}

export default function Page() {
  const [result, setResult] = useState<Result | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [action, setAction] = useState("");
  const [actorId, setActorId] = useState("");
  const [page, setPage] = useState(1);
  const [expanded, setExpanded] = useState<string | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ page: String(page), limit: "25" });
      if (appliedSearch.trim()) query.set("q", appliedSearch.trim());
      if (action) query.set("action", action);
      if (actorId) query.set("actorId", actorId);
      setResult(await apiRequest<Result>(`admin/activity-logs?${query.toString()}`));
    } catch (cause) {
      setError(errorMessage(cause, "Could not load activity logs"));
    } finally {
      setLoading(false);
    }
  }, [action, actorId, appliedSearch, page]);

  useEffect(() => {
    // Intentional request effect; load owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.limit)) : 1;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Activity logs</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Activity logs</h1>
          <p className="mt-1 text-sm text-muted">Immutable audit trail of platform and workspace changes.</p>
        </div>
        <button
          onClick={() => void load()}
          disabled={loading}
          aria-busy={loading}
          className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
        >
          {loading ? <LoadingLabel>Refreshing activity</LoadingLabel> : "Refresh"}
        </button>
      </div>

      <form
        onSubmit={(event) => {
          event.preventDefault();
          setPage(1);
          setAppliedSearch(searchInput);
        }}
        className="grid gap-3 rounded-2xl border border-line bg-surface p-4 sm:grid-cols-[1fr_200px_220px_auto]"
      >
        <input
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder="Search action, target, actor, workspace, request ID or IP"
          className="min-w-0 rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm outline-none focus:border-brand"
        />
        <select
          value={action}
          onChange={(event) => {
            setAction(event.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm outline-none focus:border-brand"
        >
          <option value="">All actions</option>
          {result?.actions.map((item) => (
            <option key={item} value={item}>
              {actionLabel(item)}
            </option>
          ))}
        </select>
        <select
          value={actorId}
          onChange={(event) => {
            setActorId(event.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm outline-none focus:border-brand"
        >
          <option value="">All actors</option>
          {result?.actors.map((item) => (
            <option key={item.id} value={item.id}>
              {item.email}
            </option>
          ))}
        </select>
        <button type="submit" className="rounded-xl bg-brand px-5 py-2.5 text-sm font-medium text-white">
          Search
        </button>
      </form>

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

      <section className="overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[860px] text-left text-xs">
            <thead className="border-b border-line bg-sunken text-[11px] font-medium uppercase tracking-wide text-faint">
              <tr>
                <th className="px-4 py-3">When</th>
                <th className="px-4 py-3">Actor</th>
                <th className="px-4 py-3">Action</th>
                <th className="px-4 py-3">Target</th>
                <th className="px-4 py-3">Workspace</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {loading && !result && (
                <tr>
                  <td colSpan={6} className="p-4">
                    <LoadingBlock label="Loading activity logs" className="py-10" />
                  </td>
                </tr>
              )}
              {result?.items.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-sm text-muted">
                    No audit entries match these filters.
                  </td>
                </tr>
              )}
              {result?.items.map((item) => {
                const hasMetadata = Boolean(item.metadata && Object.keys(item.metadata).length > 0);
                const hasDetails = hasMetadata || Boolean(item.requestId) || Boolean(item.ipAddress);
                const isExpanded = expanded === item.id;
                return (
                  <FragmentRow
                    key={item.id}
                    item={item}
                    actionLabel={actionLabel(item.action)}
                    hasDetails={hasDetails}
                    isExpanded={isExpanded}
                    onToggle={() => setExpanded(isExpanded ? null : item.id)}
                  />
                );
              })}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-xs text-muted">
          <span>
            {result ? `${result.total} total entries · Page ${result.page} of ${totalPages}` : "—"}
          </span>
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
    </div>
  );
}

function FragmentRow({
  item,
  actionLabel,
  hasDetails,
  isExpanded,
  onToggle,
}: {
  item: Activity;
  actionLabel: string;
  hasDetails: boolean;
  isExpanded: boolean;
  onToggle: () => void;
}) {
  const hasMetadata = Boolean(item.metadata && Object.keys(item.metadata).length > 0);
  return (
    <>
      <tr className="align-top hover:bg-sunken/50">
        <td className="whitespace-nowrap px-4 py-3 text-muted">{formatDateTime(item.createdAt)}</td>
        <td className="px-4 py-3">
          <div className="font-medium">{item.actorName ?? item.actorEmail ?? "System"}</div>
          {item.actorName && item.actorEmail && <div className="mt-0.5 text-[11px] text-faint">{item.actorEmail}</div>}
        </td>
        <td className="px-4 py-3">
          <span className="inline-flex rounded-full bg-sunken px-2.5 py-1 font-medium">{actionLabel}</span>
        </td>
        <td className="px-4 py-3">
          <div className="font-medium">{titleCase(item.targetType)}</div>
          {item.targetId && <div className="mt-0.5 break-all font-mono text-[10px] text-faint">{item.targetId}</div>}
        </td>
        <td className="px-4 py-3 text-muted">{item.workspaceName ?? "—"}</td>
        <td className="px-4 py-3 text-right">
          {hasDetails && (
            <button
              onClick={onToggle}
              className="rounded-lg border border-line px-2.5 py-1 text-[11px] hover:bg-sunken"
            >
              {isExpanded ? "Hide" : "Details"}
            </button>
          )}
        </td>
      </tr>
      {isExpanded && hasDetails && (
        <tr>
          <td colSpan={6} className="bg-sunken px-4 py-3">
            <div className="space-y-3">
              {(item.requestId || item.ipAddress) && (
                <dl className="grid gap-3 text-[11px] sm:grid-cols-2">
                  {item.requestId && (
                    <div>
                      <dt className="font-medium uppercase tracking-wide text-faint">Request correlation ID</dt>
                      <dd className="mt-1 break-all font-mono text-muted">{item.requestId}</dd>
                    </div>
                  )}
                  {item.ipAddress && (
                    <div>
                      <dt className="font-medium uppercase tracking-wide text-faint">Source IP address</dt>
                      <dd className="mt-1 break-all font-mono text-muted">{item.ipAddress}</dd>
                    </div>
                  )}
                </dl>
              )}
              {hasMetadata && (
                <pre className="overflow-x-auto whitespace-pre-wrap break-words rounded-xl border border-line bg-surface p-3 font-mono text-[11px] text-muted">
                  {JSON.stringify(item.metadata, null, 2)}
                </pre>
              )}
            </div>
          </td>
        </tr>
      )}
    </>
  );
}
