"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { errorMessage, formatDateTime, titleCase } from "@/lib/admin/display";

type Provider = {
  id: string;
  key: string;
  name: string;
  category: string;
  platform: string | null;
  isEnabled: boolean;
  config: Record<string, unknown> | null;
  accounts: number;
  updatedAt: string;
};

type ProviderDetail = Provider & {
  platformLabel: string;
  supportedAccountTypes: string[];
  selectedAccountTypes: string[];
  availableMetrics: string[];
  enabledMetrics: string[];
  configuration: {
    enabled: boolean;
    runtimeConfigured: boolean;
    accountTypesConfigured: boolean;
    metricsConfigured: boolean;
  };
};

type Capabilities = {
  providerId: string;
  key: string;
  platform: string | null;
  availability: Record<string, number>;
  observedMetrics: string[];
  availableMetrics: string[];
  enabledMetrics: string[];
  accountsByStatus: Record<string, number>;
};

type CreateForm = { key: string; name: string; category: string; isEnabled: boolean; config: string };

const emptyCreate: CreateForm = { key: "", name: "", category: "Social", isEnabled: false, config: "{}" };
const field = "mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand";
const labelClass = "block text-[11px] font-medium text-muted";

export default function Page() {
  const [providers, setProviders] = useState<Provider[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [search, setSearch] = useState("");
  const [categoryFilter, setCategoryFilter] = useState("");
  const [statusFilter, setStatusFilter] = useState("");
  const [busyId, setBusyId] = useState<string | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<ProviderDetail | null>(null);
  const [capabilities, setCapabilities] = useState<Capabilities | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detailNotice, setDetailNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionKind, setActionKind] = useState<"update" | "toggle" | "accountTypes" | "metrics" | "create" | null>(null);
  const detailRequestRef = useRef(0);
  const [editName, setEditName] = useState("");
  const [editCategory, setEditCategory] = useState("");
  const [editConfig, setEditConfig] = useState("{}");
  const [accountTypes, setAccountTypes] = useState<string[]>([]);
  const [metrics, setMetrics] = useState<string[]>([]);
  const [createOpen, setCreateOpen] = useState(false);
  const [createForm, setCreateForm] = useState<CreateForm>(emptyCreate);
  const [createError, setCreateError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setProviders(await apiRequest<Provider[]>("admin/integrations"));
    } catch (cause) {
      setError(errorMessage(cause, "Could not load integrations"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Intentional request effect; load owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const categories = useMemo(
    () => [...new Set(providers.map((provider) => provider.category))].sort(),
    [providers],
  );

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase();
    return providers.filter((provider) => {
      if (categoryFilter && provider.category !== categoryFilter) return false;
      if (statusFilter === "enabled" && !provider.isEnabled) return false;
      if (statusFilter === "disabled" && provider.isEnabled) return false;
      if (q && !`${provider.name} ${provider.key} ${provider.category} ${provider.platform ?? ""}`.toLowerCase().includes(q)) return false;
      return true;
    });
  }, [categoryFilter, providers, search, statusFilter]);

  function applyDetail(next: ProviderDetail) {
    setDetail(next);
    setEditName(next.name);
    setEditCategory(next.category);
    setEditConfig(JSON.stringify(next.config ?? {}, null, 2));
    setAccountTypes(next.selectedAccountTypes);
    setMetrics(next.enabledMetrics);
  }

  const loadDetail = useCallback(async (id: string) => {
    const requestId = ++detailRequestRef.current;
    setDetailLoading(true);
    setDetailError("");
    try {
      const [provider, caps] = await Promise.all([
        apiRequest<ProviderDetail>(`admin/integrations/${id}`),
        apiRequest<Capabilities>(`admin/integrations/${id}/capabilities`).catch(() => null),
      ]);
      if (requestId !== detailRequestRef.current) return;
      applyDetail(provider);
      setCapabilities(caps);
      setError("");
    } catch (cause) {
      if (requestId !== detailRequestRef.current) return;
      const text = errorMessage(cause, "Could not load integration details");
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
    setCapabilities(null);
    setDetailLoading(false);
    setDetailError("");
    setDetailNotice("");
  }

  function openDetail(id: string) {
    setDetailId(id);
    setDetail(null);
    setCapabilities(null);
    setError("");
    setDetailError("");
    setDetailNotice("");
    setDetailLoading(true);
    void loadDetail(id);
  }

  async function toggleEnabled(provider: Provider) {
    setBusyId(provider.id);
    setError("");
    setNotice("");
    try {
      await apiRequest(`admin/integrations/${provider.id}/${provider.isEnabled ? "disable" : "enable"}`, { method: "POST" });
      setNotice(`${provider.name} ${provider.isEnabled ? "disabled" : "enabled"}`);
      await load();
    } catch (cause) {
      setError(errorMessage(cause, "Could not update integration status"));
    } finally {
      setBusyId(null);
    }
  }

  async function updateProvider() {
    if (!detail) return;
    setBusy(true);
    setActionKind("update");
    setDetailError("");
    setDetailNotice("");
    try {
      let config: unknown;
      try {
        config = JSON.parse(editConfig || "{}");
      } catch {
        throw new Error("Configuration must be valid JSON");
      }
      if (typeof config !== "object" || config === null || Array.isArray(config)) {
        throw new Error("Configuration must be a JSON object");
      }
      await apiRequest(`admin/integrations/${detail.id}`, {
        method: "PATCH",
        body: { name: editName.trim(), category: editCategory.trim(), config },
      });
      await Promise.all([loadDetail(detail.id), load()]);
      setDetailNotice("Integration settings saved");
    } catch (cause) {
      setDetailError(errorMessage(cause, "Could not update integration"));
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  }

  async function toggleDetailEnabled() {
    if (!detail) return;
    setBusy(true);
    setActionKind("toggle");
    setDetailError("");
    setDetailNotice("");
    try {
      await apiRequest(`admin/integrations/${detail.id}/${detail.isEnabled ? "disable" : "enable"}`, { method: "POST" });
      await loadDetail(detail.id);
      await load();
      setDetailNotice(detail.isEnabled ? "Integration disabled" : "Integration enabled");
    } catch (cause) {
      setDetailError(errorMessage(cause, "Could not update integration status"));
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  }

  async function saveAccountTypes() {
    if (!detail) return;
    setBusy(true);
    setActionKind("accountTypes");
    setDetailError("");
    setDetailNotice("");
    try {
      const next = await apiRequest<ProviderDetail>(`admin/integrations/${detail.id}/account-types`, {
        method: "PUT",
        body: { accountTypes },
      });
      applyDetail(next);
      setDetailNotice("Account types saved");
      await load();
    } catch (cause) {
      setDetailError(errorMessage(cause, "Could not save account types"));
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  }

  async function saveMetrics() {
    if (!detail) return;
    setBusy(true);
    setActionKind("metrics");
    setDetailError("");
    setDetailNotice("");
    try {
      const next = await apiRequest<ProviderDetail>(`admin/integrations/${detail.id}/metrics`, {
        method: "PUT",
        body: { metrics },
      });
      applyDetail(next);
      setDetailNotice("Metrics saved");
      await load();
    } catch (cause) {
      setDetailError(errorMessage(cause, "Could not save metrics"));
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  }

  async function createProvider(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setActionKind("create");
    setCreateError("");
    try {
      let config: unknown = {};
      try {
        config = JSON.parse(createForm.config || "{}");
      } catch {
        throw new Error("Configuration must be valid JSON");
      }
      if (typeof config !== "object" || config === null || Array.isArray(config)) {
        throw new Error("Configuration must be a JSON object");
      }
      await apiRequest("admin/integrations", {
        method: "POST",
        body: {
          key: createForm.key.trim().toLowerCase(),
          name: createForm.name.trim(),
          category: createForm.category.trim(),
          isEnabled: createForm.isEnabled,
          config,
        },
      });
      setCreateOpen(false);
      setCreateForm(emptyCreate);
      setNotice("Integration provider created");
      await load();
    } catch (cause) {
      setCreateError(errorMessage(cause, "Could not create integration"));
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  }

  function toggleFromList(list: string[], value: string, setter: (next: string[]) => void) {
    setter(list.includes(value) ? list.filter((item) => item !== value) : [...list, value]);
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Integrations</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Social integrations</h1>
          <p className="mt-1 text-sm text-muted">Configure which providers and metrics are available to subscriber workspaces.</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => void load()}
            disabled={loading}
            aria-busy={loading}
            className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
          >
            {loading ? <LoadingLabel>Refreshing providers</LoadingLabel> : "Refresh"}
          </button>
          <button
            onClick={() => {
              setCreateOpen(true);
              setCreateForm(emptyCreate);
              setCreateError("");
            }}
            className="rounded-xl bg-brand px-4 py-2.5 text-xs font-medium text-white"
          >
            New provider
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

      <div className="grid gap-3 rounded-2xl border border-line bg-surface p-4 sm:grid-cols-[1fr_180px_160px]">
        <input
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          placeholder="Search provider name or key"
          className="min-w-0 rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm outline-none focus:border-brand"
        />
        <select
          value={categoryFilter}
          onChange={(event) => setCategoryFilter(event.target.value)}
          className="rounded-xl border border-line bg-surface px-3 py-2.5 text-sm outline-none focus:border-brand"
        >
          <option value="">All categories</option>
          {categories.map((category) => (
            <option key={category} value={category}>
              {category}
            </option>
          ))}
        </select>
        <select
          value={statusFilter}
          onChange={(event) => setStatusFilter(event.target.value)}
          className="rounded-xl border border-line bg-surface px-3 py-2.5 text-sm outline-none focus:border-brand"
        >
          <option value="">All statuses</option>
          <option value="enabled">Enabled</option>
          <option value="disabled">Disabled</option>
        </select>
      </div>

      {loading && providers.length === 0 ? (
        <section className="rounded-2xl border border-line bg-surface">
          <LoadingBlock label="Loading integrations" className="py-10" />
        </section>
      ) : filtered.length === 0 ? (
        <p className="rounded-2xl border border-line bg-surface p-10 text-center text-sm text-muted">No integration providers match these filters.</p>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {filtered.map((provider) => {
            const configured = provider.config && Object.keys(provider.config).length > 0;
            return (
              <article key={provider.id} className="flex flex-col rounded-2xl border border-line bg-surface p-5">
                <div className="flex items-start justify-between gap-3">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <h2 className="text-base font-bold">{provider.name}</h2>
                      <span
                        className={`rounded-full px-2.5 py-1 text-[10px] font-medium ${
                          provider.isEnabled ? "bg-emerald-50 text-emerald-700" : "bg-sunken text-muted"
                        }`}
                      >
                        {provider.isEnabled ? "Enabled" : "Disabled"}
                      </span>
                    </div>
                    <p className="mt-0.5 font-mono text-[10px] text-faint">
                      {provider.key} · {provider.category}
                    </p>
                  </div>
                  <span className="rounded-full bg-sunken px-2.5 py-1 text-[10px] font-medium text-muted">
                    {provider.accounts} account{provider.accounts === 1 ? "" : "s"}
                  </span>
                </div>
                <dl className="mt-4 grid grid-cols-2 gap-3 border-t border-line pt-4 text-[11px]">
                  <div>
                    <dt className="text-faint">Platform</dt>
                    <dd className="mt-0.5 font-medium">{provider.platform ?? "Custom"}</dd>
                  </div>
                  <div>
                    <dt className="text-faint">Runtime config</dt>
                    <dd className="mt-0.5 font-medium">{configured ? "Configured" : "Not configured"}</dd>
                  </div>
                  <div>
                    <dt className="text-faint">Updated</dt>
                    <dd className="mt-0.5 font-medium">{formatDateTime(provider.updatedAt)}</dd>
                  </div>
                </dl>
                <div className="mt-auto flex flex-wrap gap-2 pt-5">
                  <button onClick={() => openDetail(provider.id)} className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium hover:bg-sunken">
                    Manage
                  </button>
                  <button
                    onClick={() => void toggleEnabled(provider)}
                    disabled={busyId === provider.id}
                    aria-busy={busyId === provider.id}
                    className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium hover:bg-sunken disabled:opacity-50"
                  >
                    {busyId === provider.id ? (
                      <LoadingLabel>Updating</LoadingLabel>
                    ) : provider.isEnabled ? (
                      "Disable"
                    ) : (
                      "Enable"
                    )}
                  </button>
                </div>
              </article>
            );
          })}
        </div>
      )}

      {createOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8">
          <form onSubmit={(event) => void createProvider(event)} className="w-full max-w-2xl rounded-2xl border border-line bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-line p-5">
              <h2 className="text-lg font-bold">New integration provider</h2>
              <button type="button" onClick={() => setCreateOpen(false)} className="rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-sunken">
                Close
              </button>
            </div>
            <div className="space-y-4 p-5">
              {createError && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">{createError}</div>}
              <div className="grid gap-4 sm:grid-cols-3">
                <label className={labelClass}>
                  Provider key
                  <input
                    value={createForm.key}
                    onChange={(event) => setCreateForm({ ...createForm, key: event.target.value.toLowerCase() })}
                    required
                    pattern="[a-z0-9_-]{2,80}"
                    placeholder="instagram"
                    className={`${field} font-mono`}
                  />
                </label>
                <label className={labelClass}>
                  Display name
                  <input value={createForm.name} onChange={(event) => setCreateForm({ ...createForm, name: event.target.value })} required minLength={2} maxLength={120} placeholder="Instagram" className={field} />
                </label>
                <label className={labelClass}>
                  Category
                  <input value={createForm.category} onChange={(event) => setCreateForm({ ...createForm, category: event.target.value })} required maxLength={80} className={field} />
                </label>
              </div>
              <label className="flex items-center gap-2 text-xs font-medium">
                <input type="checkbox" checked={createForm.isEnabled} onChange={(event) => setCreateForm({ ...createForm, isEnabled: event.target.checked })} />
                Enable immediately for subscriber connections
              </label>
              <label className={labelClass}>
                Initial configuration (JSON object)
                <textarea
                  value={createForm.config}
                  onChange={(event) => setCreateForm({ ...createForm, config: event.target.value })}
                  rows={5}
                  spellCheck={false}
                  className={`${field} font-mono text-xs`}
                />
                <span className="mt-1 block text-[10px] text-faint">Optional provider configuration. Account types and metrics are managed separately after creation.</span>
              </label>
            </div>
            <div className="flex justify-end gap-2 border-t border-line p-5">
              <button type="button" onClick={() => setCreateOpen(false)} className="rounded-xl border border-line px-4 py-2.5 text-xs font-medium">
                Cancel
              </button>
              <button
                type="submit"
                disabled={busy}
                aria-busy={actionKind === "create"}
                className="rounded-xl bg-brand px-5 py-2.5 text-xs font-medium text-white disabled:opacity-50"
              >
                {actionKind === "create" ? <LoadingLabel>Creating provider</LoadingLabel> : "Create provider"}
              </button>
            </div>
          </form>
        </div>
      )}

      {detailId && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8">
          <div className="w-full max-w-4xl rounded-2xl border border-line bg-surface shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-line p-5">
              <div>
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="text-lg font-bold">{detail?.name ?? "Integration details"}</h2>
                  {detail && (
                    <span className={`rounded-full px-2.5 py-1 text-[11px] font-medium ${detail.isEnabled ? "bg-emerald-50 text-emerald-700" : "bg-sunken text-muted"}`}>
                      {detail.isEnabled ? "Enabled" : "Disabled"}
                    </span>
                  )}
                </div>
                {detail ? (
                  <p className="mt-1 text-xs text-muted">
                    {detail.key} · {detail.category} · {detail.accounts} connected account{detail.accounts === 1 ? "" : "s"}
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-muted">Loading provider record</p>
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
                <LoadingBlock label="Loading integration details" className="py-10" />
              ) : detail ? (
                <>
              {detailLoading && !busy && (
                <LoadingLabel className="text-xs text-muted">Refreshing provider details</LoadingLabel>
              )}

              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => void toggleDetailEnabled()}
                  disabled={busy}
                  aria-busy={actionKind === "toggle"}
                  className="rounded-xl border border-line px-3 py-2 text-xs font-medium disabled:opacity-50"
                >
                  {actionKind === "toggle" ? (
                    <LoadingLabel>Updating status</LoadingLabel>
                  ) : detail.isEnabled ? (
                    "Disable provider"
                  ) : (
                    "Enable provider"
                  )}
                </button>
              </div>

              <section>
                <h3 className="text-sm font-bold">Provider details</h3>
                <div className="mt-2 grid gap-3 sm:grid-cols-2">
                  <label className={labelClass}>
                    Display name
                    <input value={editName} onChange={(event) => setEditName(event.target.value)} minLength={2} maxLength={120} className={field} />
                  </label>
                  <label className={labelClass}>
                    Category
                    <input value={editCategory} onChange={(event) => setEditCategory(event.target.value)} maxLength={80} className={field} />
                  </label>
                </div>
                <label className={`${labelClass} mt-3`}>
                  Configuration JSON
                  <textarea value={editConfig} onChange={(event) => setEditConfig(event.target.value)} rows={6} spellCheck={false} className={`${field} font-mono text-xs`} />
                  <span className="mt-1 block text-[10px] text-faint">
                    Saved values are merged into the existing provider configuration. Use the sections below to manage account types and metrics.
                  </span>
                </label>
                <button
                  onClick={() => void updateProvider()}
                  disabled={busy || editName.trim().length < 2}
                  aria-busy={actionKind === "update"}
                  className="mt-3 rounded-xl bg-brand px-4 py-2.5 text-xs font-medium text-white disabled:opacity-50"
                >
                  {actionKind === "update" ? <LoadingLabel>Saving details</LoadingLabel> : "Save provider details"}
                </button>
              </section>

              <section className="rounded-xl border border-line p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold">Supported account types</h3>
                    <p className="mt-0.5 text-[11px] text-faint">Types subscribers can connect for this provider.</p>
                  </div>
                  <button
                    onClick={() => void saveAccountTypes()}
                    disabled={busy}
                    aria-busy={actionKind === "accountTypes"}
                    className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                  >
                    {actionKind === "accountTypes" ? (
                      <LoadingLabel>Saving account types</LoadingLabel>
                    ) : (
                      "Save account types"
                    )}
                  </button>
                </div>
                {detail.supportedAccountTypes.length === 0 ? (
                  <p className="mt-3 text-xs text-muted">This custom provider has no registered account types.</p>
                ) : (
                  <div className="mt-3 flex flex-wrap gap-3">
                    {detail.supportedAccountTypes.map((type) => (
                      <label key={type} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs">
                        <input
                          type="checkbox"
                          checked={accountTypes.includes(type)}
                          onChange={() => toggleFromList(accountTypes, type, setAccountTypes)}
                        />
                        {titleCase(type)}
                      </label>
                    ))}
                  </div>
                )}
              </section>

              <section className="rounded-xl border border-line p-4">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-bold">Enabled metrics</h3>
                    <p className="mt-0.5 text-[11px] text-faint">Metrics collected for accounts connected to this provider.</p>
                  </div>
                  <button
                    onClick={() => void saveMetrics()}
                    disabled={busy}
                    aria-busy={actionKind === "metrics"}
                    className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium disabled:opacity-50"
                  >
                    {actionKind === "metrics" ? <LoadingLabel>Saving metrics</LoadingLabel> : "Save metrics"}
                  </button>
                </div>
                {detail.availableMetrics.length === 0 ? (
                  <p className="mt-3 text-xs text-muted">This custom provider has no registered metrics.</p>
                ) : (
                  <div className="mt-3 grid max-h-64 gap-2 overflow-y-auto pr-1 sm:grid-cols-2 lg:grid-cols-3">
                    {detail.availableMetrics.map((metric) => (
                      <label key={metric} className="flex items-center gap-2 rounded-lg border border-line px-3 py-2 text-xs">
                        <input
                          type="checkbox"
                          checked={metrics.includes(metric)}
                          onChange={() => toggleFromList(metrics, metric, setMetrics)}
                        />
                        <span className="truncate font-mono text-[10px]">{metric}</span>
                      </label>
                    ))}
                  </div>
                )}
              </section>

              <section className="rounded-xl border border-line p-4">
                <h3 className="text-sm font-bold">Observed capabilities</h3>
                {capabilities ? (
                  <div className="mt-3 space-y-3 text-xs">
                    <div className="flex flex-wrap gap-2">
                      {Object.entries(capabilities.availability).length === 0 && <span className="text-muted">No capability reports yet.</span>}
                      {Object.entries(capabilities.availability).map(([key, value]) => (
                        <span key={key} className="rounded-full bg-sunken px-2.5 py-1 text-[10px] text-muted">
                          {titleCase(key)}: {value}
                        </span>
                      ))}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {Object.entries(capabilities.accountsByStatus).map(([key, value]) => (
                        <span key={key} className="rounded-full bg-sunken px-2.5 py-1 text-[10px] text-muted">
                          Accounts {titleCase(key)}: {value}
                        </span>
                      ))}
                    </div>
                    <div>
                      <span className="text-[11px] font-medium text-muted">Observed metrics</span>
                      <p className="mt-1 font-mono text-[10px] text-faint">
                        {capabilities.observedMetrics.length ? capabilities.observedMetrics.join(", ") : "None observed yet"}
                      </p>
                    </div>
                  </div>
                ) : (
                  <p className="mt-2 text-xs text-muted">Capability data is unavailable for this provider.</p>
                )}
              </section>
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
