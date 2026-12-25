"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { errorMessage } from "@/lib/admin/display";

type FeatureOverride = {
  workspaceId: string;
  workspaceName: string;
  enabled: boolean;
  reason: string | null;
  updatedAt: string;
};

type Feature = {
  key: string;
  name: string;
  description: string;
  enabled: boolean;
  planKeys: string[];
  defaultEnabled: boolean;
  defaultPlans: string[];
  updatedAt: string | null;
  overrides: FeatureOverride[];
};

type FeatureData = {
  features: Feature[];
  plans: { key: string; name: string; isActive: boolean }[];
  workspaces: { id: string; name: string; slug: string }[];
};

type OverrideDraft = { featureKey: string; workspaceId: string; enabled: boolean; reason: string };

const input = "mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-xs outline-none focus:border-brand";

export default function Page() {
  const [data, setData] = useState<FeatureData | null>(null);
  const [loading, setLoading] = useState(true);
  const [busyKind, setBusyKind] = useState<string | null>(null);
  const [override, setOverride] = useState<OverrideDraft | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const controllerRef = useRef<AbortController | null>(null);
  const busy = busyKind !== null;

  const reload = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setError("");
    try {
      const result = await apiRequest<FeatureData>("admin/features", {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setData(result);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(errorMessage(cause, "Could not load feature flags"));
      }
    } finally {
      if (!controller.signal.aborted) setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Intentional request effect; reload owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void reload();
    return () => controllerRef.current?.abort();
  }, [reload]);

  async function updateGlobal(feature: Feature, change: { enabled?: boolean; planKeys?: string[] }) {
    setBusyKind(`global:${feature.key}`);
    setError("");
    setNotice("");
    try {
      await apiRequest(`admin/features/${feature.key}`, { method: "PATCH", body: change });
      await reload();
      setNotice(`${feature.name} updated`);
    } catch (cause) {
      setError(errorMessage(cause, "Could not update feature flag"));
    } finally {
      setBusyKind(null);
    }
  }

  function togglePlan(feature: Feature, planKey: string, checked: boolean) {
    const next = checked ? [...new Set([...feature.planKeys, planKey])] : feature.planKeys.filter((key) => key !== planKey);
    void updateGlobal(feature, { planKeys: next });
  }

  async function saveOverride() {
    if (!override?.workspaceId || override.reason.trim().length < 4) {
      setError("Choose a workspace and provide a justification of at least 4 characters.");
      return;
    }
    setBusyKind("override");
    setError("");
    setNotice("");
    try {
      await apiRequest(`admin/features/${override.featureKey}/workspaces/${override.workspaceId}`, {
        method: "PUT",
        body: { enabled: override.enabled, reason: override.reason.trim() },
      });
      await reload();
      setOverride(null);
      setNotice("Workspace override saved");
    } catch (cause) {
      setError(errorMessage(cause, "Could not save workspace override"));
    } finally {
      setBusyKind(null);
    }
  }

  async function removeOverride(featureKey: string, workspaceId: string, workspaceName: string) {
    setBusyKind(`remove:${featureKey}:${workspaceId}`);
    setError("");
    setNotice("");
    try {
      await apiRequest(`admin/features/${featureKey}/workspaces/${workspaceId}`, { method: "DELETE" });
      await reload();
      setNotice(`Removed override for ${workspaceName}`);
    } catch (cause) {
      setError(errorMessage(cause, "Could not remove workspace override"));
    } finally {
      setBusyKind(null);
    }
  }

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Features</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Feature Flags</h1>
          <p className="mt-1 text-sm text-muted">Control product features independently from the integration catalogue. Resolution order: workspace override, then global switch plus plan availability.</p>
        </div>
        <button
          type="button"
          onClick={() => void reload()}
          disabled={loading || busy}
          aria-busy={loading}
          className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
        >
          {loading ? <LoadingLabel>Refreshing features</LoadingLabel> : "Refresh"}
        </button>
      </div>

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-800"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void reload()}
            disabled={loading}
            className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
          >
            {loading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
          </button>
        </div>
      )}

      {loading && !data ? (
        <section className="rounded-2xl border border-line bg-surface">
          <LoadingBlock label="Loading feature flags" className="py-16" />
        </section>
      ) : data ? (
        <div className="grid gap-4">
          {data.features.map((feature) => (
            <section key={feature.key} className="rounded-2xl border border-line bg-surface p-5">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div className="min-w-64 flex-1">
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-sm font-semibold">{feature.name}</h2>
                    <code className="rounded bg-sunken px-1.5 py-0.5 text-[10px] text-faint">{feature.key}</code>
                    <span className={`rounded-full px-2 py-0.5 text-[10px] ${feature.enabled ? "bg-emerald-50 text-emerald-700" : "bg-sunken text-muted"}`}>{feature.enabled ? "Enabled globally" : "Disabled globally"}</span>
                    {busyKind === `global:${feature.key}` && (
                      <LoadingLabel className="text-[10px] text-muted">Saving flag</LoadingLabel>
                    )}
                  </div>
                  <p className="mt-1 text-xs text-muted">{feature.description}</p>
                </div>
                <label className="flex cursor-pointer items-center gap-2 text-xs font-medium">
                  <input disabled={busy} type="checkbox" checked={feature.enabled} onChange={(e) => void updateGlobal(feature, { enabled: e.target.checked })} className="h-4 w-4 accent-orange-600" />
                  Global feature status
                </label>
              </div>

              <div className="mt-4 rounded-xl border border-line p-3">
                <p className="text-[10px] font-semibold uppercase tracking-wider text-faint">Plan availability</p>
                <p className="mt-1 text-[10px] text-faint">When disabled globally, no plan receives the feature unless a workspace override enables it.</p>
                <div className="mt-3 flex flex-wrap gap-2">
                  {data.plans.map((plan) => {
                    const checked = feature.planKeys.includes(plan.key);
                    return (
                      <label key={plan.key} className={`flex cursor-pointer items-center gap-2 rounded-lg border px-3 py-1.5 text-xs ${checked ? "border-brand bg-brand/5 text-brand" : "border-line text-muted"}`}>
                        <input disabled={busy} type="checkbox" checked={checked} onChange={(e) => togglePlan(feature, plan.key, e.target.checked)} className="accent-orange-600" />
                        {plan.name}
                        {!plan.isActive && <span className="text-[10px] text-faint">(inactive)</span>}
                      </label>
                    );
                  })}
                </div>
                <p className="mt-2 text-[10px] text-faint">Defaults: {feature.defaultPlans.join(", ") || "no plans"} · default {feature.defaultEnabled ? "enabled" : "disabled"}.</p>
              </div>

              <div className="mt-4">
                <div className="flex items-center justify-between gap-2">
                  <p className="text-xs font-semibold">Workspace overrides <span className="font-normal text-faint">({feature.overrides.length})</span></p>
                  <button disabled={busy || !data.workspaces.length} onClick={() => setOverride({ featureKey: feature.key, workspaceId: data.workspaces[0]?.id ?? "", enabled: true, reason: "" })} className="rounded-lg border border-line px-3 py-1.5 text-[11px] disabled:opacity-50">Add workspace override</button>
                </div>
                {feature.overrides.length > 0 && (
                  <ul className="mt-2 divide-y divide-line rounded-xl border border-line text-xs">
                    {feature.overrides.map((item) => {
                      const removing = busyKind === `remove:${feature.key}:${item.workspaceId}`;
                      return (
                        <li key={item.workspaceId} className="flex flex-wrap items-center justify-between gap-2 p-3">
                          <div className="min-w-48 flex-1">
                            <span className="font-medium">{item.workspaceName}</span>
                            <span className={`ml-2 rounded-full px-2 py-0.5 text-[10px] ${item.enabled ? "bg-emerald-50 text-emerald-700" : "bg-sunken text-muted"}`}>{item.enabled ? "Forced on" : "Forced off"}</span>
                            <p className="mt-1 text-[10px] text-muted">Reason: {item.reason ?? "—"}</p>
                          </div>
                          <div className="flex gap-2">
                            <button disabled={busy} onClick={() => setOverride({ featureKey: feature.key, workspaceId: item.workspaceId, enabled: item.enabled, reason: item.reason ?? "" })} className="rounded-lg border border-line px-2.5 py-1.5 text-[11px] disabled:opacity-50">Edit</button>
                            <button
                              disabled={busy}
                              aria-busy={removing}
                              onClick={() => void removeOverride(feature.key, item.workspaceId, item.workspaceName)}
                              className="rounded-lg border border-red-200 px-2.5 py-1.5 text-[11px] text-red-600 disabled:opacity-50"
                            >
                              {removing ? <LoadingLabel>Removing</LoadingLabel> : "Remove"}
                            </button>
                          </div>
                        </li>
                      );
                    })}
                  </ul>
                )}
                {override?.featureKey === feature.key && (
                  <div className="mt-3 rounded-xl border border-line bg-sunken/40 p-3">
                    <div className="grid gap-3 sm:grid-cols-[1fr_160px]">
                      <label className="text-[10px] font-medium text-faint">
                        Workspace
                        <select disabled={busy} value={override.workspaceId} onChange={(e) => setOverride({ ...override, workspaceId: e.target.value })} className={input}>
                          {data.workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name} ({workspace.slug})</option>)}
                        </select>
                      </label>
                      <label className="text-[10px] font-medium text-faint">
                        Override state
                        <select disabled={busy} value={override.enabled ? "on" : "off"} onChange={(e) => setOverride({ ...override, enabled: e.target.value === "on" })} className={input}>
                          <option value="on">Force enable</option>
                          <option value="off">Force disable</option>
                        </select>
                      </label>
                    </div>
                    <label className="mt-3 block text-[10px] font-medium text-faint">
                      Justification (required, 4–500 characters)
                      <input disabled={busy} maxLength={500} value={override.reason} onChange={(e) => setOverride({ ...override, reason: e.target.value })} className={input} placeholder="e.g. Enterprise pilot approved by product" />
                    </label>
                    <div className="mt-3 flex justify-end gap-2">
                      <button disabled={busy} onClick={() => setOverride(null)} className="rounded-lg border border-line px-3 py-1.5 text-[11px] disabled:opacity-50">Cancel</button>
                      <button
                        disabled={busy}
                        aria-busy={busyKind === "override"}
                        onClick={() => void saveOverride()}
                        className="rounded-lg bg-brand px-3 py-1.5 text-[11px] font-semibold text-white disabled:opacity-50"
                      >
                        {busyKind === "override" ? <LoadingLabel>Saving override</LoadingLabel> : "Save override"}
                      </button>
                    </div>
                  </div>
                )}
              </div>
            </section>
          ))}
        </div>
      ) : null}

      {notice && <div role="status" className="fixed bottom-5 right-5 z-50 rounded-xl bg-ink px-4 py-3 text-sm text-surface shadow-xl">{notice}<button onClick={() => setNotice("")} className="ml-4">×</button></div>}
    </section>
  );
}
