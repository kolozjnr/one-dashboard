"use client";

import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { errorMessage, formatMoney, titleCase } from "@/lib/admin/display";

type PlanFeature = { key: string; label: string; value: string | null };

type Plan = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  monthlyAmount: number;
  annualAmount: number | null;
  currency: string;
  interval: "MONTHLY" | "YEARLY";
  trialDays: number;
  seatLimit: number;
  maxConnectedAccounts: number;
  maxWebsites: number;
  analyticsHistoryDays: number;
  maxReportsPerMonth: number;
  maxAiRequestsPerMonth: number;
  displayOrder: number;
  isActive: boolean;
  features: PlanFeature[];
  subscriptions: number;
};

type FeatureDraft = { key: string; label: string; value: string };

type FormState = {
  key: string;
  name: string;
  description: string;
  monthlyAmount: string;
  annualAmount: string;
  currency: string;
  interval: "MONTHLY" | "YEARLY";
  trialDays: string;
  seatLimit: string;
  maxConnectedAccounts: string;
  maxWebsites: string;
  analyticsHistoryDays: string;
  maxReportsPerMonth: string;
  maxAiRequestsPerMonth: string;
  displayOrder: string;
  isActive: boolean;
  features: FeatureDraft[];
};

const emptyForm: FormState = {
  key: "",
  name: "",
  description: "",
  monthlyAmount: "0",
  annualAmount: "",
  currency: "USD",
  interval: "MONTHLY",
  trialDays: "0",
  seatLimit: "5",
  maxConnectedAccounts: "5",
  maxWebsites: "1",
  analyticsHistoryDays: "30",
  maxReportsPerMonth: "10",
  maxAiRequestsPerMonth: "100",
  displayOrder: "0",
  isActive: true,
  features: [],
};

const field = "mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand";
const labelClass = "block text-[11px] font-medium text-muted";

function toForm(plan: Plan): FormState {
  return {
    key: plan.key,
    name: plan.name,
    description: plan.description ?? "",
    monthlyAmount: String(plan.monthlyAmount),
    annualAmount: plan.annualAmount === null ? "" : String(plan.annualAmount),
    currency: plan.currency,
    interval: plan.interval,
    trialDays: String(plan.trialDays),
    seatLimit: String(plan.seatLimit),
    maxConnectedAccounts: String(plan.maxConnectedAccounts),
    maxWebsites: String(plan.maxWebsites),
    analyticsHistoryDays: String(plan.analyticsHistoryDays),
    maxReportsPerMonth: String(plan.maxReportsPerMonth),
    maxAiRequestsPerMonth: String(plan.maxAiRequestsPerMonth),
    displayOrder: String(plan.displayOrder),
    isActive: plan.isActive,
    features: plan.features.map((feature) => ({ key: feature.key, label: feature.label, value: feature.value ?? "" })),
  };
}

function intValue(value: string): number {
  return value.trim() === "" ? 0 : Number(value);
}

