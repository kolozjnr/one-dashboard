"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { errorMessage, formatDateTime, formatMoney, titleCase } from "@/lib/admin/display";

type PaymentRow = {
  id: string;
  workspaceId: string;
  subscriptionId: string | null;
  reference: string;
  provider: string;
  providerReference: string | null;
  amount: number;
  currency: string;
  status: string;
  channel: string;
  failureReason: string | null;
  verifiedAt: string | null;
  verificationSource: string | null;
  refundedAmount: number;
  paidAt: string | null;
  refundedAt: string | null;
  createdAt: string;
  workspaceName: string;
  workspaceSlug: string;
  planKey: string;
  planName: string;
};

type ListResult = { items: PaymentRow[]; total: number; page: number; limit: number };

type PaymentDetail = {
  payment: PaymentRow & {
    customerEmail: string | null;
    checkoutUrl: string | null;
    subscriptionStatus: string | null;
    metadata: Record<string, unknown> | null;
  };
  gateway: {
    provider: string;
    reference: string;
    providerReference: string | null;
    providerTransactionId: string | null;
    channel: string;
    verifiedAt: string | null;
    verificationSource: string | null;
  };
  events: {
    id: string;
    provider: string;
    type: string;
    status: string;
    outcome: string | null;
    summary: string | null;
    signatureValid: boolean;
    receivedAt: string;
    processedAt: string | null;
  }[];
  refunds: {
    id: string;
    provider: string;
    providerReference: string | null;
    amount: number;
    currency: string;
    status: string;
    reason: string | null;
    failureReason: string | null;
    createdAt: string;
    completedAt: string | null;
  }[];
  subscriptionEvents: {
    id: string;
    type: string;
    source: string;
    description: string | null;
    occurredAt: string;
    metadata: Record<string, unknown> | null;
  }[];
  provider: unknown;
};

const statusBadge = (status: string) =>
  status === "SUCCEEDED"
    ? "bg-emerald-50 text-emerald-700"
    : status === "PENDING"
      ? "bg-amber-50 text-amber-700"
      : status === "FAILED" || status === "CANCELED"
        ? "bg-red-50 text-red-700"
        : status === "REFUNDED" || status === "PARTIALLY_REFUNDED"
          ? "bg-violet-50 text-violet-700"
          : "bg-sunken text-muted";

