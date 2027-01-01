"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { ApiClientError, apiRequest } from "@/lib/api-client";

type Plan = {
  id: string;
  name: string;
  seatLimit: number;
  maxConnectedAccounts: number;
  maxWebsites: number;
  analyticsHistoryDays: number;
  maxReportsPerMonth: number;
  maxAiRequestsPerMonth: number;
  features: Array<{ key: string; label: string; value: string | null }>;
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
};

type Subscription = {
  id: string;
  workspaceId: string;
  planId: string;
  interval: "MONTHLY" | "YEARLY";
  status: string;
  autoRenew: boolean;
  renewalStatus: string | null;
  nextRenewalDate: string | null;
  currentPeriodStart: string | null;
  currentPeriodEnd: string | null;
};

type PaymentDetails = {
  payment: Payment;
  subscription: Subscription;
  plan: Plan;
};

type Verification = {
  state: "PENDING" | "SETTLED" | "REJECTED";
  message?: string;
  payment?: Payment;
};

function money(amount: number, currency: string): string {
  return new Intl.NumberFormat(undefined, { style: "currency", currency }).format(amount);
}

function date(value: string | null): string {
  return value ? new Date(value).toLocaleDateString() : "Not available";
}

function limit(value: number): string {
  return value > 0 ? String(value) : "Unlimited";
}

