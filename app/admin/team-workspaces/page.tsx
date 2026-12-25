"use client";

import Link from "next/link";
import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { errorMessage, formatDate, titleCase } from "@/lib/admin/display";

type WorkspaceRow = {
  id: string;
  name: string;
  slug: string;
  status: string;
  ownerName: string;
  ownerEmail: string;
  createdAt: string;
  members: number;
  connectedAccounts: number;
  plan: string;
  subscriptionStatus: string;
};

type Result = { items: WorkspaceRow[]; total: number };

export default function Page() {
  const [result, setResult] = useState<Result | null>(null);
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
      const next = await apiRequest<Result>("admin/subscribers?limit=100", {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setResult(next);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(errorMessage(cause, "Could not load customer workspaces"));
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

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Team workspaces</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Team workspaces</h1>
          <p className="mt-1 text-sm text-muted">Customer workspaces across the platform. Manage status and subscription details from Subscribers.</p>
        </div>
        <Link href="/admin/subscribers" className="rounded-xl bg-brand px-4 py-2.5 text-xs font-medium text-white">
          Open subscribers
        </Link>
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

      <section className="overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="flex items-center justify-between border-b border-line px-4 py-3 text-xs text-muted">
          <span>
            {result
              ? `Showing up to 100 of ${result.total} workspaces`
              : loading
                ? <LoadingLabel>Loading workspaces</LoadingLabel>
                : "No workspaces loaded"}
          </span>
          <button
            onClick={() => void load()}
            disabled={loading}
            aria-busy={loading}
            className="rounded-lg border border-line px-3 py-1.5 disabled:opacity-50"
          >
            {loading ? <LoadingLabel>Refreshing</LoadingLabel> : "Refresh"}
          </button>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left text-xs">
            <thead className="border-b border-line bg-sunken text-[11px] font-medium uppercase tracking-wide text-faint">
              <tr>
                <th className="px-4 py-3">Workspace</th>
                <th className="px-4 py-3">Owner</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Plan</th>
                <th className="px-4 py-3">Subscription</th>
                <th className="px-4 py-3">Members / accounts</th>
                <th className="px-4 py-3">Created</th>
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {loading && !result && (
                <tr>
                  <td colSpan={7}>
                    <LoadingBlock label="Loading workspaces" className="py-10" />
                  </td>
                </tr>
              )}
              {!loading && !error && result?.items.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-sm text-muted">
                    No customer workspaces found.
                  </td>
                </tr>
              )}
              {result?.items.map((workspace) => (
                <tr key={workspace.id} className="hover:bg-sunken/50">
                  <td className="px-4 py-3">
                    <div className="font-semibold">{workspace.name}</div>
                    <div className="mt-0.5 text-[11px] text-faint">{workspace.slug}</div>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium">{workspace.ownerName}</div>
                    <div className="mt-0.5 text-[11px] text-muted">{workspace.ownerEmail}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex rounded-full px-2.5 py-1 font-medium ${
                        workspace.status === "ACTIVE" ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
                      }`}
                    >
                      {titleCase(workspace.status)}
                    </span>
                  </td>
                  <td className="px-4 py-3 font-medium">{workspace.plan}</td>
                  <td className="px-4 py-3 text-muted">{titleCase(workspace.subscriptionStatus)}</td>
                  <td className="px-4 py-3 text-muted">
                    {workspace.members} / {workspace.connectedAccounts}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted">{formatDate(workspace.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>
    </div>
  );
}