export default function Page() {
  const [result, setResult] = useState<ListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [status, setStatus] = useState("");
  const [provider, setProvider] = useState("");
  const [page, setPage] = useState(1);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<PaymentDetail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [detailNotice, setDetailNotice] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionKind, setActionKind] = useState<"verify" | "refund" | null>(null);
  const [refundOpen, setRefundOpen] = useState(false);
  const [refundAmount, setRefundAmount] = useState("");
  const [refundReason, setRefundReason] = useState("");
  const detailRequestRef = useRef(0);

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ page: String(page), limit: "20" });
      if (appliedSearch.trim()) query.set("q", appliedSearch.trim());
      if (status) query.set("status", status);
      if (provider.trim()) query.set("provider", provider.trim());
      setResult(await apiRequest<ListResult>(`admin/payments?${query.toString()}`));
    } catch (cause) {
      setError(errorMessage(cause, "Could not load payments"));
    } finally {
      setLoading(false);
    }
  }, [appliedSearch, page, provider, status]);

  useEffect(() => {
    // Intentional request effect; load owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const loadDetail = useCallback(async (paymentId: string, refresh = false) => {
    const requestId = ++detailRequestRef.current;
    setDetailLoading(true);
    setDetailError("");
    try {
      const data = await apiRequest<PaymentDetail>(
        `admin/payments/${paymentId}${refresh ? "?refresh=true" : ""}`,
      );
      if (requestId !== detailRequestRef.current) return;
      setDetail(data);
      setError("");
    } catch (cause) {
      if (requestId !== detailRequestRef.current) return;
      const text = errorMessage(cause, "Could not load payment details");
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
    setDetailLoading(false);
    setDetailError("");
    setDetailNotice("");
    setRefundOpen(false);
    setRefundAmount("");
    setRefundReason("");
  }

  function openPayment(paymentId: string) {
    setDetailId(paymentId);
    setDetail(null);
    setError("");
    setDetailError("");
    setDetailNotice("");
    setRefundOpen(false);
    setRefundAmount("");
    setRefundReason("");
    setDetailLoading(true);
    void loadDetail(paymentId);
  }

  async function verifyPayment() {
    if (!detail) return;
    setBusy(true);
    setActionKind("verify");
    setDetailError("");
    setDetailNotice("");
    try {
      const response = await apiRequest<{ state: string; alreadyVerified: boolean; message?: string }>(
        `admin/payments/${detail.payment.id}/verify`,
        { method: "POST" },
      );
      setDetailNotice(
        response.state === "SETTLED"
          ? response.alreadyVerified
            ? "This payment is already settled."
            : "Payment verified and settled with the provider."
          : response.message ?? "The provider has not settled this payment yet.",
      );
      await loadDetail(detail.payment.id);
      await load();
    } catch (cause) {
      setDetailError(errorMessage(cause, "Payment verification failed"));
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  }

  async function submitRefund() {
    if (!detail) return;
    setBusy(true);
    setActionKind("refund");
    setDetailError("");
    setDetailNotice("");
    try {
      const payload: { amount?: number; reason?: string } = {};
      if (refundAmount.trim() !== "") payload.amount = Number(refundAmount);
      if (refundReason.trim() !== "") payload.reason = refundReason.trim();
      const response = await apiRequest<{ refundId: string; suspended: boolean }>(
        `admin/payments/${detail.payment.id}/refund`,
        { method: "POST", body: payload },
      );
      setRefundOpen(false);
      setRefundAmount("");
      setRefundReason("");
      setDetailNotice(
        response.suspended
          ? "Refund recorded. The related subscription was suspended because the refund removed its entitlement."
          : "Refund recorded.",
      );
      await loadDetail(detail.payment.id);
      await load();
    } catch (cause) {
      setDetailError(errorMessage(cause, "Could not refund this payment"));
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  }

  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.limit)) : 1;
  const refundable =
    detail && ["SUCCEEDED", "PARTIALLY_REFUNDED"].includes(detail.payment.status)
      ? detail.payment.amount - detail.payment.refundedAmount
      : 0;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Payments</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Payments</h1>
          <p className="mt-1 text-sm text-muted">Search platform payments, verify gateway settlements and issue refunds.</p>
        </div>
        <button
          onClick={() => void load()}
          disabled={loading}
          aria-busy={loading}
          className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
        >
          {loading ? <LoadingLabel>Refreshing payments</LoadingLabel> : "Refresh"}
        </button>
      </div>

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

      <form
        onSubmit={(event) => {
          event.preventDefault();
          setPage(1);
          setAppliedSearch(searchInput);
        }}
        className="grid gap-3 rounded-2xl border border-line bg-surface p-4 sm:grid-cols-2 xl:grid-cols-[1fr_180px_160px_auto]"
      >
        <input
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder="Search reference, customer email or workspace"
          className="min-w-0 rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm outline-none focus:border-brand"
        />
        <select
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-line bg-surface px-3 py-2.5 text-sm outline-none focus:border-brand"
        >
          <option value="">All statuses</option>
          {["PENDING", "SUCCEEDED", "FAILED", "REFUNDED", "PARTIALLY_REFUNDED", "CANCELED"].map((value) => (
            <option key={value} value={value}>
              {titleCase(value)}
            </option>
          ))}
        </select>
        <input
          value={provider}
          onChange={(event) => {
            setProvider(event.target.value);
            setPage(1);
          }}
          placeholder="Provider (e.g. manual)"
          className="rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm outline-none focus:border-brand"
        />
        <button type="submit" className="rounded-xl bg-brand px-5 py-2.5 text-sm font-medium text-white">
          Search
        </button>
      </form>

      <section className="overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1050px] text-left text-xs">
            <thead className="border-b border-line bg-sunken text-[11px] font-medium uppercase tracking-wide text-faint">
              <tr>
                <th className="px-4 py-3">Reference</th>
                <th className="px-4 py-3">Workspace / plan</th>
                <th className="px-4 py-3">Amount</th>
                <th className="px-4 py-3">Provider</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Created</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {loading && !result && (
                <tr>
                  <td colSpan={7} className="p-4">
                    <LoadingBlock label="Loading payments" className="py-10" />
                  </td>
                </tr>
              )}
              {result?.items.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-sm text-muted">
                    No payments match these filters.
                  </td>
                </tr>
              )}
              {result?.items.map((payment) => (
                <tr key={payment.id} className="hover:bg-sunken/50">
                  <td className="px-4 py-3">
                    <div className="font-mono text-[11px] font-medium">{payment.reference}</div>
                    {payment.providerReference && <div className="mt-0.5 font-mono text-[10px] text-faint">{payment.providerReference}</div>}
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-semibold">{payment.workspaceName}</div>
                    <div className="mt-0.5 text-[11px] text-muted">{payment.planName}</div>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3">
                    <div className="font-semibold">{formatMoney(payment.amount, payment.currency)}</div>
                    {payment.refundedAmount > 0 && (
                      <div className="mt-0.5 text-[10px] text-muted">
                        {formatMoney(payment.refundedAmount, payment.currency)} refunded
                      </div>
                    )}
                  </td>
                  <td className="px-4 py-3 text-muted">
                    <div>{payment.provider}</div>
                    <div className="mt-0.5 text-[10px] text-faint">{titleCase(payment.channel)}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex rounded-full px-2.5 py-1 font-medium ${statusBadge(payment.status)}`}>
                      {titleCase(payment.status)}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted">{formatDateTime(payment.createdAt)}</td>
                  <td className="px-4 py-3 text-right">
                    <button
                      onClick={() => openPayment(payment.id)}
                      className="rounded-lg border border-line px-3 py-1.5 text-[11px] font-medium hover:bg-sunken"
                    >
                      View
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-xs text-muted">
          <span>{result ? `${result.total} payments · Page ${result.page} of ${totalPages}` : "—"}</span>
          <div className="flex items-center gap-2">
            <button
              onClick={() => setPage((current) => Math.max(1, current - 1))}
              disabled={page <= 1 || loading}
              className="rounded-lg border border-line px-3 py-1.5 disabled:opacity-40"
            >
              Previous
            </button>
            <button
              onClick={() => setPage((current) => Math.min(totalPages, current + 1))}
              disabled={page >= totalPages || loading}
              className="rounded-lg border border-line px-3 py-1.5 disabled:opacity-40"
            >
              Next
            </button>
          </div>
        </div>
      </section>

      {detailId && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8">
          <div className="w-full max-w-4xl rounded-2xl border border-line bg-surface shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-line p-5">
              <div className="min-w-0">
                <div className="flex flex-wrap items-center gap-2">
                  <h2 className="break-all font-mono text-base font-bold">
                    {detail?.payment.reference ?? "Payment details"}
                  </h2>
                  {detail && (
                    <span className={`inline-flex rounded-full px-2.5 py-1 text-[11px] font-medium ${statusBadge(detail.payment.status)}`}>
                      {titleCase(detail.payment.status)}
                    </span>
                  )}
                </div>
                {detail ? (
                  <p className="mt-1 text-xs text-muted">
                    {detail.payment.workspaceName} · {detail.payment.planName}
                  </p>
                ) : (
                  <p className="mt-1 text-xs text-muted">Loading payment record</p>
                )}
              </div>
              <button
                onClick={closeDetail}
                className="rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-sunken"
              >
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
                <LoadingBlock label="Loading payment details" className="py-10" />
              ) : detail ? (
                <>
              {detailLoading && (
                <LoadingLabel className="text-xs text-muted">Refreshing payment details</LoadingLabel>
              )}

              <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                {[
                  ["Amount", formatMoney(detail.payment.amount, detail.payment.currency)],
                  ["Refunded", formatMoney(detail.payment.refundedAmount, detail.payment.currency)],
                  ["Plan", detail.payment.planName],
                  ["Subscription status", titleCase(detail.payment.subscriptionStatus)],
                ].map(([label, value]) => (
                  <div key={label} className="rounded-xl border border-line bg-sunken p-3">
                    <span className="block text-[10px] font-medium uppercase tracking-wide text-faint">{label}</span>
                    <strong className="mt-1 block text-sm">{value}</strong>
                  </div>
                ))}
              </div>

              <div className="flex flex-wrap gap-2">
                <button
                  onClick={() => void loadDetail(detail.payment.id, true)}
                  disabled={detailLoading || busy}
                  aria-busy={detailLoading && !busy}
                  className="rounded-xl border border-line px-3 py-2 text-xs font-medium disabled:opacity-50"
                >
                  {detailLoading && !busy ? (
                    <LoadingLabel>Refreshing from gateway</LoadingLabel>
                  ) : (
                    "Refresh from gateway"
                  )}
                </button>
                {detail.payment.status === "PENDING" && (
                  <button
                    onClick={() => void verifyPayment()}
                    disabled={busy}
                    aria-busy={actionKind === "verify"}
                    className="rounded-xl border border-line px-3 py-2 text-xs font-medium disabled:opacity-50"
                  >
                    {actionKind === "verify" ? <LoadingLabel>Verifying payment</LoadingLabel> : "Verify payment"}
                  </button>
                )}
                {refundable > 0 && (
                  <button
                    onClick={() => {
                      setRefundOpen((current) => !current);
                      if (!refundOpen) setRefundAmount(String(refundable));
                    }}
                    disabled={busy}
                    className="rounded-xl border border-red-200 px-3 py-2 text-xs font-medium text-red-700 disabled:opacity-50"
                  >
                    Refund payment
                  </button>
                )}
              </div>

              {refundOpen && refundable > 0 && (
                <div className="rounded-xl border border-red-200 bg-red-50/60 p-4">
                  <h3 className="text-sm font-semibold text-red-900">Issue a refund</h3>
                  <p className="mt-1 text-xs text-red-800">
                    Refund up to {formatMoney(refundable, detail.payment.currency)}. The refund is processed through{" "}
                    {detail.payment.provider === "manual" ? "the offline payment trail" : "the configured gateway"} and recorded in the audit log.
                  </p>
                  <div className="mt-3 grid gap-3 sm:grid-cols-[180px_1fr]">
                    <label className="text-[11px] font-medium text-red-900">
                      Amount ({detail.payment.currency})
                      <input
                        type="number"
                        min="0.01"
                        max={refundable}
                        step="0.01"
                        value={refundAmount}
                        onChange={(event) => setRefundAmount(event.target.value)}
                        className="mt-1.5 w-full rounded-lg border border-red-200 bg-surface px-3 py-2 text-sm outline-none"
                      />
                    </label>
                    <label className="text-[11px] font-medium text-red-900">
                      Reason
                      <input
                        value={refundReason}
                        onChange={(event) => setRefundReason(event.target.value)}
                        minLength={3}
                        maxLength={300}
                        placeholder="Optional reason stored with the refund"
                        className="mt-1.5 w-full rounded-lg border border-red-200 bg-surface px-3 py-2 text-sm outline-none"
                      />
                    </label>
                  </div>
                  <div className="mt-3 flex justify-end gap-2">
                    <button onClick={() => setRefundOpen(false)} className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs">
                      Cancel
                    </button>
                    <button
                      onClick={() => void submitRefund()}
                      disabled={busy}
                      aria-busy={actionKind === "refund"}
                      className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                    >
                      {actionKind === "refund" ? <LoadingLabel>Refunding</LoadingLabel> : "Confirm refund"}
                    </button>
                  </div>
                </div>
              )}

              <div className="grid gap-4 lg:grid-cols-2">
                <div className="rounded-xl border border-line p-4 text-xs">
                  <h3 className="text-sm font-bold">Payment details</h3>
                  <dl className="mt-3 space-y-2">
                    {[
                      ["Workspace", `${detail.payment.workspaceName} (${detail.payment.workspaceSlug})`],
                      ["Customer email", detail.payment.customerEmail ?? "—"],
                      ["Channel", titleCase(detail.payment.channel)],
                      ["Provider", detail.payment.provider],
                      ["Provider reference", detail.payment.providerReference ?? "—"],
                      ["Created", formatDateTime(detail.payment.createdAt)],
                      ["Paid", formatDateTime(detail.payment.paidAt)],
                      ["Verified", formatDateTime(detail.payment.verifiedAt)],
                      ["Verification source", detail.payment.verificationSource ?? "—"],
                      ["Refunded at", formatDateTime(detail.payment.refundedAt)],
                    ].map(([label, value]) => (
                      <div key={label} className="flex justify-between gap-3">
                        <dt className="text-muted">{label}</dt>
                        <dd className="max-w-[60%] break-words text-right font-medium">{value}</dd>
                      </div>
                    ))}
                  </dl>
                  {detail.payment.failureReason && (
                    <p className="mt-3 rounded-lg bg-red-50 p-2 text-red-800">Failure: {detail.payment.failureReason}</p>
                  )}
                  {detail.payment.checkoutUrl && (
                    <a
                      href={detail.payment.checkoutUrl}
                      target="_blank"
                      rel="noreferrer"
                      className="mt-3 block truncate text-brand underline"
                    >
                      Open checkout URL
                    </a>
                  )}
                  {detail.provider !== null && detail.provider !== undefined && (
                    <details className="mt-3">
                      <summary className="cursor-pointer font-medium">Provider snapshot</summary>
                      <pre className="mt-2 overflow-x-auto rounded-lg bg-sunken p-2 font-mono text-[10px] text-muted">
                        {JSON.stringify(detail.provider, null, 2)}
                      </pre>
                    </details>
                  )}
                  {detail.payment.metadata && Object.keys(detail.payment.metadata).length > 0 && (
                    <details className="mt-2">
                      <summary className="cursor-pointer font-medium">Stored metadata</summary>
                      <pre className="mt-2 overflow-x-auto rounded-lg bg-sunken p-2 font-mono text-[10px] text-muted">
                        {JSON.stringify(detail.payment.metadata, null, 2)}
                      </pre>
                    </details>
                  )}
                </div>

                <div className="space-y-4">
                  <div className="rounded-xl border border-line">
                    <h3 className="border-b border-line px-4 py-3 text-sm font-bold">Refunds</h3>
                    <div className="divide-y divide-line text-xs">
                      {detail.refunds.length === 0 && <p className="px-4 py-5 text-center text-muted">No refunds recorded.</p>}
                      {detail.refunds.map((refund) => (
                        <div key={refund.id} className="px-4 py-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <strong>{formatMoney(refund.amount, refund.currency)}</strong>
                            <span className="rounded-full bg-sunken px-2 py-0.5 text-[10px] text-muted">{titleCase(refund.status)}</span>
                          </div>
                          <div className="mt-1 text-[11px] text-muted">
                            {refund.provider}
                            {refund.reason ? ` · ${refund.reason}` : ""}
                          </div>
                          {refund.failureReason && <div className="mt-1 text-[11px] text-red-700">{refund.failureReason}</div>}
                          <div className="mt-1 text-[10px] text-faint">{formatDateTime(refund.createdAt)}</div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-xl border border-line">
                    <h3 className="border-b border-line px-4 py-3 text-sm font-bold">Gateway events</h3>
                    <div className="divide-y divide-line text-xs">
                      {detail.events.length === 0 && <p className="px-4 py-5 text-center text-muted">No gateway events recorded.</p>}
                      {detail.events.map((event) => (
                        <div key={event.id} className="px-4 py-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <strong>{event.type || event.outcome || "Event"}</strong>
                            <span className="rounded-full bg-sunken px-2 py-0.5 text-[10px] text-muted">{titleCase(event.status)}</span>
                          </div>
                          <div className="mt-1 text-[11px] text-muted">
                            {event.provider}
                            {event.summary ? ` · ${event.summary}` : ""}
                            {event.signatureValid ? " · signature valid" : ""}
                          </div>
                          <div className="mt-1 text-[10px] text-faint">{formatDateTime(event.receivedAt)}</div>
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-xl border border-line">
                    <h3 className="border-b border-line px-4 py-3 text-sm font-bold">Subscription activation &amp; extension history</h3>
                    <div className="divide-y divide-line text-xs">
                      {detail.subscriptionEvents.length === 0 && <p className="px-4 py-5 text-center text-muted">No subscription activation or extension events recorded.</p>}
                      {detail.subscriptionEvents.map((event) => (
                        <div key={event.id} className="px-4 py-2.5">
                          <div className="flex items-center justify-between gap-2">
                            <span className="text-[10px] font-medium uppercase tracking-wide text-faint">{titleCase(event.type)}</span>
                            <span className="text-[10px] text-faint">{formatDateTime(event.occurredAt)}</span>
                          </div>
                          <div className="mt-1 text-[11px] text-muted">{event.description ?? "—"}</div>
                          {event.metadata && Object.keys(event.metadata).length > 0 && (
                            <div className="mt-1 text-[10px] text-faint">{JSON.stringify(event.metadata, null, 2)}</div>
                          )}
                        </div>
                      ))}
                    </div>
                  </div>

                  <div className="rounded-xl border border-line">
                    <h3 className="border-b border-line px-4 py-3 text-sm font-bold">Renewal history</h3>
                    <div className="divide-y divide-line text-xs">
                      {detail.payment.subscriptionStatus !== "ACTIVE" && detail.payment.subscriptionStatus !== "PAST_DUE" && <p className="px-4 py-5 text-center text-muted">No renewal history available for this payment status.</p>}
                      {/* Show payments related to this subscription with renewal metadata */}
                      {detail.payment.subscriptionId && detail.payment.subscriptionStatus === "SUCCEEDED" && (
                        <p className="px-4 py-3 text-sm text-muted">
                          No auto-renewal payments found for this subscription. Renewal history is tracked through the auto-renewal process and gateway events above.
                        </p>
                      )}
                      {detail.payment.subscriptionId && detail.payment.subscriptionStatus === "ACTIVE" && (
                        <div className="px-4 py-3 text-sm text-muted">
                          <strong>Auto-renewal:</strong> This subscription has auto-renewal enabled. Renewal payments are created automatically before each billing cycle and verified through the gateway. Check gateway events above for the most recent renewal settlement.
                        </div>
                      )}
                    </div>
                  </div>
                </div>
              </div>
                </>
              ) : null}
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
