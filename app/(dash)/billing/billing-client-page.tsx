"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { ApiClientError, apiRequest } from "@/lib/api-client";

type Plan = {
  id: string;
  key: string;
  name: string;
  description: string | null;
  monthlyAmount: number;
  annualAmount: number | null;
  currency: string;
  interval: "MONTHLY" | "YEARLY";
  seatLimit: number;
  maxConnectedAccounts: number;
  maxWebsites: number;
  analyticsHistoryDays: number;
  maxReportsPerMonth: number;
  maxAiRequestsPerMonth: number;
  features: Array<{ key: string; label: string; value: string | null }>;
};
type Workspace = { id: string; name: string };
type Subscription = {
  id: string;
  status: string;
  interval: "MONTHLY" | "YEARLY";
  autoRenew: boolean;
  paymentProvider: string | null;
  renewalStatus: string | null;
  nextRenewalDate: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
  plan: Plan;
};
type Payment = {
  id: string;
  subscriptionId: string;
  reference: string;
  provider: string;
  amount: number;
  currency: string;
  status: string;
  failureReason: string | null;
  paidAt: string | null;
  createdAt: string;
  planName: string;
};
type PaymentHistory = { items: Payment[]; total: number; page: number; limit: number };

function messageOf(cause: unknown): string {
  if (cause instanceof ApiClientError && cause.status === 401) return "Sign in to view and manage billing.";
  return cause instanceof Error ? cause.message : "Could not load billing information.";
}

function money(amount: number, currency: string): string {
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount);
}

function formatDate(value: string | null): string {
  return value ? new Date(value).toLocaleDateString() : "Not available";
}

function statusLabel(value: string): string {
  return value.toLowerCase().replaceAll("_", " ");
}

function remainingDays(end: string | null): number | null {
  if (!end) return null;
  return Math.max(0, Math.ceil((new Date(end).getTime() - Date.now()) / 86_400_000));
}

function limit(value: number): string {
  return value > 0 ? String(value) : "Unlimited";
}

const paymentPageSize = 10;

