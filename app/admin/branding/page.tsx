"use client";

import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";

type AssetKind = "logo" | "lightLogo" | "darkLogo" | "favicon";

type Branding = {
  brandName: string;
  logoUrl: string | null;
  lightLogoUrl: string | null;
  darkLogoUrl: string | null;
  faviconUrl: string | null;
  description: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  supportEmail: string;
  publicUrl: string;
  updatedAt: string | null;
};

type SettingsResponse = {
  branding: Branding;
  limits: { assetMaxBytes: number; assetKinds: string[] };
};

type UploadResult = { asset: { fileName: string; url: string; kind: AssetKind; size: number }; branding: Branding };

const assetFields: {
  kind: AssetKind;
  field: "logoUrl" | "lightLogoUrl" | "darkLogoUrl" | "faviconUrl";
  label: string;
  hint: string;
}[] = [
  { kind: "logo", field: "logoUrl", label: "Primary logo", hint: "Main brand mark used across the product." },
  { kind: "lightLogo", field: "lightLogoUrl", label: "Light mode logo", hint: "Shown on light backgrounds. PNG, JPEG, WebP or sanitized SVG." },
  { kind: "darkLogo", field: "darkLogoUrl", label: "Dark mode logo", hint: "Shown on dark backgrounds. PNG, JPEG, WebP or sanitized SVG." },
  { kind: "favicon", field: "faviconUrl", label: "Favicon", hint: "Square image, 8x8 to 1024x1024. PNG, ICO, WebP or sanitized SVG." },
];

