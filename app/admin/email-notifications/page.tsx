"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel, MetrispotLoader } from "@/components/ui/metrispot-loader";
import { errorMessage } from "@/lib/admin/display";

type Provider = { key: string; name: string; configured: boolean; missing: string[]; implemented: boolean };
type Template = {
  eventKey: string;
  category: string;
  categoryLabel: string;
  label: string;
  description: string;
  subject: string;
  body: string;
  defaultSubject: string;
  defaultBody: string;
  enabled: boolean;
  customized: boolean;
  emailEnabled: boolean;
  inAppEnabled: boolean;
  locked: boolean;
  securityCritical: boolean;
  variables: string[];
  updatedAt: string | null;
};
type Settings = {
  items: Template[];
  categories: { key: string; label: string }[];
  providers: { active: string; providers: Provider[] };
  outbox: {
    pending: number;
    processing: number;
    sent: number;
    failed: number;
    recentFailures: {
      id: string;
      eventKey: string;
      recipient: string;
      lastError: string | null;
      attempts: number;
      updatedAt: string;
    }[];
  };
};

const input = "w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-sm outline-none focus:border-brand";

export default function Page() {
  const [data, setData] = useState<Settings | null>(null);
  const [draft, setDraft] = useState<Template | null>(null);
  const [filter, setFilter] = useState("ALL");
  const [search, setSearch] = useState("");
  const [loading, setLoading] = useState(true);
  const [busyKind, setBusyKind] = useState<string | null>(null);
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
      const settings = await apiRequest<Settings>("admin/notifications/templates", {
        signal: controller.signal,
      });
      if (!controller.signal.aborted) setData(settings);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(errorMessage(cause, "Could not load notification settings"));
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

  const templates = useMemo(
    () =>
      (data?.items ?? []).filter(
        (item) =>
          (filter === "ALL" || item.category === filter) &&
          `${item.label} ${item.subject} ${item.eventKey}`.toLowerCase().includes(search.toLowerCase()),
      ),
    [data, filter, search],
  );

  async function saveTemplate() {
    if (!draft) return;
    setBusyKind("template");
    setError("");
    setNotice("");
    try {
      await apiRequest(`admin/notifications/templates/${encodeURIComponent(draft.eventKey)}`, {
        method: "PATCH",
        body: { subject: draft.subject, body: draft.body, enabled: draft.enabled },
      });
      setDraft(null);
      setNotice("Notification template saved");
      await reload();
    } catch (cause) {
      setError(errorMessage(cause, "Could not save template"));
    } finally {
      setBusyKind(null);
    }
  }

  async function setChannel(item: Template, channel: "emailEnabled" | "inAppEnabled", value: boolean) {
    if (!data || busy) return;
    setBusyKind(`channel:${item.eventKey}:${channel}`);
    setError("");
    setNotice("");
    const next = data.items.map((row) => (row.eventKey === item.eventKey ? { ...row, [channel]: value } : row));
    setData({ ...data, items: next });
    try {
      await apiRequest("admin/notifications/types", {
        method: "PATCH",
        body: {
          types: next.map((row) => ({
            eventKey: row.eventKey,
            emailEnabled: row.emailEnabled,
            inAppEnabled: row.inAppEnabled,
          })),
        },
      });
      await reload();
    } catch (cause) {
      const message = errorMessage(cause, "Could not update notification types");
      await reload();
      setError(message);
    } finally {
      setBusyKind(null);
    }
  }

  async function chooseProvider(provider: string) {
    if (busy) return;
    setBusyKind(`provider:${provider}`);
    setError("");
    setNotice("");
    try {
      await apiRequest("admin/notifications/providers", { method: "PATCH", body: { provider } });
      await reload();
      setNotice("Email provider selection saved");
    } catch (cause) {
      setError(errorMessage(cause, "Could not select provider"));
    } finally {
      setBusyKind(null);
    }
  }

  async function retryDelivery(id: string) {
    if (busy) return;
    setBusyKind(`retry:${id}`);
    setError("");
    setNotice("");
    try {
      await apiRequest(`admin/notifications/outbox/${id}/retry`, { method: "POST" });
      await reload();
      setNotice("Delivery queued for retry");
    } catch (cause) {
      setError(errorMessage(cause, "Could not retry delivery"));
    } finally {
      setBusyKind(null);
    }
  }

  async function resetTemplate(item: Template) {
    if (busy) return;
    setBusyKind(`reset:${item.eventKey}`);
    setError("");
    setNotice("");
    try {
      await apiRequest(`admin/notifications/templates/${encodeURIComponent(item.eventKey)}/reset`, {
        method: "POST",
      });
      await reload();
      setNotice("Template restored to its default");
    } catch (cause) {
      setError(errorMessage(cause, "Could not reset template"));
    } finally {
      setBusyKind(null);
    }
  }

  const activeProvider = data?.providers.providers.find((provider) => provider.key === data.providers.active);

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="mb-2 text-xs text-faint">Platform administration · Communication</p>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Email Notifications</h1>
          <p className="mt-1 text-sm text-muted">Manage notification templates, delivery channels, provider setup, and failed email jobs.</p>
        </div>
        <button
          type="button"
          onClick={() => void reload()}
          disabled={loading || busy}
          aria-busy={loading}
          className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
        >
          {loading ? <LoadingLabel>Refreshing notifications</LoadingLabel> : "Refresh"}
        </button>
      </div>

      {notice && (
        <div role="status" className="flex items-center justify-between gap-3 rounded-xl border border-emerald-200 bg-emerald-50 px-4 py-3 text-sm text-emerald-800">
          <span>{notice}</span>
          <button type="button" onClick={() => setNotice("")} aria-label="Dismiss notification">×</button>
        </div>
      )}

      {error && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"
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
          <LoadingBlock label="Loading notification settings" className="py-16" />
        </section>
      ) : data ? (
        <>
          <div className="grid gap-4 xl:grid-cols-2">
            <section className="rounded-2xl border border-line bg-surface p-5">
              <div className="flex flex-wrap items-start justify-between gap-3">
                <div>
                  <h2 className="font-semibold">Email provider</h2>
                  <p className="mt-1 text-xs text-muted">Adapters stay disabled until the provider is implemented and credentials are present.</p>
                </div>
                <span className="rounded-full bg-sunken px-3 py-1.5 text-xs">
                  {activeProvider?.name ?? data.providers.active} · {activeProvider?.implemented && activeProvider.configured ? "Ready" : "Setup needed"}
                </span>
              </div>
              <div className="mt-4 grid gap-3 sm:grid-cols-2">
                {data.providers.providers.map((provider) => {
                  const savingProvider = busyKind === `provider:${provider.key}`;
                  return (
                    <label key={provider.key} className="flex cursor-pointer items-start gap-3 rounded-xl border border-line p-3">
                      <input
                        type="radio"
                        name="provider"
                        value={provider.key}
                        checked={provider.key === data.providers.active}
                        disabled={busy}
                        onChange={() => void chooseProvider(provider.key)}
                        className="mt-1 accent-orange-600"
                      />
                      <span className="min-w-0">
                        <b className="flex items-center gap-2 text-sm">
                          {provider.name}
                          {savingProvider && <MetrispotLoader size="sm" decorative />}
                        </b>
                        <span className="mt-1 block text-[11px] text-muted">
                          {provider.implemented
                            ? provider.configured
                              ? "Credentials configured"
                              : `Missing: ${provider.missing.join(", ")}`
                            : `Adapter pending · ${provider.configured ? "credentials present" : `missing ${provider.missing.join(", ")}`}`}
                        </span>
                      </span>
                    </label>
                  );
                })}
              </div>
              <p className="mt-3 text-[11px] text-faint">Configure credentials on the backend service: SMTP_URL, EMAIL_FROM, RESEND_API_KEY, POSTMARK_SERVER_TOKEN, AWS_REGION, AWS_ACCESS_KEY_ID, AWS_SECRET_ACCESS_KEY.</p>
            </section>

            <section className="rounded-2xl border border-line bg-surface p-5">
              <h2 className="font-semibold">Email outbox</h2>
              <div className="mt-4 grid grid-cols-2 gap-3 sm:grid-cols-4">
                {[
                  ["Pending", data.outbox.pending],
                  ["Processing", data.outbox.processing],
                  ["Sent", data.outbox.sent],
                  ["Failed", data.outbox.failed],
                ].map(([label, count]) => (
                  <div key={String(label)} className="rounded-xl bg-sunken p-3">
                    <span className="block text-xs text-muted">{label}</span>
                    <b className="mt-1 block text-xl">{count}</b>
                  </div>
                ))}
              </div>
              {data.outbox.recentFailures.length > 0 && (
                <div className="mt-4 space-y-2">
                  <h3 className="text-xs font-semibold">Recent failures</h3>
                  {data.outbox.recentFailures.map((failure) => {
                    const retrying = busyKind === `retry:${failure.id}`;
                    return (
                      <div key={failure.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-line p-3 text-xs">
                        <span className="min-w-0">
                          <b className="block">{failure.eventKey} · {failure.recipient}</b>
                          <span className="text-muted">{failure.lastError ?? "Delivery failed"}</span>
                        </span>
                        <button
                          type="button"
                          disabled={busy}
                          aria-busy={retrying}
                          onClick={() => void retryDelivery(failure.id)}
                          className="rounded-lg border border-line px-3 py-1.5 disabled:opacity-50"
                        >
                          {retrying ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
                        </button>
                      </div>
                    );
                  })}
                </div>
              )}
            </section>
          </div>

          <div className="grid grid-cols-2 gap-3 sm:grid-cols-4">
            {[
              ["Notification types", data.items.length],
              ["Enabled templates", data.items.filter((item) => item.enabled).length],
              ["Email enabled", data.items.filter((item) => item.emailEnabled).length],
              ["In-app enabled", data.items.filter((item) => item.inAppEnabled).length],
            ].map(([label, count]) => (
              <div key={String(label)} className="rounded-xl border border-line bg-surface p-3">
                <p className="text-[10px] text-faint">{label}</p>
                <b className="mt-1 block text-lg">{count}</b>
              </div>
            ))}
          </div>

          <div className="overflow-hidden rounded-2xl border border-line bg-surface">
            <div className="flex flex-col gap-3 border-b border-line p-4">
              <input
                value={search}
                onChange={(event) => setSearch(event.target.value)}
                placeholder="Search notification types..."
                className={input}
              />
              <div className="flex flex-wrap gap-2">
                <button
                  type="button"
                  onClick={() => setFilter("ALL")}
                  className={`rounded-lg border px-3 py-2 text-[10px] ${filter === "ALL" ? "border-brand bg-brand/5 text-brand" : "border-line text-muted"}`}
                >
                  All categories
                </button>
                {data.categories.map((category) => (
                  <button
                    key={category.key}
                    type="button"
                    onClick={() => setFilter(category.key)}
                    className={`rounded-lg border px-3 py-2 text-[10px] ${filter === category.key ? "border-brand bg-brand/5 text-brand" : "border-line text-muted"}`}
                  >
                    {category.label}
                  </button>
                ))}
              </div>
            </div>
            <div className="overflow-x-auto">
              <table className="w-full min-w-[1050px] text-left">
                <thead className="bg-sunken/70 text-[10px] uppercase tracking-wider text-faint">
                  <tr>
                    {["Notification type", "Category", "Email", "In app", "Template", "Last updated"].map((header) => (
                      <th key={header} className="px-4 py-3">{header}</th>
                    ))}
                  </tr>
                </thead>
                <tbody className="divide-y divide-line">
                  {templates.map((item) => {
                    const emailSaving = busyKind === `channel:${item.eventKey}:emailEnabled`;
                    const inAppSaving = busyKind === `channel:${item.eventKey}:inAppEnabled`;
                    const resetting = busyKind === `reset:${item.eventKey}`;
                    return (
                      <tr key={item.eventKey} className="text-xs">
                        <td className="px-4 py-3">
                          <b className="block">{item.label}</b>
                          <span className="text-[10px] text-faint">{item.description}</span>
                          <code className="mt-1 block text-[10px] text-faint">{item.eventKey}</code>
                        </td>
                        <td className="px-4 py-3">{item.categoryLabel}</td>
                        <td className="px-4 py-3">
                          <span className="inline-flex items-center gap-1.5" aria-busy={emailSaving}>
                            <input
                              aria-label={`${item.label} email delivery`}
                              type="checkbox"
                              checked={item.emailEnabled}
                              disabled={item.locked || busy}
                              onChange={(event) => void setChannel(item, "emailEnabled", event.target.checked)}
                              className="accent-orange-600"
                            />
                            {emailSaving && <MetrispotLoader size="sm" decorative />}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <span className="inline-flex items-center gap-1.5" aria-busy={inAppSaving}>
                            <input
                              aria-label={`${item.label} in-app delivery`}
                              type="checkbox"
                              checked={item.inAppEnabled}
                              disabled={item.locked || busy}
                              onChange={(event) => void setChannel(item, "inAppEnabled", event.target.checked)}
                              className="accent-orange-600"
                            />
                            {inAppSaving && <MetrispotLoader size="sm" decorative />}
                          </span>
                        </td>
                        <td className="px-4 py-3">
                          <div className="flex gap-2">
                            <button
                              type="button"
                              disabled={busy}
                              onClick={() => setDraft({ ...item })}
                              className="rounded-lg border border-line px-3 py-2 disabled:opacity-50"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              disabled={busy}
                              aria-busy={resetting}
                              onClick={() => void resetTemplate(item)}
                              className="rounded-lg border border-line px-3 py-2 disabled:opacity-50"
                            >
                              {resetting ? <LoadingLabel>Resetting</LoadingLabel> : "Reset"}
                            </button>
                          </div>
                        </td>
                        <td className="px-4 py-3 text-muted">
                          {item.updatedAt ? new Date(item.updatedAt).toLocaleString() : item.customized ? "Customized" : "Built in"}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
              {!templates.length && <p className="p-8 text-center text-sm text-muted">No notification types match.</p>}
            </div>
          </div>

          {draft && (
            <div
              className="fixed inset-0 z-50 flex justify-end bg-black/40"
              onMouseDown={(event) => {
                if (event.target === event.currentTarget && !busy) setDraft(null);
              }}
            >
              <aside className="flex h-full w-full max-w-2xl flex-col overflow-y-auto bg-surface shadow-2xl">
                <header className="sticky top-0 flex items-center justify-between border-b border-line bg-surface p-5">
                  <div>
                    <p className="text-xs text-faint">{draft.categoryLabel}</p>
                    <h2 className="font-bold">Edit {draft.label}</h2>
                  </div>
                  <button
                    type="button"
                    disabled={busy}
                    onClick={() => setDraft(null)}
                    className="rounded-lg border border-line px-3 py-2 disabled:opacity-50"
                  >
                    Close ×
                  </button>
                </header>
                <div className="space-y-5 p-5">
                  <label className="block text-xs font-medium">
                    Email subject
                    <input
                      disabled={busyKind === "template"}
                      maxLength={300}
                      value={draft.subject}
                      onChange={(event) => setDraft({ ...draft, subject: event.target.value })}
                      className={`${input} mt-2`}
                    />
                  </label>
                  <label className="block text-xs font-medium">
                    Email body
                    <textarea
                      disabled={busyKind === "template"}
                      rows={16}
                      maxLength={20000}
                      value={draft.body}
                      onChange={(event) => setDraft({ ...draft, body: event.target.value })}
                      className={`${input} mt-2 font-mono text-xs leading-5`}
                    />
                  </label>
                  <div>
                    <p className="text-xs font-semibold">Available placeholders</p>
                    <div className="mt-2 flex flex-wrap gap-2">
                      {draft.variables.map((variable) => (
                        <button
                          key={variable}
                          type="button"
                          disabled={busyKind === "template"}
                          onClick={() =>
                            setDraft({
                              ...draft,
                              body: `${draft.body}${draft.body.endsWith("\n") || !draft.body ? "" : "\n"}{{${variable}}}`,
                            })
                          }
                          className="rounded-lg border border-line bg-sunken px-2 py-1 font-mono text-[10px] disabled:opacity-50"
                        >
                          {`{{${variable}}}`}
                        </button>
                      ))}
                    </div>
                  </div>
                  <label className="flex items-center gap-2 text-xs">
                    <input
                      type="checkbox"
                      checked={draft.enabled}
                      disabled={draft.locked || busyKind === "template"}
                      onChange={(event) => setDraft({ ...draft, enabled: event.target.checked })}
                      className="accent-orange-600"
                    />
                    Template enabled {draft.locked && "(required for account security)"}
                  </label>
                  <div className="flex justify-between border-t border-line pt-4">
                    <button
                      type="button"
                      disabled={busy}
                      onClick={() => setDraft({ ...draft, subject: draft.defaultSubject, body: draft.defaultBody, enabled: true })}
                      className="rounded-lg border border-line px-3 py-2 text-xs disabled:opacity-50"
                    >
                      Restore default
                    </button>
                    <button
                      type="button"
                      disabled={busy || !draft.subject.trim() || !draft.body.trim()}
                      aria-busy={busyKind === "template"}
                      onClick={() => void saveTemplate()}
                      className="rounded-lg bg-brand px-4 py-2 text-xs font-semibold text-white disabled:opacity-40"
                    >
                      {busyKind === "template" ? <LoadingLabel>Saving template</LoadingLabel> : "Save template"}
                    </button>
                  </div>
                </div>
              </aside>
            </div>
          )}
        </>
      ) : null}
    </section>
  );
}