export default function Page() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Plan | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Plan | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [busyKind, setBusyKind] = useState<"toggle" | "delete" | null>(null);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      setPlans(await apiRequest<Plan[]>("admin/plans"));
    } catch (cause) {
      setError(errorMessage(cause, "Could not load pricing plans"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Intentional request effect; load owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  function openCreate() {
    setEditing(null);
    setForm(emptyForm);
    setFormOpen(true);
    setError("");
  }

  function openEdit(plan: Plan) {
    setEditing(plan);
    setForm(toForm(plan));
    setFormOpen(true);
    setError("");
  }

  function updateFeature(index: number, key: keyof FeatureDraft, value: string) {
    setForm((current) => ({
      ...current,
      features: current.features.map((feature, position) => (position === index ? { ...feature, [key]: value } : feature)),
    }));
  }

  async function savePlan(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const payload: Record<string, unknown> = {
        name: form.name.trim(),
        description: form.description.trim(),
        monthlyAmount: Number(form.monthlyAmount),
        currency: form.currency.toUpperCase(),
        interval: form.interval,
        trialDays: intValue(form.trialDays),
        seatLimit: intValue(form.seatLimit),
        maxConnectedAccounts: intValue(form.maxConnectedAccounts),
        maxWebsites: intValue(form.maxWebsites),
        analyticsHistoryDays: intValue(form.analyticsHistoryDays),
        maxReportsPerMonth: intValue(form.maxReportsPerMonth),
        maxAiRequestsPerMonth: intValue(form.maxAiRequestsPerMonth),
        displayOrder: intValue(form.displayOrder),
        isActive: form.isActive,
        features: form.features
          .filter((feature) => feature.key.trim() && feature.label.trim())
          .map((feature) => ({
            key: feature.key.trim(),
            label: feature.label.trim(),
            ...(feature.value.trim() ? { value: feature.value.trim() } : {}),
          })),
      };
      if (form.annualAmount.trim() !== "") payload.annualAmount = Number(form.annualAmount);
      if (!editing) payload.key = form.key.trim().toLowerCase();
      if (editing) {
        await apiRequest(`admin/plans/${editing.id}`, { method: "PATCH", body: payload });
      } else {
        await apiRequest("admin/plans", { method: "POST", body: payload });
      }
      setFormOpen(false);
      setEditing(null);
      setNotice(editing ? "Plan updated" : "Plan created");
      await load();
    } catch (cause) {
      setError(errorMessage(cause, "Could not save plan"));
    } finally {
      setSaving(false);
    }
  }

  async function toggleActive(plan: Plan) {
    setBusyId(plan.id);
    setBusyKind("toggle");
    setError("");
    setNotice("");
    try {
      await apiRequest(`admin/plans/${plan.id}`, { method: "PATCH", body: { isActive: !plan.isActive } });
      setNotice(`${plan.name} ${plan.isActive ? "disabled" : "enabled"}`);
      await load();
    } catch (cause) {
      setError(errorMessage(cause, "Could not update plan status"));
    } finally {
      setBusyId(null);
      setBusyKind(null);
    }
  }

  async function removePlan() {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    setBusyKind("delete");
    setError("");
    setNotice("");
    try {
      await apiRequest(`admin/plans/${deleteTarget.id}`, { method: "DELETE" });
      setNotice(`${deleteTarget.name} deleted`);
      setDeleteTarget(null);
      await load();
    } catch (cause) {
      setError(errorMessage(cause, "Could not delete plan"));
      setDeleteTarget(null);
    } finally {
      setBusyId(null);
      setBusyKind(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Pricing plans</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Pricing plans</h1>
          <p className="mt-1 text-sm text-muted">Manage the subscription catalog, prices, limits and included features.</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => void load()}
            disabled={loading}
            aria-busy={loading}
            className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
          >
            {loading ? <LoadingLabel>Refreshing plans</LoadingLabel> : "Refresh"}
          </button>
          <button onClick={openCreate} className="rounded-xl bg-brand px-4 py-2.5 text-xs font-medium text-white">
            New plan
          </button>
        </div>
      </div>

      {notice && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          {notice}
        </div>
      )}
      {error && !formOpen && (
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

      {loading && plans.length === 0 ? (
        <section className="rounded-2xl border border-line bg-surface">
          <LoadingBlock label="Loading pricing plans" className="py-10" />
        </section>
      ) : (
        <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-3">
          {plans.map((plan) => (
            <article key={plan.id} className={`flex flex-col rounded-2xl border bg-surface p-5 ${plan.isActive ? "border-line" : "border-dashed border-line-strong opacity-80"}`}>
              <div className="flex items-start justify-between gap-3">
                <div>
                  <div className="flex flex-wrap items-center gap-2">
                    <h2 className="text-base font-bold">{plan.name}</h2>
                    {!plan.isActive && <span className="rounded-full bg-sunken px-2 py-0.5 text-[10px] font-medium text-muted">Inactive</span>}
                  </div>
                  <p className="mt-0.5 font-mono text-[10px] text-faint">{plan.key}</p>
                </div>
                <span className="rounded-full bg-sunken px-2.5 py-1 text-[10px] font-medium text-muted">
                  {plan.subscriptions} subscription{plan.subscriptions === 1 ? "" : "s"}
                </span>
              </div>
              {plan.description && <p className="mt-2 text-xs leading-5 text-muted">{plan.description}</p>}
              <div className="mt-4">
                <span className="text-2xl font-bold">{formatMoney(plan.monthlyAmount, plan.currency)}</span>
                <span className="ml-1 text-xs text-faint">/ month</span>
                {plan.annualAmount !== null && (
                  <p className="mt-1 text-xs text-muted">
                    or {formatMoney(plan.annualAmount, plan.currency)} / year
                    {plan.annualAmount !== null && plan.annualAmount < plan.monthlyAmount * 12 ? ` · save ${formatMoney(plan.monthlyAmount * 12 - plan.annualAmount, plan.currency)}` : ""}
                  </p>
                )}
              </div>
              <dl className="mt-4 grid grid-cols-2 gap-x-3 gap-y-2 border-t border-line pt-4 text-[11px]">
                {[
                  ["Billing interval", titleCase(plan.interval)],
                  ["Trial days", plan.trialDays],
                  ["Seats", plan.seatLimit === 0 ? "Unlimited" : plan.seatLimit],
                  ["Connected accounts", plan.maxConnectedAccounts === 0 ? "Unlimited" : plan.maxConnectedAccounts],
                  ["Websites", plan.maxWebsites === 0 ? "Unlimited" : plan.maxWebsites],
                  ["Analytics history", plan.analyticsHistoryDays === 0 ? "Unlimited" : `${plan.analyticsHistoryDays} days`],
                  ["Reports / month", plan.maxReportsPerMonth === 0 ? "Unlimited" : plan.maxReportsPerMonth],
                  ["AI requests / month", plan.maxAiRequestsPerMonth === 0 ? "Unlimited" : plan.maxAiRequestsPerMonth],
                ].map(([label, value]) => (
                  <div key={String(label)}>
                    <dt className="text-faint">{label}</dt>
                    <dd className="mt-0.5 font-medium">{value}</dd>
                  </div>
                ))}
              </dl>
              {plan.features.length > 0 && (
                <div className="mt-4 flex flex-wrap gap-1.5 border-t border-line pt-4">
                  {plan.features.map((feature) => (
                    <span key={feature.key} title={feature.value ?? undefined} className="rounded-full bg-sunken px-2.5 py-1 text-[10px] text-muted">
                      {feature.label}
                      {feature.value ? `: ${feature.value}` : ""}
                    </span>
                  ))}
                </div>
              )}
              <div className="mt-auto flex flex-wrap gap-2 pt-5">
                <button onClick={() => openEdit(plan)} className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium hover:bg-sunken">
                  Edit
                </button>
                <button
                  onClick={() => void toggleActive(plan)}
                  disabled={busyId === plan.id}
                  aria-busy={busyId === plan.id && busyKind === "toggle"}
                  className="rounded-lg border border-line px-3 py-1.5 text-xs font-medium hover:bg-sunken disabled:opacity-50"
                >
                  {busyId === plan.id && busyKind === "toggle" ? (
                    <LoadingLabel>Updating</LoadingLabel>
                  ) : plan.isActive ? (
                    "Disable"
                  ) : (
                    "Enable"
                  )}
                </button>
                <button
                  onClick={() => setDeleteTarget(plan)}
                  disabled={busyId === plan.id}
                  className="rounded-lg border border-red-200 px-3 py-1.5 text-xs font-medium text-red-700 hover:bg-red-50 disabled:opacity-50"
                >
                  Delete
                </button>
              </div>
            </article>
          ))}
        </div>
      )}

      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8">
          <form onSubmit={(event) => void savePlan(event)} className="w-full max-w-3xl rounded-2xl border border-line bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-line p-5">
              <h2 className="text-lg font-bold">{editing ? `Edit ${editing.name}` : "New pricing plan"}</h2>
              <button type="button" onClick={() => setFormOpen(false)} className="rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-sunken">
                Close
              </button>
            </div>
            <div className="max-h-[70vh] space-y-5 overflow-y-auto p-5">
              {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">{error}</div>}
              <div className="grid gap-4 sm:grid-cols-2">
                <label className={labelClass}>
                  Plan key
                  <input
                    value={form.key}
                    onChange={(event) => setForm({ ...form, key: event.target.value })}
                    disabled={Boolean(editing)}
                    required
                    pattern="[a-z][a-z0-9-]{1,79}"
                    placeholder="professional"
                    className={`${field} disabled:opacity-60`}
                  />
                  <span className="mt-1 block text-[10px] text-faint">Lowercase letters, numbers and dashes; cannot change later.</span>
                </label>
                <label className={labelClass}>
                  Display name
                  <input value={form.name} onChange={(event) => setForm({ ...form, name: event.target.value })} required minLength={2} maxLength={120} className={field} />
                </label>
              </div>
              <label className={labelClass}>
                Description
                <textarea value={form.description} onChange={(event) => setForm({ ...form, description: event.target.value })} rows={2} maxLength={1000} className={field} />
              </label>
              <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
                <label className={labelClass}>
                  Monthly amount
                  <input type="number" min="0" step="0.01" value={form.monthlyAmount} onChange={(event) => setForm({ ...form, monthlyAmount: event.target.value })} required className={field} />
                </label>
                <label className={labelClass}>
                  Annual amount
                  <input type="number" min="0" step="0.01" value={form.annualAmount} onChange={(event) => setForm({ ...form, annualAmount: event.target.value })} placeholder="Optional" className={field} />
                </label>
                <label className={labelClass}>
                  Currency
                  <input value={form.currency} onChange={(event) => setForm({ ...form, currency: event.target.value.toUpperCase() })} required minLength={3} maxLength={3} className={field} />
                </label>
                <label className={labelClass}>
                  Billing interval
                  <select value={form.interval} onChange={(event) => setForm({ ...form, interval: event.target.value as FormState["interval"] })} className={field}>
                    <option value="MONTHLY">Monthly</option>
                    <option value="YEARLY">Yearly</option>
                  </select>
                </label>
              </div>
              <div className="grid gap-4 sm:grid-cols-3 lg:grid-cols-4">
                {(
                  [
                    ["trialDays", "Trial days"],
                    ["seatLimit", "Seat limit (0 = unlimited)"],
                    ["maxConnectedAccounts", "Connected accounts"],
                    ["maxWebsites", "Websites"],
                    ["analyticsHistoryDays", "Analytics history (days)"],
                    ["maxReportsPerMonth", "Reports / month"],
                    ["maxAiRequestsPerMonth", "AI requests / month"],
                    ["displayOrder", "Display order"],
                  ] as [keyof FormState, string][]
                ).map(([name, label]) => (
                  <label key={name} className={labelClass}>
                    {label}
                    <input
                      type="number"
                      min="0"
                      step="1"
                      value={form[name] as string}
                      onChange={(event) => setForm({ ...form, [name]: event.target.value })}
                      required
                      className={field}
                    />
                  </label>
                ))}
              </div>
              <label className="flex items-center gap-2 text-xs font-medium">
                <input type="checkbox" checked={form.isActive} onChange={(event) => setForm({ ...form, isActive: event.target.checked })} />
                Active and available in the public catalog
              </label>

              <div>
                <div className="flex items-center justify-between">
                  <div>
                    <h3 className="text-sm font-bold">Plan features</h3>
                    <p className="text-[11px] text-faint">Displayed on the public pricing page.</p>
                  </div>
                  <button
                    type="button"
                    onClick={() => setForm({ ...form, features: [...form.features, { key: "", label: "", value: "" }] })}
                    className="rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-sunken"
                  >
                    Add feature
                  </button>
                </div>
                <div className="mt-3 space-y-2">
                  {form.features.length === 0 && <p className="rounded-xl border border-dashed border-line p-4 text-center text-xs text-faint">No features added.</p>}
                  {form.features.map((feature, index) => (
                    <div key={index} className="grid gap-2 rounded-xl border border-line bg-sunken/40 p-3 sm:grid-cols-[1fr_1fr_1fr_auto]">
                      <input value={feature.key} onChange={(event) => updateFeature(index, "key", event.target.value)} placeholder="Key" className={field} />
                      <input value={feature.label} onChange={(event) => updateFeature(index, "label", event.target.value)} placeholder="Label" className={field} />
                      <input value={feature.value} onChange={(event) => updateFeature(index, "value", event.target.value)} placeholder="Value (optional)" className={field} />
                      <button
                        type="button"
                        onClick={() => setForm({ ...form, features: form.features.filter((_, position) => position !== index) })}
                        className="rounded-lg border border-red-200 px-3 py-2 text-xs text-red-700"
                      >
                        Remove
                      </button>
                    </div>
                  ))}
                </div>
              </div>
            </div>
            <div className="flex justify-end gap-2 border-t border-line p-5">
              <button type="button" onClick={() => setFormOpen(false)} className="rounded-xl border border-line px-4 py-2.5 text-xs font-medium">
                Cancel
              </button>
              <button
                type="submit"
                disabled={saving}
                aria-busy={saving}
                className="rounded-xl bg-brand px-5 py-2.5 text-xs font-medium text-white disabled:opacity-50"
              >
                {saving ? (
                  <LoadingLabel>{editing ? "Saving changes" : "Creating plan"}</LoadingLabel>
                ) : editing ? (
                  "Save changes"
                ) : (
                  "Create plan"
                )}
              </button>
            </div>
          </form>
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 z-[60] grid place-items-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-5 shadow-2xl">
            <h2 className="text-base font-bold">Delete {deleteTarget.name}?</h2>
            <p className="mt-2 text-xs leading-5 text-muted">
              This permanently removes the plan. Plans referenced by existing subscriptions cannot be deleted; disable them instead.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button onClick={() => setDeleteTarget(null)} className="rounded-xl border border-line px-4 py-2 text-xs font-medium">
                Cancel
              </button>
              <button
                onClick={() => void removePlan()}
                disabled={busyId === deleteTarget.id}
                aria-busy={busyId === deleteTarget.id && busyKind === "delete"}
                className="rounded-xl bg-red-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                {busyId === deleteTarget.id && busyKind === "delete" ? (
                  <LoadingLabel>Deleting plan</LoadingLabel>
                ) : (
                  "Delete plan"
                )}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
