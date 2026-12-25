"use client";

import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { errorMessage, formatDate, formatDateTime, formatMoney, titleCase } from "@/lib/admin/display";

type CouponType = "PERCENTAGE" | "FIXED_AMOUNT";

type Coupon = {
  id: string;
  code: string;
  type: CouponType;
  percentOff: number | null;
  amountOff: number | null;
  currency: string | null;
  maxRedemptions: number | null;
  redemptionCount: number;
  remainingRedemptions: number | null;
  startsAt: string | null;
  expiresAt: string | null;
  isActive: boolean;
  expired: boolean;
  createdAt: string;
  updatedAt: string;
};

type ListResult = {
  items: Coupon[];
  total: number;
  page: number;
  limit: number;
  counts: { total: number; active: number; expired: number; redemptions: number };
};

type Redemption = {
  id: string;
  workspaceId: string;
  workspaceName: string;
  ownerEmail: string;
  paymentId: string;
  payment: { id: string; reference: string; amount: number; currency: string; status: string } | null;
  redeemedAt: string;
};

type RedemptionResult = {
  coupon: { id: string; code: string };
  items: Redemption[];
  total: number;
  page: number;
  limit: number;
};

type FormState = {
  code: string;
  type: CouponType;
  percentOff: string;
  amountOff: string;
  currency: string;
  maxRedemptions: string;
  startsAt: string;
  expiresAt: string;
  isActive: boolean;
};

const emptyForm: FormState = {
  code: "",
  type: "PERCENTAGE",
  percentOff: "20",
  amountOff: "",
  currency: "USD",
  maxRedemptions: "",
  startsAt: "",
  expiresAt: "",
  isActive: true,
};

const field = "mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand";
const labelClass = "block text-[11px] font-medium text-muted";

function toLocalInput(value: string | null): string {
  if (!value) return "";
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return "";
  const local = new Date(date.getTime() - date.getTimezoneOffset() * 60_000);
  return local.toISOString().slice(0, 16);
}

function fromLocalInput(value: string): string | undefined {
  if (!value) return undefined;
  const date = new Date(value);
  return Number.isNaN(date.getTime()) ? undefined : date.toISOString();
}

function toForm(coupon: Coupon): FormState {
  return {
    code: coupon.code,
    type: coupon.type,
    percentOff: coupon.percentOff === null ? "" : String(coupon.percentOff),
    amountOff: coupon.amountOff === null ? "" : String(coupon.amountOff),
    currency: coupon.currency ?? "USD",
    maxRedemptions: coupon.maxRedemptions === null ? "" : String(coupon.maxRedemptions),
    startsAt: toLocalInput(coupon.startsAt),
    expiresAt: toLocalInput(coupon.expiresAt),
    isActive: coupon.isActive,
  };
}

function discountLabel(coupon: Coupon): string {
  if (coupon.type === "PERCENTAGE") return `${coupon.percentOff ?? 0}% off`;
  return `${formatMoney(coupon.amountOff ?? 0, coupon.currency ?? "USD")} off`;
}

