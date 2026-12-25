"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";

type SystemSettings = {
  defaultCurrency: string;
  defaultTimezone: string;
  defaultLanguage: string;
  registrationEnabled: boolean;
  maintenanceMode: boolean;
  freePlanEnabled: boolean;
  defaultPlanKey: string;
  defaultTheme: string;
};

type PlanOption = { key: string; name: string; currency: string; amount: number };

type SettingsResponse = {
  system: SystemSettings;
  plans: PlanOption[];
  themes: string[];
  branding: { brandName: string; primaryColor: string; supportEmail: string; publicUrl: string };
};

const input = "mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-sm outline-none focus:border-brand";

export default function Page() {
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [draft, setDraft] = useState<SystemSettings | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const controllerRef = useRef<AbortController | null>(null);

  const load = useCallback(async () => {
    controllerRef.current?.abort();
    const controller = new AbortController();
    controllerRef.current = controller;
    setLoading(true);
    setError("");
    try {
      const result = await apiRequest<SettingsResponse>("admin/platform-settings", {
        signal: controller.signal,
      });
      if (controller.signal.aborted) return;
      setData(result);
      setDraft(result.system);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setError(cause instanceof Error ? cause.message : "Could not load platform settings");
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

  const update = <K extends keyof SystemSettings>(key: K, value: SystemSettings[K]) => {
    setDraft((current) => (current ? { ...current, [key]: value } : current));
  };

  async function save() {
    if (!draft) return;
    setBusy(true);
    setError("");
    try {
      const system = await apiRequest<SystemSettings>("admin/platform-settings/system", {
        method: "PATCH",
        body: {
          defaultCurrency: draft.defaultCurrency,
          defaultTimezone: draft.defaultTimezone,
          defaultLanguage: draft.defaultLanguage,
          registrationEnabled: draft.registrationEnabled,
          maintenanceMode: draft.maintenanceMode,
          freePlanEnabled: draft.freePlanEnabled,
          defaultPlanKey: draft.defaultPlanKey,
          defaultTheme: draft.defaultTheme,
        },
      });
      setDraft(system);
      setData((current) => (current ? { ...current, system } : current));
      setNotice("System settings saved");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save system settings");
    } finally {
      setBusy(false);
    }
  }

  if (!draft || !data) {
    return (
      <section className="space-y-4">
        <h1 className="text-2xl font-bold">System Settings</h1>
        {error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-xs text-red-800"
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
        ) : (
          <LoadingBlock
            label="Loading system settings"
            className="rounded-2xl border border-line bg-surface py-16"
          />
        )}
      </section>
    );
  }

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Settings</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">System Settings</h1>
          <p className="mt-1 text-sm text-muted">Configure platform defaults, registration, maintenance mode and plan behavior.</p>
        </div>
        <div className="flex gap-2">
          <button disabled={busy} onClick={() => setDraft(data.system)} className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs disabled:opacity-50">Discard changes</button>
          <button disabled={busy} onClick={() => void save()} aria-busy={busy} className="rounded-xl bg-brand px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-50">{busy ? <LoadingLabel>Saving settings</LoadingLabel> : "Save settings"}</button>
        </div>
      </div>
      {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">{error}</div>}

      <div className="grid gap-5 xl:grid-cols-2">
        <Card title="Regional defaults" description="Applied to new workspaces, billing displays and localized dates.">
          <div className="grid gap-4 sm:grid-cols-2">
            <label className="text-xs font-medium">
              Default currency
              <input maxLength={3} value={draft.defaultCurrency} onChange={(e) => update("defaultCurrency", e.target.value.toUpperCase())} className={input} placeholder="USD" />
              <span className="mt-1 block text-[10px] font-normal text-faint">Three-letter ISO 4217 code</span>
            </label>
            <label className="text-xs font-medium">
              Default language
              <input maxLength={35} value={draft.defaultLanguage} onChange={(e) => update("defaultLanguage", e.target.value)} className={input} placeholder="en" />
              <span className="mt-1 block text-[10px] font-normal text-faint">Language tag such as en or en-US</span>
            </label>
            <label className="text-xs font-medium sm:col-span-2">
              Default timezone
              <input maxLength={100} value={draft.defaultTimezone} onChange={(e) => update("defaultTimezone", e.target.value)} className={input} placeholder="UTC" />
              <span className="mt-1 block text-[10px] font-normal text-faint">IANA timezone name such as UTC or Africa/Lagos</span>
            </label>
            <label className="text-xs font-medium">
              Default theme
              <select value={draft.defaultTheme} onChange={(e) => update("defaultTheme", e.target.value)} className={input}>
                {data.themes.map((theme) => <option key={theme} value={theme}>{theme.charAt(0).toUpperCase() + theme.slice(1)}</option>)}
              </select>
            </label>
            <label className="text-xs font-medium">
              Default subscription plan
              <select value={draft.defaultPlanKey} onChange={(e) => update("defaultPlanKey", e.target.value)} className={input}>
                {data.plans.map((plan) => <option key={plan.key} value={plan.key}>{plan.name} ({plan.key})</option>)}
              </select>
              <span className="mt-1 block text-[10px] font-normal text-faint">Zero-cost plans are provisioned on registration.</span>
            </label>
          </div>
        </Card>

        <Card title="Access &amp; availability" description="Control sign-ups, plan availability and platform maintenance.">
          <div className="space-y-3">
            <Toggle label="Registration enabled" hint="When off, new sign-ups are refused with REGISTRATION_DISABLED." checked={draft.registrationEnabled} onChange={(value) => update("registrationEnabled", value)} />
            <Toggle label="Free plan enabled" hint="When off, the free plan is hidden from the catalog and new workspaces no longer receive its entitlements." checked={draft.freePlanEnabled} onChange={(value) => update("freePlanEnabled", value)} />
            <Toggle label="Maintenance mode" hint="Subscriber APIs return 503 MAINTENANCE_MODE. Sign-in, admin, public branding and health checks stay available so administrators can turn it off." checked={draft.maintenanceMode} onChange={(value) => update("maintenanceMode", value)} />
          </div>
          {!draft.freePlanEnabled && draft.defaultPlanKey === "free" && <p className="mt-4 rounded-lg border border-amber-300 bg-amber-50 p-3 text-xs text-amber-800">Choose a non-free default plan before saving with the free plan disabled.</p>}
        </Card>

        <Card title="Platform branding" description="Logo, colors and public contact details are managed on the branding page.">
          <dl className="space-y-2 text-xs">
            <div className="flex justify-between border-b border-line pb-2"><dt className="text-faint">Brand name</dt><dd className="font-medium">{data.branding.brandName}</dd></div>
            <div className="flex justify-between border-b border-line pb-2"><dt className="text-faint">Primary color</dt><dd className="flex items-center gap-2"><span className="h-4 w-4 rounded border border-line" style={{ background: data.branding.primaryColor }} />{data.branding.primaryColor}</dd></div>
            <div className="flex justify-between border-b border-line pb-2"><dt className="text-faint">Support email</dt><dd>{data.branding.supportEmail}</dd></div>
            <div className="flex justify-between"><dt className="text-faint">Public URL</dt><dd className="max-w-64 truncate">{data.branding.publicUrl}</dd></div>
          </dl>
          <Link href="/admin/branding" className="mt-4 inline-block rounded-lg border border-line px-3 py-2 text-xs">Manage branding</Link>
        </Card>

        <Card title="Plan catalog" description="Active plans available for default plan selection and feature availability.">
          <ul className="divide-y divide-line text-xs">
            {data.plans.map((plan) => (
              <li key={plan.key} className="flex items-center justify-between py-2">
                <span><b>{plan.name}</b> <span className="text-faint">({plan.key})</span></span>
                <span className="text-muted">{plan.amount === 0 ? "Free" : `${plan.currency} ${plan.amount}`}</span>
              </li>
            ))}
          </ul>
          <p className="mt-3 text-[10px] leading-4 text-faint">Edit pricing and limits from the Pricing page. Feature availability per plan lives on the Features page.</p>
        </Card>
      </div>

      {notice && <div className="fixed bottom-5 right-5 z-50 rounded-xl bg-ink px-4 py-3 text-sm text-surface shadow-xl">{notice}<button onClick={() => setNotice("")} className="ml-4">×</button></div>}
    </section>
  );
}

function Card({ title, description, children }: { title: string; description: string; children: React.ReactNode }) {
  return (
    <section className="rounded-2xl border border-line bg-surface p-5">
      <h2 className="text-sm font-semibold">{title}</h2>
      <p className="mt-1 text-[11px] leading-4 text-muted">{description}</p>
      <div className="mt-4">{children}</div>
    </section>
  );
}

function Toggle({ label, hint, checked, onChange }: { label: string; hint: string; checked: boolean; onChange: (value: boolean) => void }) {
  return (
    <label className="flex cursor-pointer items-start justify-between gap-4 rounded-xl border border-line p-3">
      <span>
        <b className="block text-xs font-semibold">{label}</b>
        <span className="mt-1 block text-[10px] leading-4 text-muted">{hint}</span>
      </span>
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} className="mt-1 h-4 w-4 accent-orange-600" />
    </label>
  );
}