const input = "mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-sm outline-none focus:border-brand";
const assetSrc = (url: string | null) => (url ? url.replace(/^\/api\/v1\//, "/api/backend/") : "");

export default function Page() {
  const [data, setData] = useState<SettingsResponse | null>(null);
  const [draft, setDraft] = useState<Branding | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [uploading, setUploading] = useState<AssetKind | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const result = await apiRequest<SettingsResponse>("admin/platform-settings");
      setData(result);
      setDraft(result.branding);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load branding settings");
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Intentional request effect; load owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const set = <K extends keyof Branding>(key: K, value: Branding[K]) => {
    setDraft((current) => (current ? { ...current, [key]: value } : current));
  };

  async function save() {
    if (!draft) return;
    setBusy(true);
    setError("");
    try {
      const branding = await apiRequest<Branding>("admin/platform-settings/branding", {
        method: "PUT",
        body: {
          brandName: draft.brandName,
          logoUrl: draft.logoUrl,
          lightLogoUrl: draft.lightLogoUrl,
          darkLogoUrl: draft.darkLogoUrl,
          faviconUrl: draft.faviconUrl,
          description: draft.description,
          primaryColor: draft.primaryColor,
          secondaryColor: draft.secondaryColor,
          accentColor: draft.accentColor,
          supportEmail: draft.supportEmail,
          publicUrl: draft.publicUrl,
        },
      });
      setDraft(branding);
      setData((current) => (current ? { ...current, branding } : current));
      setNotice("Branding saved");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save branding");
    } finally {
      setBusy(false);
    }
  }

  async function upload(kind: AssetKind, field: (typeof assetFields)[number]["field"], file: File | undefined) {
    if (!file) return;
    setUploading(kind);
    setError("");
    try {
      const form = new FormData();
      form.append("kind", kind);
      form.append("file", file);
      const result = await apiRequest<UploadResult>("admin/platform-settings/branding/assets", { method: "POST", body: form });
      setDraft((current) => (current ? { ...current, [field]: result.branding[field] } : current));
      setData((current) => (current ? { ...current, branding: result.branding } : current));
      setNotice(`${kind} uploaded`);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not upload image");
    } finally {
      setUploading(null);
    }
  }

  if (!draft) {
    return (
      <section className="space-y-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Branding</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Branding &amp; Appearance</h1>
          <p className="mt-1 text-sm text-muted">Manage the visual identity shown across the platform.</p>
        </div>
        {error && !loading ? (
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
        ) : (
          <section className="rounded-2xl border border-line bg-surface">
            <LoadingBlock label="Loading branding settings" className="py-16" />
          </section>
        )}
      </section>
    );
  }

  const logoPreview = assetSrc(draft.lightLogoUrl ?? draft.logoUrl);

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Branding</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Branding &amp; Appearance</h1>
          <p className="mt-1 text-sm text-muted">Manage the visual identity shown across the platform.</p>
        </div>
        <div className="flex gap-2">
          <button disabled={busy} onClick={() => data && setDraft(data.branding)} className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs disabled:opacity-50">Discard changes</button>
          <button disabled={busy} aria-busy={busy} onClick={() => void save()} className="rounded-xl bg-brand px-4 py-2.5 text-xs font-semibold text-white disabled:opacity-50">{busy ? <LoadingLabel>Saving changes</LoadingLabel> : "Save changes"}</button>
        </div>
      </div>
      {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">{error}</div>}

      <div className="grid gap-5 xl:grid-cols-[1fr_1fr]">
        <div className="space-y-5">
          <Card title="Brand identity" description="Names and contact details used on customer-facing surfaces.">
            <div className="grid gap-4 sm:grid-cols-2">
              <label className="text-xs font-medium">Brand name<input maxLength={160} value={draft.brandName} onChange={(e) => set("brandName", e.target.value)} className={input} /></label>
              <label className="text-xs font-medium">Support email<input type="email" value={draft.supportEmail} onChange={(e) => set("supportEmail", e.target.value)} className={input} /></label>
              <label className="text-xs font-medium sm:col-span-2">Public URL<input type="url" value={draft.publicUrl} onChange={(e) => set("publicUrl", e.target.value)} className={input} /></label>
            </div>
            <label className="mt-4 block text-xs font-medium">Brand description<textarea rows={2} maxLength={500} value={draft.description} onChange={(e) => set("description", e.target.value)} className={input} /></label>
          </Card>

          <Card title="Logo management" description="Uploads are validated and stored in private object storage. SVG files with scripts, event handlers or external references are rejected. Maximum 2 MB per image.">
            <div className="space-y-3">
              {assetFields.map(({ kind, field, label, hint }) => {
                const url = draft[field];
                return (
                  <div key={kind} className="flex flex-wrap items-center gap-3 rounded-xl border border-line p-3">
                    <div className="grid h-14 w-28 place-items-center overflow-hidden rounded-lg border border-line bg-sunken p-2">
                      {url ? <img src={assetSrc(url)} alt={`${label} preview`} className={kind === "favicon" ? "h-8 w-8 object-contain" : "max-h-full max-w-full object-contain"} /> : <span className="text-[10px] text-faint">No asset</span>}
                    </div>
                    <div className="min-w-32 flex-1">
                      <p className="text-xs font-medium">{label}</p>
                      <p className="mt-1 text-[10px] text-faint">{hint}</p>
                    </div>
                    <label aria-busy={uploading === kind} className={`cursor-pointer rounded-lg border border-line px-3 py-2 text-[11px] ${uploading ? "opacity-50" : ""}`}>
                      {uploading === kind ? <LoadingLabel>Uploading</LoadingLabel> : url ? "Replace" : "Upload"}
                      <input disabled={uploading !== null} type="file" accept="image/png,image/jpeg,image/webp,image/svg+xml,image/x-icon" onChange={(e) => { void upload(kind, field, e.target.files?.[0]); e.target.value = ""; }} className="sr-only" />
                    </label>
                    {url && <button onClick={() => set(field, null)} className="rounded-lg px-2 py-2 text-[11px] text-red-600">Remove</button>}
                  </div>
                );
              })}
            </div>
            <p className="mt-3 text-[10px] leading-4 text-faint">Removed assets are deleted from storage when you save.</p>
          </Card>

          <Card title="Brand colors" description="Primary, secondary and accent colors used in public surfaces and emails.">
            <div className="grid grid-cols-3 gap-3">
              {([["Primary color", "primaryColor"], ["Secondary color", "secondaryColor"], ["Accent color", "accentColor"]] as [string, "primaryColor" | "secondaryColor" | "accentColor"][]).map(([label, key]) => (
                <label key={key} className="text-xs font-medium">
                  {label}
                  <div className="mt-1.5 flex items-center gap-2 rounded-lg border border-line px-2 py-2">
                    <input type="color" value={draft[key]} onChange={(e) => set(key, e.target.value)} className="h-7 w-8 cursor-pointer border-0 bg-transparent" />
                    <input value={draft[key]} onChange={(e) => set(key, e.target.value)} className="w-full min-w-0 bg-transparent text-xs uppercase outline-none" />
                  </div>
                </label>
              ))}
            </div>
          </Card>
        </div>

        <div className="space-y-5">
          <Card title="Public landing page preview" description="Preview using the current draft values.">
            <div className="overflow-hidden rounded-xl border border-line bg-white text-slate-900">
              <header className="flex items-center justify-between border-b border-slate-100 px-5 py-4">
                <div className="flex items-center gap-2">
                  {logoPreview ? <img src={logoPreview} alt="Logo preview" className="h-7 max-w-32 object-contain" /> : <span style={{ background: draft.primaryColor }} className="grid h-7 w-7 place-items-center rounded-lg text-xs font-bold text-white">{draft.brandName.slice(0, 1)}</span>}
                  <span className="text-xs font-bold">{draft.brandName}</span>
                </div>
                <span style={{ background: draft.primaryColor }} className="rounded-lg px-3 py-2 text-[10px] font-semibold text-white">Get started</span>
              </header>
              <div className="px-6 py-10 text-center">
                <span style={{ color: draft.accentColor }} className="text-[10px] font-semibold uppercase tracking-widest">Social analytics, made clear</span>
                <h2 style={{ color: draft.secondaryColor }} className="mx-auto mt-3 max-w-sm text-3xl font-bold">Make smarter moves with {draft.brandName}</h2>
                <p className="mx-auto mt-3 max-w-xs text-xs leading-5 text-slate-500">{draft.description}</p>
              </div>
            </div>
          </Card>

          <Card title="Email branding preview" description="Emails inherit the logo, colors and support email.">
            <div className="mx-auto max-w-md rounded-xl border border-line bg-white p-5 text-slate-800">
              <div className="border-b border-slate-100 pb-4">
                <div className="flex items-center gap-2">
                  {logoPreview ? <img src={logoPreview} alt="Logo preview" className="h-7 max-w-32 object-contain" /> : <span style={{ background: draft.primaryColor }} className="grid h-7 w-7 place-items-center rounded-lg text-xs font-bold text-white">{draft.brandName.slice(0, 1)}</span>}
                  <span className="text-xs font-bold">{draft.brandName}</span>
                </div>
              </div>
              <p className="mt-5 text-sm font-semibold">Welcome to {draft.brandName}</p>
              <p className="mt-2 text-xs leading-5 text-slate-600">{draft.description}</p>
              <button style={{ background: draft.primaryColor }} className="mt-4 rounded-lg px-4 py-2 text-xs font-semibold text-white">Open dashboard</button>
              <p className="mt-5 border-t border-slate-100 pt-3 text-[10px] text-slate-400">Questions? <span style={{ color: draft.accentColor }}>{draft.supportEmail}</span></p>
            </div>
          </Card>
        </div>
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