export default function Page() {
  const [result, setResult] = useState<ListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [activeFilter, setActiveFilter] = useState("");
  const [typeFilter, setTypeFilter] = useState("");
  const [page, setPage] = useState(1);
  const [busyId, setBusyId] = useState<string | null>(null);
  const [busyKind, setBusyKind] = useState<"toggle" | "delete" | null>(null);
  const [formOpen, setFormOpen] = useState(false);
  const [editing, setEditing] = useState<Coupon | null>(null);
  const [form, setForm] = useState<FormState>(emptyForm);
  const [saving, setSaving] = useState(false);
  const [deleteTarget, setDeleteTarget] = useState<Coupon | null>(null);
  const [redemptionsFor, setRedemptionsFor] = useState<Coupon | null>(null);
  const [redemptions, setRedemptions] = useState<RedemptionResult | null>(null);
  const [redemptionsPage, setRedemptionsPage] = useState(1);
  const [redemptionsLoading, setRedemptionsLoading] = useState(false);
  const [redemptionsError, setRedemptionsError] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ page: String(page), limit: "20" });
      if (appliedSearch.trim()) query.set("q", appliedSearch.trim());
      if (activeFilter) query.set("active", activeFilter);
      if (typeFilter) query.set("type", typeFilter);
      setResult(await apiRequest<ListResult>(`admin/coupons?${query.toString()}`));
    } catch (cause) {
      setError(errorMessage(cause, "Could not load coupons"));
    } finally {
      setLoading(false);
    }
  }, [activeFilter, appliedSearch, page, typeFilter]);

  useEffect(() => {
    // Intentional request effect; load owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const loadRedemptions = useCallback(async (couponId: string, targetPage: number) => {
    setRedemptionsLoading(true);
    setRedemptionsError("");
    try {
      setRedemptions(
        await apiRequest<RedemptionResult>(`admin/coupons/${couponId}/redemptions?page=${targetPage}&limit=10`),
      );
    } catch (cause) {
      setRedemptionsError(errorMessage(cause, "Could not load coupon redemptions"));
    } finally {
      setRedemptionsLoading(false);
    }
  }, []);

  useEffect(() => {
    if (!redemptionsFor) return;
    // Intentional request effect; loadRedemptions owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadRedemptions(redemptionsFor.id, redemptionsPage);
  }, [loadRedemptions, redemptionsFor, redemptionsPage]);

  function openCreate() {
    setEditing(null);
    setForm(emptyForm);
    setFormOpen(true);
    setError("");
  }

  function openEdit(coupon: Coupon) {
    setEditing(coupon);
    setForm(toForm(coupon));
    setFormOpen(true);
    setError("");
  }

  async function saveCoupon(event: React.FormEvent) {
    event.preventDefault();
    setSaving(true);
    setError("");
    try {
      const payload: Record<string, unknown> = {
        code: form.code.trim().toUpperCase(),
        type: form.type,
        isActive: form.isActive,
      };
      if (form.type === "PERCENTAGE") payload.percentOff = Number(form.percentOff);
      else {
        payload.amountOff = Number(form.amountOff);
        payload.currency = form.currency.trim().toUpperCase();
      }
      if (form.maxRedemptions.trim() !== "") payload.maxRedemptions = Number(form.maxRedemptions);
      const startsAt = fromLocalInput(form.startsAt);
      const expiresAt = fromLocalInput(form.expiresAt);
      if (startsAt) payload.startsAt = startsAt;
      if (expiresAt) payload.expiresAt = expiresAt;

      if (editing) await apiRequest(`admin/coupons/${editing.id}`, { method: "PATCH", body: payload });
      else await apiRequest("admin/coupons", { method: "POST", body: payload });
      setFormOpen(false);
      setEditing(null);
      setNotice(editing ? "Coupon updated" : "Coupon created");
      await load();
    } catch (cause) {
      setError(errorMessage(cause, "Could not save coupon"));
    } finally {
      setSaving(false);
    }
  }

  async function toggleCoupon(coupon: Coupon) {
    setBusyId(coupon.id);
    setBusyKind("toggle");
    setError("");
    setNotice("");
    try {
      await apiRequest(`admin/coupons/${coupon.id}/${coupon.isActive ? "disable" : "enable"}`, { method: "POST" });
      setNotice(`${coupon.code} ${coupon.isActive ? "disabled" : "enabled"}`);
      await load();
    } catch (cause) {
      setError(errorMessage(cause, "Could not update coupon"));
    } finally {
      setBusyId(null);
      setBusyKind(null);
    }
  }

  async function removeCoupon() {
    if (!deleteTarget) return;
    setBusyId(deleteTarget.id);
    setBusyKind("delete");
    setError("");
    setNotice("");
    try {
      const response = await apiRequest<{ archived: boolean; deleted: boolean }>(`admin/coupons/${deleteTarget.id}`, {
        method: "DELETE",
      });
      setNotice(response.archived ? `${deleteTarget.code} archived because it has redemptions` : `${deleteTarget.code} deleted`);
      setDeleteTarget(null);
      await load();
    } catch (cause) {
      setError(errorMessage(cause, "Could not delete coupon"));
      setDeleteTarget(null);
    } finally {
      setBusyId(null);
      setBusyKind(null);
    }
  }

  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.limit)) : 1;
  const redemptionPages = redemptions ? Math.max(1, Math.ceil(redemptions.total / redemptions.limit)) : 1;

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Coupons</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Coupons</h1>
          <p className="mt-1 text-sm text-muted">Create promotional discounts, control redemption caps and inspect usage.</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => void load()}
            disabled={loading}
            aria-busy={loading}
            className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
          >
            {loading ? <LoadingLabel>Refreshing coupons</LoadingLabel> : "Refresh"}
          </button>
          <button onClick={openCreate} className="rounded-xl bg-brand px-4 py-2.5 text-xs font-medium text-white">
            New coupon
          </button>
        </div>
      </div>

      {result && (
        <div className="grid grid-cols-2 gap-3 lg:grid-cols-4">
          {[
            ["Total coupons", result.counts.total],
            ["Currently active", result.counts.active],
            ["Expired", result.counts.expired],
            ["Total redemptions", result.counts.redemptions],
          ].map(([label, value]) => (
            <div key={String(label)} className="rounded-2xl border border-line bg-surface p-4">
              <span className="text-xs font-medium text-muted">{label}</span>
              <strong className="mt-1 block text-2xl font-bold">{value}</strong>
            </div>
          ))}
        </div>
      )}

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

      <form
        onSubmit={(event) => {
          event.preventDefault();
          setPage(1);
          setAppliedSearch(searchInput);
        }}
        className="grid gap-3 rounded-2xl border border-line bg-surface p-4 sm:grid-cols-2 xl:grid-cols-[1fr_170px_190px_auto]"
      >
        <input
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder="Search coupon code"
          className="min-w-0 rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm outline-none focus:border-brand"
        />
        <select
          value={activeFilter}
          onChange={(event) => {
            setActiveFilter(event.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-line bg-surface px-3 py-2.5 text-sm outline-none focus:border-brand"
        >
          <option value="">All statuses</option>
          <option value="true">Active</option>
          <option value="false">Inactive</option>
        </select>
        <select
          value={typeFilter}
          onChange={(event) => {
            setTypeFilter(event.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-line bg-surface px-3 py-2.5 text-sm outline-none focus:border-brand"
        >
          <option value="">All types</option>
          <option value="PERCENTAGE">Percentage</option>
          <option value="FIXED_AMOUNT">Fixed amount</option>
        </select>
        <button type="submit" className="rounded-xl bg-brand px-5 py-2.5 text-sm font-medium text-white">
          Search
        </button>
      </form>

      <section className="overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[1050px] text-left text-xs">
            <thead className="border-b border-line bg-sunken text-[11px] font-medium uppercase tracking-wide text-faint">
              <tr>
                <th className="px-4 py-3">Code</th>
                <th className="px-4 py-3">Discount</th>
                <th className="px-4 py-3">Redemptions</th>
                <th className="px-4 py-3">Window</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {loading && !result && (
                <tr>
                  <td colSpan={6} className="p-4">
                    <LoadingBlock label="Loading coupons" className="py-10" />
                  </td>
                </tr>
              )}
              {result?.items.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-sm text-muted">
                    No coupons match these filters.
                  </td>
                </tr>
              )}
              {result?.items.map((coupon) => (
                <tr key={coupon.id} className="hover:bg-sunken/50">
                  <td className="px-4 py-3">
                    <span className="rounded-lg bg-sunken px-2.5 py-1 font-mono text-xs font-semibold">{coupon.code}</span>
                  </td>
                  <td className="px-4 py-3">
                    <div className="font-medium">{discountLabel(coupon)}</div>
                    <div className="mt-0.5 text-[11px] text-faint">{titleCase(coupon.type)}</div>
                  </td>
                  <td className="px-4 py-3 text-muted">
                    {coupon.redemptionCount}
                    {coupon.maxRedemptions !== null ? ` / ${coupon.maxRedemptions}` : " / unlimited"}
                  </td>
                  <td className="px-4 py-3 text-muted">
                    <div>Starts: {formatDate(coupon.startsAt)}</div>
                    <div>Ends: {formatDate(coupon.expiresAt)}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex rounded-full px-2.5 py-1 font-medium ${
                        coupon.expired
                          ? "bg-amber-50 text-amber-700"
                          : coupon.isActive
                            ? "bg-emerald-50 text-emerald-700"
                            : "bg-sunken text-muted"
                      }`}
                    >
                      {coupon.expired ? "Expired" : coupon.isActive ? "Active" : "Inactive"}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-right">
                    <div className="flex justify-end gap-1.5">
                      <button onClick={() => openEdit(coupon)} className="rounded-lg border border-line px-2.5 py-1.5 text-[11px] hover:bg-sunken">
                        Edit
                      </button>
                      <button
                        onClick={() => {
                          setRedemptionsFor(coupon);
                          setRedemptions(null);
                          setRedemptionsError("");
                          setRedemptionsLoading(true);
                          setRedemptionsPage(1);
                        }}
                        className="rounded-lg border border-line px-2.5 py-1.5 text-[11px] hover:bg-sunken"
                      >
                        Redemptions
                      </button>
                      <button
                        onClick={() => void toggleCoupon(coupon)}
                        disabled={busyId === coupon.id}
                        aria-busy={busyId === coupon.id && busyKind === "toggle"}
                        className="rounded-lg border border-line px-2.5 py-1.5 text-[11px] hover:bg-sunken disabled:opacity-50"
                      >
                        {busyId === coupon.id && busyKind === "toggle" ? (
                          <LoadingLabel>Updating</LoadingLabel>
                        ) : coupon.isActive ? (
                          "Disable"
                        ) : (
                          "Enable"
                        )}
                      </button>
                      <button
                        onClick={() => setDeleteTarget(coupon)}
                        disabled={busyId === coupon.id}
                        className="rounded-lg border border-red-200 px-2.5 py-1.5 text-[11px] text-red-700 hover:bg-red-50 disabled:opacity-50"
                      >
                        Delete
                      </button>
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line px-4 py-3 text-xs text-muted">
          <span>{result ? `${result.total} coupons · Page ${result.page} of ${totalPages}` : "—"}</span>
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

      {formOpen && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8">
          <form onSubmit={(event) => void saveCoupon(event)} className="w-full max-w-2xl rounded-2xl border border-line bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-line p-5">
              <h2 className="text-lg font-bold">{editing ? `Edit ${editing.code}` : "New coupon"}</h2>
              <button type="button" onClick={() => setFormOpen(false)} className="rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-sunken">
                Close
              </button>
            </div>
            <div className="max-h-[70vh] space-y-4 overflow-y-auto p-5">
              {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">{error}</div>}
              <div className="grid gap-4 sm:grid-cols-2">
                <label className={labelClass}>
                  Coupon code
                  <input
                    value={form.code}
                    onChange={(event) => setForm({ ...form, code: event.target.value.toUpperCase() })}
                    required
                    minLength={3}
                    maxLength={40}
                    pattern="[A-Za-z0-9][A-Za-z0-9_-]{2,39}"
                    placeholder="LAUNCH20"
                    className={`${field} font-mono`}
                  />
                </label>
                <label className={labelClass}>
                  Discount type
                  <select
                    value={form.type}
                    onChange={(event) => {
                      const type = event.target.value as CouponType;
                      setForm({
                        ...form,
                        type,
                        percentOff: type === "PERCENTAGE" && !form.percentOff ? "20" : form.percentOff,
                        amountOff: type === "FIXED_AMOUNT" && !form.amountOff ? "10" : form.amountOff,
                      });
                    }}
                    className={field}
                  >
                    <option value="PERCENTAGE">Percentage off</option>
                    <option value="FIXED_AMOUNT">Fixed amount off</option>
                  </select>
                </label>
              </div>
              {form.type === "PERCENTAGE" ? (
                <label className={labelClass}>
                  Percent off (0–100)
                  <input type="number" min="0.01" max="100" step="0.01" value={form.percentOff} onChange={(event) => setForm({ ...form, percentOff: event.target.value })} required className={field} />
                </label>
              ) : (
                <div className="grid gap-4 sm:grid-cols-2">
                  <label className={labelClass}>
                    Amount off
                    <input type="number" min="0.01" step="0.01" value={form.amountOff} onChange={(event) => setForm({ ...form, amountOff: event.target.value })} required className={field} />
                  </label>
                  <label className={labelClass}>
                    Currency
                    <input value={form.currency} onChange={(event) => setForm({ ...form, currency: event.target.value.toUpperCase() })} required minLength={3} maxLength={3} className={field} />
                  </label>
                </div>
              )}
              <div className="grid gap-4 sm:grid-cols-3">
                <label className={labelClass}>
                  Max redemptions
                  <input type="number" min="1" step="1" value={form.maxRedemptions} onChange={(event) => setForm({ ...form, maxRedemptions: event.target.value })} placeholder="Unlimited" className={field} />
                </label>
                <label className={labelClass}>
                  Starts at
                  <input type="datetime-local" value={form.startsAt} onChange={(event) => setForm({ ...form, startsAt: event.target.value })} className={field} />
                </label>
                <label className={labelClass}>
                  Expires at
                  <input type="datetime-local" value={form.expiresAt} onChange={(event) => setForm({ ...form, expiresAt: event.target.value })} className={field} />
                </label>
              </div>
              <label className="flex items-center gap-2 text-xs font-medium">
                <input type="checkbox" checked={form.isActive} onChange={(event) => setForm({ ...form, isActive: event.target.checked })} />
                Coupon is active
              </label>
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
                  <LoadingLabel>{editing ? "Saving changes" : "Creating coupon"}</LoadingLabel>
                ) : editing ? (
                  "Save changes"
                ) : (
                  "Create coupon"
                )}
              </button>
            </div>
          </form>
        </div>
      )}

      {deleteTarget && (
        <div className="fixed inset-0 z-[60] grid place-items-center bg-black/40 p-4">
          <div className="w-full max-w-md rounded-2xl border border-line bg-surface p-5 shadow-2xl">
            <h2 className="text-base font-bold">Delete {deleteTarget.code}?</h2>
            <p className="mt-2 text-xs leading-5 text-muted">
              Unredeemed coupons are deleted permanently. Coupons with redemptions are archived (disabled) to keep financial history intact.
            </p>
            <div className="mt-5 flex justify-end gap-2">
              <button onClick={() => setDeleteTarget(null)} className="rounded-xl border border-line px-4 py-2 text-xs font-medium">
                Cancel
              </button>
              <button
                onClick={() => void removeCoupon()}
                disabled={busyId === deleteTarget.id}
                aria-busy={busyId === deleteTarget.id && busyKind === "delete"}
                className="rounded-xl bg-red-600 px-4 py-2 text-xs font-medium text-white disabled:opacity-50"
              >
                {busyId === deleteTarget.id && busyKind === "delete" ? (
                  <LoadingLabel>Deleting coupon</LoadingLabel>
                ) : (
                  "Confirm"
                )}
              </button>
            </div>
          </div>
        </div>
      )}

      {redemptionsFor && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8">
          <div className="w-full max-w-3xl rounded-2xl border border-line bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-line p-5">
              <div>
                <h2 className="text-lg font-bold">Redemptions · {redemptionsFor.code}</h2>
                <p className="mt-0.5 text-xs text-muted">Read-only history of coupon usage.</p>
              </div>
              <button onClick={() => setRedemptionsFor(null)} className="rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-sunken">
                Close
              </button>
            </div>
            <div className="max-h-[65vh] overflow-y-auto p-5">
              {redemptionsLoading && redemptions && !redemptionsError && (
                <LoadingLabel className="mb-3 text-xs text-muted">Refreshing redemptions</LoadingLabel>
              )}
              {redemptionsError ? (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800"
                >
                  <span>{redemptionsError}</span>
                  <button
                    type="button"
                    onClick={() => void loadRedemptions(redemptionsFor.id, redemptionsPage)}
                    disabled={redemptionsLoading}
                    className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
                  >
                    {redemptionsLoading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
                  </button>
                </div>
              ) : redemptionsLoading && !redemptions ? (
                <LoadingBlock label="Loading redemptions" className="py-10" />
              ) : redemptions?.items.length === 0 ? (
                <p className="py-10 text-center text-sm text-muted">This coupon has not been redeemed yet.</p>
              ) : (
                <div className="overflow-hidden rounded-xl border border-line">
                  <table className="w-full text-left text-xs">
                    <thead className="bg-sunken text-[10px] uppercase tracking-wide text-faint">
                      <tr>
                        <th className="px-3 py-2">Workspace</th>
                        <th className="px-3 py-2">Payment</th>
                        <th className="px-3 py-2">Redeemed</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-line">
                      {redemptions?.items.map((item) => (
                        <tr key={item.id}>
                          <td className="px-3 py-2.5">
                            <div className="font-medium">{item.workspaceName}</div>
                            <div className="text-[11px] text-muted">{item.ownerEmail}</div>
                          </td>
                          <td className="px-3 py-2.5">
                            {item.payment ? (
                              <>
                                <div className="font-medium">{formatMoney(item.payment.amount, item.payment.currency)}</div>
                                <div className="font-mono text-[10px] text-faint">{item.payment.reference}</div>
                              </>
                            ) : (
                              <span className="text-faint">No payment linked</span>
                            )}
                          </td>
                          <td className="whitespace-nowrap px-3 py-2.5 text-muted">{formatDateTime(item.redeemedAt)}</td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
            {redemptions && (
              <div className="flex items-center justify-between border-t border-line px-5 py-3 text-xs text-muted">
                <span>
                  {redemptions.total} redemptions · Page {redemptions.page} of {redemptionPages}
                </span>
                <div className="flex gap-2">
                  <button
                    onClick={() => {
                      setRedemptionsLoading(true);
                      setRedemptionsPage((current) => Math.max(1, current - 1));
                    }}
                    disabled={redemptionsPage <= 1 || redemptionsLoading}
                    className="rounded-lg border border-line px-3 py-1.5 disabled:opacity-40"
                  >
                    Previous
                  </button>
                  <button
                    onClick={() => {
                      setRedemptionsLoading(true);
                      setRedemptionsPage((current) => Math.min(redemptionPages, current + 1));
                    }}
                    disabled={redemptionsPage >= redemptionPages || redemptionsLoading}
                    className="rounded-lg border border-line px-3 py-1.5 disabled:opacity-40"
                  >
                    Next
                  </button>
                </div>
              </div>
            )}
          </div>
        </div>
      )}
    </div>
  );
}
