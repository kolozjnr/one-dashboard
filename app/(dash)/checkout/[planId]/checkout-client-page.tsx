"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ApiClientError, apiRequest } from "@/lib/api-client";

type Interval = "MONTHLY" | "YEARLY";
type Plan = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  monthlyAmount: number;
  annualAmount: number | null;
  currency: string;
  interval: Interval;
  trialDays: number;
  seatLimit: number;
  maxConnectedAccounts: number;
  maxWebsites: number;
  analyticsHistoryDays: number;
  maxReportsPerMonth: number;
  maxAiRequestsPerMonth: number;
  features: Array<{ key: string; label: string; value: string | null }>;
};
type Method = {
  provider: string;
  displayName: string;
  available: boolean;
  reason: string | null;
  supportsRecurring: boolean;
  recurringReason: string | null;
};
type CheckoutPreview = {
  plan: Plan;
  interval: Interval;
  baseAmount: number;
  discountAmount: number;
  totalAmount: number;
  currency: string;
  coupon: { id: string; code: string } | null;
  methods: Method[];
  eligible: boolean;
  eligibilityMessage: string | null;
  currentSubscription: {
    provider: string | null;
    autoRenew: boolean;
    status: string;
    currentPeriodEnd: string | null;
  } | null;
};
type Workspace = { id: string; name: string };
type CheckoutResult = { payment: { id: string }; checkoutUrl: string };

const field = "w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-sm text-foreground";
const methodOrder = ["paystack", "flutterwave", "stripe", "paypal"];
const methodColors: Record<string, string> = {
  paystack: "bg-blue-700",
  flutterwave: "bg-orange-500",
  stripe: "bg-indigo-600",
  paypal: "bg-blue-800",
};
const methodMarks: Record<string, string> = {
  paystack: "PS",
  flutterwave: "FW",
  stripe: "S",
  paypal: "P",
};

function messageOf(cause: unknown): string {
  if (cause instanceof ApiClientError && cause.status === 401) return "Your session has expired. Sign in again to continue.";
  return cause instanceof Error ? cause.message : "Could not load checkout information.";
}

function money(amount: number, currency: string): string {
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount);
}

function limit(value: number): string {
  return value > 0 ? String(value) : "Unlimited";
}