export default function BillingClientPage() {
  const [plans, setPlans] = useState<Plan[]>([]);
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState("");
  const [subscription, setSubscription] = useState<Subscription | null>(null);
  const [payments, setPayments] = useState<Payment[]>([]);
  const [paymentTotal, setPaymentTotal] = useState(0);
  const [paymentPage, setPaymentPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [billingLoading, setBillingLoading] = useState(false);
  const [paymentLoading, setPaymentLoading] = useState(false);
  const [renewalBusy, setRenewalBusy] = useState(false);
  const [error, setError] = useState("");
  const [subscriptionError, setSubscriptionError] = useState("");
  const [paymentError, setPaymentError] = useState("");
  const [renewalError, setRenewalError] = useState("");

  useEffect(() => {
    const controller = new AbortController();
    Promise.all([
      apiRequest<Plan[]>("plans", { signal: controller.signal }),
      apiRequest<Workspace[]>("workspaces", { signal: controller.signal }),
    ]).then(([availablePlans, availableWorkspaces]) => {
      if (controller.signal.aborted) return;
      setPlans(availablePlans);
      setWorkspaces(availableWorkspaces);
      const saved = sessionStorage.getItem("metrispot.workspace");
      const selectedWorkspace = availableWorkspaces.find((workspace) => workspace.id === saved)?.id ?? availableWorkspaces[0]?.id ?? "";
      setWorkspaceId(selectedWorkspace);
      if (selectedWorkspace) {
        setBillingLoading(true);
        setPaymentLoading(true);
      }
    }).catch((cause: unknown) => {
      if (!controller.signal.aborted) setError(messageOf(cause));
    }).finally(() => {
      if (!controller.signal.aborted) setLoading(false);
    });
    return () => controller.abort();
  }, []);

  useEffect(() => {
    if (!workspaceId) return;
    const controller = new AbortController();
    Promise.all([
      apiRequest<{ subscription: Subscription | null }>(`workspaces/${workspaceId}/subscription`, { signal: controller.signal })
        .then((result) => {
          if (!controller.signal.aborted) setSubscription(result.subscription);
        })
        .catch((cause: unknown) => {
          if (!controller.signal.aborted) setSubscriptionError(messageOf(cause));
        }),
      apiRequest<PaymentHistory>(`workspaces/${workspaceId}/payments?page=${paymentPage}&limit=${paymentPageSize}`, { signal: controller.signal })
        .then((result) => {
          if (!controller.signal.aborted) {
            setPayments(result.items);
            setPaymentTotal(result.total);
          }
        })
        .catch((cause: unknown) => {
          if (!controller.signal.aborted) setPaymentError(messageOf(cause));
        })
        .finally(() => {
          if (!controller.signal.aborted) setPaymentLoading(false);
        }),
    ]).finally(() => {
      if (!controller.signal.aborted) setBillingLoading(false);
    });
    return () => controller.abort();
  }, [paymentPage, workspaceId]);

  function selectWorkspace(id: string) {
    setWorkspaceId(id);
    setSubscription(null);
    setPayments([]);
    setPaymentTotal(0);
    setPaymentPage(1);
    setBillingLoading(true);
    setPaymentLoading(true);
    setSubscriptionError("");
    setPaymentError("");
    setRenewalError("");
    if (id) sessionStorage.setItem("metrispot.workspace", id);
  }

  async function setAutomaticRenewal(autoRenew: boolean) {
    if (!workspaceId || renewalBusy) return;
    setRenewalBusy(true);
    setRenewalError("");
    try {
      const result = await apiRequest<{ subscription: Subscription }>(`workspaces/${workspaceId}/subscription/auto-renew`, {
        method: "PATCH",
        body: { autoRenew },
      });
      setSubscription(result.subscription);
    } catch (cause) {
      setRenewalError(messageOf(cause));
    } finally {
      setRenewalBusy(false);
    }
  }

  function prepareCheckout() {
    if (workspaceId) sessionStorage.setItem("metrispot.workspace", workspaceId);
  }

  const paymentPageCount = Math.max(1, Math.ceil(paymentTotal / paymentPageSize));

  return (
    <section className="mx-auto max-w-6xl px-4 py-8">
      <header className="mb-8 flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
        <div>
          <h1 className="text-2xl font-semibold">Plans &amp; billing</h1>
          <p className="mt-2 text-sm text-muted">Manage your workspace subscription, payments, and package options.</p>
        </div>
        {workspaces.length > 0 && (
          <label className="block min-w-56 text-sm">
            <span className="mb-1.5 block text-muted">Workspace</span>
            <select
              value={workspaceId}
              onChange={(event) => selectWorkspace(event.target.value)}
              className="w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-foreground"
            >
              {workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}
            </select>
          </label>
        )}
      </header>

      {error && <div role="alert" className="mb-6 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">{error}</div>}
      {loading && <p className="py-12 text-center text-sm text-muted">Loading billing information…</p>}
      {!loading && !error && workspaces.length === 0 && (
        <div className="rounded-xl border border-line bg-surface p-6 text-sm text-muted">Create or join a workspace before managing a subscription.</div>
      )}

      {!loading && !error && workspaces.length > 0 && (
        <>
          {subscriptionError && <div role="alert" className="mb-6 rounded-lg border border-red-300 bg-red-50 p-4 text-sm text-red-800 dark:border-red-900 dark:bg-red-950/30 dark:text-red-200">{subscriptionError}</div>}
          {subscription && (
            <section className="mb-8 rounded-xl border border-line bg-surface p-5">
              <div className="flex flex-col gap-5 lg:flex-row lg:items-start lg:justify-between">
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-3">
                    <h2 className="text-lg font-semibold">{subscription.plan.name}</h2>
                    <span className="rounded-full bg-muted/10 px-2.5 py-1 text-xs font-medium capitalize">{statusLabel(subscription.status)}</span>
                  </div>
                  <dl className="mt-4 grid gap-4 text-sm sm:grid-cols-2 xl:grid-cols-3">
                    <div><dt className="text-muted">Subscription start</dt><dd className="mt-1 font-medium">{formatDate(subscription.currentPeriodStart)}</dd></div>
                    <div><dt className="text-muted">Expiry date</dt><dd className="mt-1 font-medium">{formatDate(subscription.currentPeriodEnd)}</dd></div>
                    <div>
                      <dt className="text-muted">Remaining subscription days</dt>
                      <dd className="mt-1 font-medium">{remainingDays(subscription.currentPeriodEnd) ?? "Not available"}</dd>
                    </div>
                    <div>
                      <dt className="text-muted">Next renewal date</dt>
                      <dd className="mt-1 font-medium">{subscription.nextRenewalDate ? formatDate(subscription.nextRenewalDate) : "Not scheduled"}</dd>
                    </div>
                    <div>
                      <dt className="text-muted">Selected payment provider</dt>
                      <dd className="mt-1 font-medium">
                        {subscription.paymentProvider
                          ?? payments.find((payment) => payment.subscriptionId === subscription.id && payment.status === "SUCCEEDED")?.provider
                          ?? "Not set"}
                      </dd>
                    </div>
                    <div><dt className="text-muted">Billing interval</dt><dd className="mt-1 font-medium capitalize">{subscription.interval.toLowerCase()}</dd></div>
                  </dl>
                </div>
                <div className="flex min-w-52 flex-col gap-3">
                  <label className="flex items-center gap-3 text-sm font-medium">
                    <input
                      type="checkbox"
                      checked={subscription.autoRenew}
                      disabled={renewalBusy}
                      onChange={(event) => void setAutomaticRenewal(event.target.checked)}
                      className="accent-orange-500"
                    />
                    Automatic renewal
                  </label>
                  <Link
                    href={`/checkout/${encodeURIComponent(subscription.plan.id)}?interval=${subscription.interval}`}
                    onClick={prepareCheckout}
                    className="inline-flex min-h-10 items-center justify-center rounded-lg border border-line-strong px-3 py-2 text-center text-sm font-semibold hover:bg-muted/10"
                  >
                    Renew / extend package
                  </Link>
                </div>
              </div>

              {subscription.autoRenew && subscription.renewalStatus !== "ACTIVE" && (
                <p className="mt-4 text-sm text-amber-800 dark:text-amber-200">
                  Automatic renewal is not active ({subscription.renewalStatus ? statusLabel(subscription.renewalStatus) : "authorization required"}). The current paid period remains active, but you must renew manually unless provider authorization is completed.
                </p>
              )}
              {subscription.autoRenew && subscription.renewalStatus === "ACTIVE" && subscription.nextRenewalDate && (
                <p className="mt-4 text-sm text-muted">Automatic renewal is active and scheduled for {formatDate(subscription.nextRenewalDate)}.</p>
              )}
              {!subscription.autoRenew && subscription.renewalStatus === "DISABLED" && (
                <p className="mt-4 text-sm text-muted">Automatic renewal is off. Your paid subscription remains active through its expiry date.</p>
              )}
              {!subscription.autoRenew && subscription.renewalStatus === "AUTHORIZATION_REQUIRED" && (
                <p className="mt-4 text-sm text-amber-800 dark:text-amber-200">
                  The last renewal needs customer authentication or a new payment authorization. Automatic charges are stopped; renew manually to continue.
                </p>
              )}
              {renewalError && <p role="alert" className="mt-3 text-sm text-red-700 dark:text-red-300">{renewalError}</p>}

              <div className="mt-6 border-t border-line pt-5">
                <h3 className="font-semibold">Current package benefits</h3>
                <ul className="mt-3 grid gap-2 text-sm sm:grid-cols-2 xl:grid-cols-3">
                  {[
                    ["Team members", limit(subscription.plan.seatLimit)],
                    ["Connected accounts", limit(subscription.plan.maxConnectedAccounts)],
                    ["Websites", limit(subscription.plan.maxWebsites)],
                    ["Analytics history", `${subscription.plan.analyticsHistoryDays} days`],
                    ["Reports per month", limit(subscription.plan.maxReportsPerMonth)],
                    ["AI requests per month", limit(subscription.plan.maxAiRequestsPerMonth)],
                    ...subscription.plan.features.map((feature) => [feature.label, feature.value ?? "Included"]),
                  ].map(([label, value]) => (
                    <li key={label} className="flex justify-between gap-3 rounded-md bg-muted/5 px-3 py-2 text-muted">
                      <span>{label}</span><span className="font-medium text-foreground">{value}</span>
                    </li>
                  ))}
                </ul>
              </div>
            </section>
          )}
          {!subscription && !subscriptionError && !billingLoading && (
            <div className="mb-8 rounded-xl border border-line bg-surface p-5 text-sm text-muted">This workspace does not have a subscription yet. Select a package below to get started.</div>
          )}

          <section className="mb-10 rounded-xl border border-line bg-surface p-5">
            <div className="flex flex-wrap items-end justify-between gap-3">
              <div>
                <h2 className="text-lg font-semibold">Payment history</h2>
                <p className="mt-1 text-sm text-muted">Review transaction status, amount, provider, and reference.</p>
              </div>
              {paymentTotal > 0 && <p className="text-sm text-muted">{paymentTotal} transaction{paymentTotal === 1 ? "" : "s"}</p>}
            </div>
            {paymentError && <p role="alert" className="mt-4 text-sm text-red-700 dark:text-red-300">{paymentError}</p>}
            {paymentLoading && <p className="py-8 text-center text-sm text-muted">Loading payment history…</p>}
            {!paymentLoading && !paymentError && payments.length === 0 && (
              <p className="py-8 text-center text-sm text-muted">No payments have been recorded for this workspace.</p>
            )}
            {!paymentLoading && payments.length > 0 && (
              <>
                <div className="mt-5 overflow-x-auto">
                  <table className="w-full min-w-[700px] text-left text-sm">
                    <thead className="border-b border-line text-muted">
                      <tr>
                        <th className="pb-3 pr-4 font-medium">Date</th>
                        <th className="pb-3 pr-4 font-medium">Package</th>
                        <th className="pb-3 pr-4 font-medium">Amount</th>
                        <th className="pb-3 pr-4 font-medium">Provider</th>
                        <th className="pb-3 pr-4 font-medium">Status</th>
                        <th className="pb-3 font-medium">Transaction reference</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {payments.map((payment) => (
                        <tr key={payment.id} className="align-top">
                          <td className="py-3 pr-4">{formatDate(payment.paidAt ?? payment.createdAt)}</td>
                          <td className="py-3 pr-4">{payment.planName}</td>
                          <td className="py-3 pr-4">{money(payment.amount, payment.currency)}</td>
                          <td className="py-3 pr-4 capitalize">{payment.provider}</td>
                          <td className="py-3 pr-4">
                            <span className="capitalize">{statusLabel(payment.status)}</span>
                            {payment.failureReason && <span className="mt-1 block max-w-48 text-xs text-muted">{payment.failureReason}</span>}
                          </td>
                          <td className="break-all py-3 font-mono text-xs">{payment.reference}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
                <div className="mt-4 flex items-center justify-between gap-4">
                  <p className="text-xs text-muted">Invoices or downloadable receipts are not currently available for these transactions.</p>
                  {paymentPageCount > 1 && (
                    <div className="flex shrink-0 items-center gap-2">
                      <button
                        type="button"
                        disabled={paymentPage <= 1 || paymentLoading}
                        onClick={() => {
                          setPaymentLoading(true);
                          setPaymentPage((page) => page - 1);
                        }}
                        className="rounded-md border border-line-strong px-3 py-1.5 text-sm disabled:opacity-50"
                      >
                        Previous
                      </button>
                      <span className="text-xs text-muted">{paymentPage} / {paymentPageCount}</span>
                      <button
                        type="button"
                        disabled={paymentPage >= paymentPageCount || paymentLoading}
                        onClick={() => {
                          setPaymentLoading(true);
                          setPaymentPage((page) => page + 1);
                        }}
                        className="rounded-md border border-line-strong px-3 py-1.5 text-sm disabled:opacity-50"
                      >
                        Next
                      </button>
                    </div>
                  )}
                </div>
              </>
            )}
          </section>

          <section>
            <div className="mb-5">
              <h2 className="text-lg font-semibold">Available packages</h2>
              <p className="mt-1 text-sm text-muted">Purchase another package or extend the current subscription. Checkout confirms the price and benefits before payment.</p>
            </div>
            {billingLoading && <p className="py-8 text-center text-sm text-muted">Loading subscription…</p>}
            {plans.length === 0 && !loading && <div className="rounded-xl border border-line bg-surface p-6 text-sm text-muted">There are no plans currently available for purchase.</div>}
            {plans.length > 0 && (
              <div className="grid gap-6 md:grid-cols-2 xl:grid-cols-3">
                {plans.map((plan) => {
                  const annual = plan.annualAmount ?? plan.monthlyAmount * 12;
                  const limits = [
                    ["Team members", limit(plan.seatLimit)],
                    ["Connected accounts", limit(plan.maxConnectedAccounts)],
                    ["Websites", limit(plan.maxWebsites)],
                    ["Analytics history", `${plan.analyticsHistoryDays} days`],
                    ["Reports per month", limit(plan.maxReportsPerMonth)],
                    ["AI requests per month", limit(plan.maxAiRequestsPerMonth)],
                  ];
                  return (
                    <article key={plan.id} className="flex flex-col rounded-xl border border-line bg-surface p-6 shadow-sm">
                      <div className="mb-5">
                        <h3 className="text-lg font-semibold">{plan.name}</h3>
                        {plan.description && <p className="mt-2 min-h-10 text-sm text-muted">{plan.description}</p>}
                        <p className="mt-4 text-3xl font-bold">{money(plan.monthlyAmount, plan.currency)}<span className="ml-1 text-sm font-normal text-muted">/ month</span></p>
                        {plan.annualAmount !== null && <p className="mt-1 text-sm text-muted">{money(annual, plan.currency)} / year</p>}
                      </div>
                      <ul className="mb-6 space-y-2.5 text-sm">
                        {limits.map(([name, value]) => (
                          <li key={name} className="flex justify-between gap-4 text-muted">
                            <span>{name}</span><span className="font-medium text-foreground">{value}</span>
                          </li>
                        ))}
                        {plan.features.map((feature) => (
                          <li key={feature.key} className="flex justify-between gap-4 border-t border-line pt-2.5 text-muted">
                            <span>{feature.label}</span><span className="font-medium text-foreground">{feature.value ?? "Included"}</span>
                          </li>
                        ))}
                      </ul>
                      <Link
                        href={`/checkout/${encodeURIComponent(plan.id)}`}
                        onClick={prepareCheckout}
                        aria-disabled={!workspaceId}
                        className={`mt-auto inline-flex min-h-11 items-center justify-center rounded-lg px-4 py-2.5 text-sm font-semibold transition-colors ${
                          plan.interval === "MONTHLY"
                            ? "bg-orange-500 text-white hover:bg-orange-600"
                            : "border border-line-strong text-foreground hover:bg-muted/10"
                        } ${!workspaceId ? "pointer-events-none opacity-50" : ""}`}
                      >
                        {subscription?.plan.id === plan.id ? "Renew / extend package" : "Purchase package"}
                      </Link>
                    </article>
                  );
                })}
              </div>
            )}
          </section>
        </>
      )}
    </section>
  );
}