export default function CheckoutCompletePage() {
  const [verification, setVerification] = useState<Verification | null>(null);
  const [details, setDetails] = useState<PaymentDetails | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [providerCanceled, setProviderCanceled] = useState(false);
  const [identifiers, setIdentifiers] = useState({ workspaceId: "", paymentId: "" });

  const verify = useCallback(async (workspace: string, payment: string) => {
    if (!workspace || !payment) {
      setError("The payment return link is incomplete. Open Billing to check your payment history.");
      return;
    }
    setBusy(true);
    setError("");
    try {
      const result = await apiRequest<Verification>(`workspaces/${workspace}/payments/${payment}/verify`, { method: "POST" });
      setVerification(result);
      if (result.state === "SETTLED") {
        setDetails(await apiRequest<PaymentDetails>(`workspaces/${workspace}/payments/${payment}`));
      }
    } catch (cause) {
      if (cause instanceof ApiClientError && cause.code === "PAYMENT_VERIFICATION_REJECTED") {
        setVerification({ state: "REJECTED", message: cause.message });
        try {
          setDetails(await apiRequest<PaymentDetails>(`workspaces/${workspace}/payments/${payment}`));
        } catch (detailsCause) {
          setError(detailsCause instanceof Error ? detailsCause.message : "Could not load payment details.");
        }
      } else {
        setError(cause instanceof Error ? cause.message : "Could not verify this payment.");
      }
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const workspace = params.get("workspaceId") ?? "";
    const payment = params.get("paymentId") ?? "";
    // Return query parameters are read in the browser after the initial render.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setIdentifiers({ workspaceId: workspace, paymentId: payment });
    setProviderCanceled(params.get("payment_status")?.toLowerCase() === "canceled");
    void verify(workspace, payment);
  }, [verify]);

  const payment = details?.payment ?? verification?.payment;
  const subscription = details?.subscription;
  const activated = Boolean(
    verification?.state === "SETTLED"
      && payment?.status === "SUCCEEDED"
      && subscription?.id === payment.subscriptionId
      && subscription.status === "ACTIVE"
      && subscription.currentPeriodStart
      && subscription.currentPeriodEnd,
  );
  const failed = verification?.state === "REJECTED"
    || (verification?.state === "SETTLED" && verification.payment?.status !== "SUCCEEDED");
  const canceled = payment?.status === "CANCELED";
  const verifiedButInactive = verification?.state === "SETTLED"
    && verification.payment?.status === "SUCCEEDED"
    && details !== null
    && !activated;
  const pending = verification?.state === "PENDING"
    || (verification?.state === "SETTLED" && verification.payment?.status === "SUCCEEDED" && !details);
  const title = activated
    ? "Payment successful"
    : failed
      ? canceled ? "Payment canceled" : "Payment not completed"
      : verifiedButInactive
        ? "Payment verified — subscription needs attention"
        : pending
          ? "Payment is processing"
          : "Verifying payment";

  const retryLink = details?.plan.id
    ? `/checkout/${encodeURIComponent(details.plan.id)}?interval=${details.subscription.interval}`
    : null;

  return (
    <section className="mx-auto max-w-2xl px-4 py-16">
      <div className="rounded-xl border border-line bg-surface p-8 shadow-sm">
        <div className="text-center">
          <div className={`mx-auto flex h-12 w-12 items-center justify-center rounded-full text-xl font-semibold ${
            activated
              ? "bg-green-100 text-green-700 dark:bg-green-500/15 dark:text-green-300"
              : pending
                ? "bg-amber-100 text-amber-700 dark:bg-amber-500/15 dark:text-amber-300"
                : "bg-muted/10 text-muted"
          }`}>
            {busy ? "…" : activated ? "✓" : pending ? "…" : failed ? "!" : "…"}
          </div>
          <h1 className="mt-4 text-xl font-semibold">{title}</h1>
          <p className="mt-2 text-sm text-muted">
            {activated
              ? "Your payment was verified and the subscription is active."
              : pending
                ? providerCanceled
                  ? "You returned from a canceled checkout, but the provider has not confirmed the final payment status. Check again here; this will not start another charge."
                  : verification?.message ?? "The provider has not confirmed this payment yet. Check again here without starting another charge."
                : failed
                  ? verification?.message ?? payment?.failureReason ?? "The provider did not confirm a successful payment. No subscription benefits were activated."
                  : verifiedButInactive
                    ? `Payment is verified, but the associated subscription is ${subscription?.status.toLowerCase().replaceAll("_", " ")}. No active package benefits are shown.`
                    : "We verify directly with the payment provider; a redirect alone never activates a subscription."}
          </p>
        </div>

        {error && <p role="alert" className="mt-5 rounded-lg bg-red-50 p-3 text-sm text-red-800 dark:bg-red-950/30 dark:text-red-200">{error}</p>}

        {activated && details && subscription && (
          <div className="mt-7 space-y-6">
            <dl className="grid gap-4 rounded-lg border border-line p-4 text-sm sm:grid-cols-2">
              <div><dt className="text-muted">Purchased package</dt><dd className="mt-1 font-medium">{details.plan.name}</dd></div>
              <div><dt className="text-muted">Amount paid</dt><dd className="mt-1 font-medium">{money(payment!.amount, payment!.currency)}</dd></div>
              <div><dt className="text-muted">Transaction reference</dt><dd className="mt-1 break-all font-medium">{payment!.reference}</dd></div>
              <div><dt className="text-muted">Payment provider</dt><dd className="mt-1 font-medium">{payment!.provider}</dd></div>
              <div><dt className="text-muted">Subscription start</dt><dd className="mt-1 font-medium">{date(subscription.currentPeriodStart)}</dd></div>
              <div><dt className="text-muted">Expiry date</dt><dd className="mt-1 font-medium">{date(subscription.currentPeriodEnd)}</dd></div>
              <div><dt className="text-muted">Next renewal</dt><dd className="mt-1 font-medium">{subscription.nextRenewalDate ? date(subscription.nextRenewalDate) : "Not scheduled"}</dd></div>
              <div>
                <dt className="text-muted">Automatic renewal</dt>
                <dd className="mt-1 font-medium">
                  {subscription.autoRenew && subscription.renewalStatus === "ACTIVE"
                    ? "On"
                    : subscription.autoRenew
                      ? `Pending (${subscription.renewalStatus?.toLowerCase().replaceAll("_", " ") ?? "authorization"})`
                      : "Off"}
                </dd>
              </div>
            </dl>

            <section>
              <h2 className="font-semibold">Activated package benefits</h2>
              <ul className="mt-3 grid gap-2 text-sm sm:grid-cols-2">
                {[
                  ["Team members", limit(details.plan.seatLimit)],
                  ["Connected accounts", limit(details.plan.maxConnectedAccounts)],
                  ["Websites", limit(details.plan.maxWebsites)],
                  ["Analytics history", `${details.plan.analyticsHistoryDays} days`],
                  ["Reports per month", limit(details.plan.maxReportsPerMonth)],
                  ["AI requests per month", limit(details.plan.maxAiRequestsPerMonth)],
                  ...details.plan.features.map((feature) => [feature.label, feature.value ?? "Included"]),
                ].map(([label, value]) => (
                  <li key={label} className="flex justify-between gap-3 rounded-md bg-muted/5 px-3 py-2 text-muted">
                    <span>{label}</span><span className="font-medium text-foreground">{value}</span>
                  </li>
                ))}
              </ul>
            </section>
          </div>
        )}

        <div className="mt-7 flex flex-col justify-center gap-3 sm:flex-row">
          {!activated && identifiers.paymentId && (
            <button
              type="button"
              disabled={busy}
              onClick={() => void verify(identifiers.workspaceId, identifiers.paymentId)}
              className="rounded-lg bg-orange-500 px-4 py-2.5 text-sm font-semibold text-white hover:bg-orange-600 disabled:opacity-50"
            >
              {busy ? "Checking…" : "Check payment status"}
            </button>
          )}
          {failed && retryLink && details && (
            <Link
              href={retryLink}
              onClick={() => sessionStorage.setItem("metrispot.workspace", details.subscription.workspaceId)}
              className="rounded-lg border border-line-strong px-4 py-2.5 text-center text-sm font-semibold hover:bg-muted/10"
            >
              Retry payment
            </Link>
          )}
          <Link href="/billing" className="rounded-lg border border-line-strong px-4 py-2.5 text-center text-sm font-semibold hover:bg-muted/10">
            Return to billing
          </Link>
        </div>
      </div>
    </section>
  );
}