export default function CheckoutClientPage({ planId }: { planId: string }) {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState("");
  const [interval, setInterval] = useState<Interval | "">("");
  const [preview, setPreview] = useState<CheckoutPreview | null>(null);
  const [selectedProvider, setSelectedProvider] = useState("");
  const [couponInput, setCouponInput] = useState("");
  const [appliedCoupon, setAppliedCoupon] = useState("");
  const [autoRenew, setAutoRenew] = useState(false);
  const [loadingWorkspaces, setLoadingWorkspaces] = useState(true);
  const [loadingPreview, setLoadingPreview] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [activationComplete, setActivationComplete] = useState(false);
  const checkoutKey = useRef<string | null>(null);
  const previewController = useRef<AbortController | null>(null);
  const autoRenewTouched = useRef(false);

  useEffect(() => {
    const controller = new AbortController();
    apiRequest<Workspace[]>("workspaces", { signal: controller.signal })
      .then((rows) => {
        if (controller.signal.aborted) return;
        setWorkspaces(rows);
        const requestedInterval = new URLSearchParams(window.location.search).get("interval");
        if (requestedInterval === "MONTHLY" || requestedInterval === "YEARLY") setInterval(requestedInterval);
        const saved = sessionStorage.getItem("metrispot.workspace");
        setWorkspaceId(rows.find((row) => row.id === saved)?.id ?? rows[0]?.id ?? "");
        if (rows.length === 0) setLoadingPreview(false);
      })
      .catch((cause: unknown) => {
        if (!controller.signal.aborted) setError(messageOf(cause));
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoadingWorkspaces(false);
      });
    return () => controller.abort();
  }, []);

  const loadPreview = useCallback(async () => {
    if (!workspaceId) return;
    previewController.current?.abort();
    const controller = new AbortController();
    previewController.current = controller;
    const params = new URLSearchParams({ planId });
    if (interval) params.set("interval", interval);
    if (appliedCoupon) params.set("couponCode", appliedCoupon);
    try {
      const next = await apiRequest<CheckoutPreview>(
        `workspaces/${workspaceId}/payments/checkout?${params.toString()}`,
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) {
        setPreview(next);
        setSelectedProvider((current) => {
          if (next.methods.some((method) => method.provider === current && method.available)) return current;
          if (next.currentSubscription?.provider && next.methods.some((method) => method.provider === next.currentSubscription?.provider && method.available)) {
            return next.currentSubscription.provider;
          }
          return next.methods.find((method) => method.available)?.provider || "";
        });
        if (!autoRenewTouched.current) setAutoRenew(next.currentSubscription?.autoRenew ?? false);
      }
    } catch (cause) {
      if (!controller.signal.aborted) {
        setPreview(null);
        setError(messageOf(cause));
      }
    } finally {
      if (!controller.signal.aborted) setLoadingPreview(false);
    }
  }, [appliedCoupon, interval, planId, workspaceId]);

  useEffect(() => {
    // The request callback updates loading and response state after its network request settles.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadPreview();
    return () => previewController.current?.abort();
  }, [loadPreview]);

  function changeWorkspace(id: string) {
    setWorkspaceId(id);
    setPreview(null);
    setLoadingPreview(true);
    setError("");
    if (id) sessionStorage.setItem("metrispot.workspace", id);
  }

  function applyCoupon() {
    setLoadingPreview(true);
    setError("");
    setAppliedCoupon(couponInput.trim().toUpperCase());
  }

  function changeInterval(value: Interval) {
    setLoadingPreview(true);
    setError("");
    setInterval(value);
  }

  function changeAutoRenew(value: boolean) {
    autoRenewTouched.current = true;
    setAutoRenew(value);
  }

  function chooseProvider(provider: string) {
    setSelectedProvider(provider);
    const method = preview?.methods.find((item) => item.provider === provider);
    if (autoRenew && !method?.supportsRecurring) changeAutoRenew(false);
  }

  async function beginCheckout() {
    if (!workspaceId || !preview || !preview.eligible || busy) return;
    setError("");
    setBusy(true);
    try {
      if (preview.totalAmount === 0) {
        if (preview.baseAmount > 0 && preview.coupon) {
          await apiRequest(`workspaces/${workspaceId}/payments/checkout/redeem`, {
            method: "POST",
            body: { planId, interval: preview.interval, couponCode: preview.coupon.code },
          });
        } else {
          await apiRequest(`workspaces/${workspaceId}/subscription`, {
            method: "POST",
            body: { planKey: preview.plan.key, interval: preview.interval },
          });
        }
        setActivationComplete(true);
        return;
      }
      if (!selectedProvider || !preview.methods.some((method) => method.provider === selectedProvider && method.available)) {
        throw new Error("Select an available payment method to continue.");
      }
      checkoutKey.current ??= crypto.randomUUID();
      const result = await apiRequest<CheckoutResult>(`workspaces/${workspaceId}/payments`, {
        method: "POST",
        headers: { "Idempotency-Key": checkoutKey.current },
        body: {
          planId,
          interval: preview.interval,
          couponCode: preview.coupon?.code,
          autoRenew,
          gateway: selectedProvider,
        },
      });
      if (!result.checkoutUrl) throw new Error("The payment provider did not return a checkout link.");
      const destination = new URL(result.checkoutUrl);
      if (destination.protocol !== "https:") throw new Error("The payment provider returned an insecure checkout link.");
      window.location.assign(destination.toString());
    } catch (cause) {
      setError(messageOf(cause));
    } finally {
      setBusy(false);
    }
  }

  const plan = preview?.plan;
  const methods = preview?.methods.slice().sort((a, b) => methodOrder.indexOf(a.provider) - methodOrder.indexOf(b.provider)) ?? [];

  return (
    <section className="mx-auto max-w-6xl px-4 py-8">
      <div className="mb-6">
        <Link href="/billing" className="text-sm text-muted hover:text-foreground">← Back to billing</Link>
        <h1 className="mt-3 text-2xl font-semibold">Complete your checkout</h1>
        <p className="mt-1 text-sm text-muted">Review the package and select a secure payment method.</p>
      </div>

      {workspaces.length > 0 && (
        <label className="mb-6 block max-w-sm text-sm">
          <span className="mb-1.5 block text-muted">Purchasing for</span>
          <select value={workspaceId} onChange={(event) => changeWorkspace(event.target.value)} className={field}>
            {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
          </select>
        </label>
      )}
      {error && <div role="alert" className="mb-6 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">{error}</div>}
      {(loadingWorkspaces || loadingPreview) && <p className="py-10 text-center text-sm text-muted">Loading secure checkout…</p>}
      {!loadingWorkspaces && workspaces.length === 0 && !error && (
        <div className="rounded-xl border border-line bg-surface p-6 text-sm text-muted">Create or join a workspace before purchasing a plan.</div>
      )}
      {!loadingPreview && !error && preview && plan && (
        <div className="grid gap-6 lg:grid-cols-[minmax(0,1fr)_minmax(300px,0.8fr)]">
          <div className="space-y-6">
            <section className="rounded-xl border border-line bg-surface p-6">
              <div className="flex flex-wrap items-start justify-between gap-4">
                <div>
                  <h2 className="text-lg font-semibold">{plan.name}</h2>
                  {plan.description && <p className="mt-1 text-sm text-muted">{plan.description}</p>}
                </div>
              </div>
              <label className="mt-5 block max-w-xs text-sm">
                <span className="mb-1.5 block text-muted">Billing duration</span>
                <select value={interval || preview.interval} onChange={(event) => changeInterval(event.target.value as Interval)} className={field}>
                  <option value="MONTHLY">Monthly · {money(plan.monthlyAmount, plan.currency)}</option>
                  <option value="YEARLY">Yearly · {money(plan.annualAmount ?? plan.monthlyAmount * 12, plan.currency)}</option>
                </select>
              </label>
              <ul className="mt-5 grid gap-2 text-sm sm:grid-cols-2">
                {[
                  ["Team members", limit(plan.seatLimit)],
                  ["Connected accounts", limit(plan.maxConnectedAccounts)],
                  ["Websites", limit(plan.maxWebsites)],
                  ["Analytics history", `${plan.analyticsHistoryDays} days`],
                  ["Reports per month", limit(plan.maxReportsPerMonth)],
                  ["AI requests per month", limit(plan.maxAiRequestsPerMonth)],
                  ...plan.features.map((feature) => [feature.label, feature.value ?? "Included"]),
                ].map(([label, value]) => (
                  <li key={label} className="flex justify-between gap-3 rounded-md bg-muted/5 px-3 py-2 text-muted">
                    <span>{label}</span><span className="font-medium text-foreground">{value}</span>
                  </li>
                ))}
              </ul>
            </section>

            {preview.totalAmount > 0 && (
              <section className="rounded-xl border border-line bg-surface p-6">
                <h2 className="text-lg font-semibold">Payment method</h2>
                <p className="mt-1 text-sm text-muted">Choose one provider for this checkout.</p>
                <div role="radiogroup" aria-label="Payment provider" className="mt-4 grid gap-3 sm:grid-cols-2">
                  {methods.map((method) => (
                    <label
                      key={method.provider}
                      className={`flex min-h-16 items-center gap-3 rounded-lg border p-3 text-left transition-colors ${
                        selectedProvider === method.provider ? "border-orange-500 bg-orange-50/70 ring-1 ring-orange-500 dark:bg-orange-500/10" : "border-line hover:border-line-strong"
                      } ${!method.available || busy ? "cursor-not-allowed opacity-50" : "cursor-pointer"}`}
                    >
                      <input
                        type="radio"
                        name="payment-provider"
                        value={method.provider}
                        checked={selectedProvider === method.provider}
                        disabled={!method.available || busy}
                        onChange={() => chooseProvider(method.provider)}
                        className="accent-orange-500"
                      />
                      <span aria-hidden="true" className={`flex h-9 w-9 shrink-0 items-center justify-center rounded-md text-xs font-bold uppercase text-white ${methodColors[method.provider] ?? "bg-gray-700"}`}>
                        {methodMarks[method.provider] ?? method.provider.slice(0, 2)}
                      </span>
                      <span className="min-w-0 flex-1">
                        <span className="block text-sm font-medium">{method.displayName}</span>
                        {!method.available && <span className="block text-xs text-muted">{method.reason}</span>}
                        {method.available && !method.supportsRecurring && <span className="block text-xs text-muted">{method.recurringReason}</span>}
                      </span>
                    </label>
                  ))}
                </div>
              </section>
            )}

            {preview.totalAmount > 0 && (
              <label className="flex cursor-pointer items-start gap-3 rounded-xl border border-line bg-surface p-4 text-sm">
                <input
                  type="checkbox"
                  checked={autoRenew}
                  disabled={!methods.find((method) => method.provider === selectedProvider)?.supportsRecurring || busy}
                  onChange={(event) => changeAutoRenew(event.target.checked)}
                  className="mt-0.5 accent-orange-500"
                />
                <span>
                  <span className="font-medium">Enable automatic renewal</span>
                  <span className="mt-1 block text-muted">
                    {methods.find((method) => method.provider === selectedProvider)?.supportsRecurring
                      ? `Charge ${money(preview.totalAmount, preview.currency)} automatically each ${preview.interval === "YEARLY" ? "year" : "month"} using an authorized reusable payment method. You can disable renewal in billing settings; the paid period remains active.`
                      : methods.find((method) => method.provider === selectedProvider)?.recurringReason ?? "Select a provider that supports reusable payment authorizations, or renew manually."}
                  </span>
                </span>
              </label>
            )}
          </div>

          <aside className="h-fit rounded-xl border border-line bg-surface p-6 lg:sticky lg:top-6">
            <h2 className="text-lg font-semibold">Order summary</h2>
            <div className="mt-5 space-y-3 text-sm">
              <div className="flex justify-between gap-4 text-muted"><span>{plan.name} ({preview.interval.toLowerCase()})</span><span>{money(preview.baseAmount, preview.currency)}</span></div>
              {preview.coupon && <div className="flex justify-between gap-4 text-green-700 dark:text-green-300"><span>Coupon · {preview.coupon.code}</span><span>−{money(preview.discountAmount, preview.currency)}</span></div>}
              <div className="border-t border-line pt-3">
                <div className="flex justify-between gap-4 font-semibold"><span>Total due now</span><span>{money(preview.totalAmount, preview.currency)}</span></div>
                <p className="mt-2 text-xs text-muted">{preview.totalAmount > 0 ? `Billed ${preview.interval === "YEARLY" ? "annually" : "monthly"}.` : "No payment is required for this plan."}</p>
                {preview.currentSubscription && ["ACTIVE", "PAST_DUE"].includes(preview.currentSubscription.status) && (
                  <p className="mt-2 text-xs text-muted">
                    Your remaining paid time will be preserved; this package will extend your existing subscription rather than replace its expiry.
                  </p>
                )}
              </div>
            </div>

            {preview.eligible === false && <p role="alert" className="mt-4 rounded-md bg-amber-50 p-3 text-sm text-amber-900 dark:bg-amber-500/10 dark:text-amber-200">{preview.eligibilityMessage}</p>}
            <button
              type="button"
              disabled={busy || activationComplete || !preview.eligible || (preview.totalAmount > 0 && !preview.methods.some((method) => method.provider === selectedProvider && method.available))}
              onClick={() => void beginCheckout()}
              className="mt-6 w-full rounded-lg bg-orange-500 px-4 py-3 text-sm font-semibold text-white transition-colors hover:bg-orange-600 disabled:cursor-not-allowed disabled:opacity-50"
            >
              {busy ? "Starting checkout…" : preview.totalAmount > 0 ? "Continue to secure payment" : preview.baseAmount > 0 ? "Redeem coupon" : "Activate free plan"}
            </button>
            {activationComplete && <p className="mt-3 text-sm text-green-700 dark:text-green-300">Your free plan is active. <Link href="/billing" className="font-medium underline">Return to billing</Link></p>}

            <div className="mt-5 border-t border-line pt-4">
              <label className="block text-sm font-medium" htmlFor="coupon-code">Coupon code</label>
              <div className="mt-2 flex gap-2">
                <input id="coupon-code" value={couponInput} onChange={(event) => setCouponInput(event.target.value)} placeholder="Enter code" className={field} />
                <button type="button" onClick={applyCoupon} disabled={loadingPreview || busy} className="rounded-lg border border-line-strong px-3 text-sm font-medium hover:bg-muted/10 disabled:opacity-50">Apply</button>
              </div>
              {preview.coupon && <button type="button" onClick={() => { setCouponInput(""); setAppliedCoupon(""); }} className="mt-2 text-xs text-muted underline">Remove coupon</button>}
            </div>
            <p className="mt-4 text-xs text-muted">Payment is verified by Metrispot before subscription benefits are activated.</p>
          </aside>
        </div>
      )}
    </section>
  );
}
