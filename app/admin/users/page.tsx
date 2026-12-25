"use client";

import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { errorMessage, formatDate, formatDateTime, titleCase } from "@/lib/admin/display";

type AccountStatus = "ACTIVE" | "DISABLED";

type UserRow = {
  id: string;
  email: string;
  name: string | null;
  status: AccountStatus;
  emailVerified: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  workspaces: number;
  platformRole: string | null;
  platformRoleName: string | null;
};

type ListResult = {
  items: UserRow[];
  total: number;
  page: number;
  limit: number;
};

type UserDetail = {
  id: string;
  email: string;
  name: string | null;
  status: AccountStatus;
  emailVerified: boolean;
  lastLoginAt: string | null;
  createdAt: string;
  platformRole: { key: string; name: string } | null;
  workspaces: { id: string; name: string; status: string; joinedAt: string; roles: string[] }[];
  activity: { id: string; action: string; targetType: string; targetId: string | null; workspaceId: string | null; createdAt: string }[];
};

export default function Page() {
  const [result, setResult] = useState<ListResult | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [searchInput, setSearchInput] = useState("");
  const [appliedSearch, setAppliedSearch] = useState("");
  const [status, setStatus] = useState("");
  const [page, setPage] = useState(1);
  const [detail, setDetail] = useState<UserDetail | null>(null);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [actionBusy, setActionBusy] = useState(false);
  const [actionKind, setActionKind] = useState<"verify" | "suspend" | "delete" | null>(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteReason, setDeleteReason] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const query = new URLSearchParams({ page: String(page), limit: "20" });
      if (appliedSearch.trim()) query.set("q", appliedSearch.trim());
      if (status) query.set("status", status);
      setResult(await apiRequest<ListResult>(`admin/users?${query.toString()}`));
    } catch (cause) {
      setError(errorMessage(cause, "Could not load users"));
    } finally {
      setLoading(false);
    }
  }, [appliedSearch, page, status]);

  useEffect(() => {
    // Intentional request effect; load owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const openUser = useCallback(async (userId: string) => {
    setDetailId(userId);
    setDetail({ id: userId } as UserDetail);
    setDetailError("");
    setDetailLoading(true);
    setDeleteOpen(false);
    setDeleteReason("");
    try {
      setDetail(await apiRequest<UserDetail>(`admin/users/${userId}`));
      setError("");
    } catch (cause) {
      const text = errorMessage(cause, "Could not load user details");
      setDetail(null);
      setDetailError(text);
      setError(text);
    } finally {
      setDetailLoading(false);
    }
  }, []);

  const closeDetail = () => {
    setDetailId(null);
    setDetail(null);
    setDetailError("");
    setDeleteOpen(false);
  };

  async function runAction(
    kind: "verify" | "suspend",
    action: () => Promise<unknown>,
    message: string,
  ) {
    setActionBusy(true);
    setActionKind(kind);
    setError("");
    setNotice("");
    setDetailError("");
    try {
      await action();
      setNotice(message);
      await load();
      if (detail) {
        try {
          setDetail(await apiRequest<UserDetail>(`admin/users/${detail.id}`));
        } catch (cause) {
          setDetailError(errorMessage(cause, "User was updated but details could not be reloaded"));
        }
      }
    } catch (cause) {
      const text = errorMessage(cause, "Action failed");
      setError(text);
      if (detail) setDetailError(text);
    } finally {
      setActionBusy(false);
      setActionKind(null);
    }
  }

  async function toggleVerified() {
    if (!detail) return;
    await runAction(
      "verify",
      () =>
        apiRequest(`admin/users/${detail.id}`, {
          method: "PATCH",
          body: { emailVerified: !detail.emailVerified },
        }),
      detail.emailVerified ? "Email marked as unverified" : "Email marked as verified",
    );
  }

  async function toggleSuspended() {
    if (!detail) return;
    const suspending = detail.status === "ACTIVE";
    await runAction(
      "suspend",
      () =>
        apiRequest(`admin/users/${detail.id}/${suspending ? "suspend" : "reactivate"}`, {
          method: "POST",
        }),
      suspending ? "User suspended and sessions revoked" : "User reactivated",
    );
  }

  async function deleteUser() {
    if (!detail) return;
    setActionBusy(true);
    setActionKind("delete");
    setError("");
    setDetailError("");
    setNotice("");
    try {
      const query = deleteReason.trim() ? `?reason=${encodeURIComponent(deleteReason.trim())}` : "";
      await apiRequest(`admin/users/${detail.id}${query}`, { method: "DELETE" });
      setNotice("User anonymized and removed from active accounts");
      closeDetail();
      await load();
    } catch (cause) {
      const text = errorMessage(cause, "Could not delete user");
      setError(text);
      setDetailError(text);
    } finally {
      setActionBusy(false);
      setActionKind(null);
    }
  }

  const totalPages = result ? Math.max(1, Math.ceil(result.total / result.limit)) : 1;
  const statusBadge = (value: AccountStatus) =>
    value === "ACTIVE" ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700";

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Users</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Users</h1>
          <p className="mt-1 text-sm text-muted">Search accounts, inspect workspace memberships and manage account access.</p>
        </div>
        <button
          onClick={() => void load()}
          disabled={loading}
          aria-busy={loading}
          className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
        >
          {loading ? <LoadingLabel>Refreshing users</LoadingLabel> : "Refresh"}
        </button>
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

      <form
        onSubmit={(event) => {
          event.preventDefault();
          setPage(1);
          setAppliedSearch(searchInput);
        }}
        className="grid gap-3 rounded-2xl border border-line bg-surface p-4 sm:grid-cols-[1fr_200px_auto]"
      >
        <input
          value={searchInput}
          onChange={(event) => setSearchInput(event.target.value)}
          placeholder="Search by email or display name"
          className="min-w-0 rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm outline-none focus:border-brand"
        />
        <select
          value={status}
          onChange={(event) => {
            setStatus(event.target.value);
            setPage(1);
          }}
          className="rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm outline-none focus:border-brand"
        >
          <option value="">All statuses</option>
          <option value="ACTIVE">Active</option>
          <option value="DISABLED">Disabled</option>
        </select>
        <button type="submit" className="rounded-xl bg-brand px-5 py-2.5 text-sm font-medium text-white">
          Search
        </button>
      </form>

      <section className="overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="overflow-x-auto">
          <table className="w-full min-w-[900px] text-left text-xs">
            <thead className="border-b border-line bg-sunken text-[11px] font-medium uppercase tracking-wide text-faint">
              <tr>
                <th className="px-4 py-3">User</th>
                <th className="px-4 py-3">Status</th>
                <th className="px-4 py-3">Email verified</th>
                <th className="px-4 py-3">Workspaces</th>
                <th className="px-4 py-3">Platform role</th>
                <th className="px-4 py-3">Last login</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {loading && !result && (
                <tr>
                  <td colSpan={7} className="p-4">
                    <LoadingBlock label="Loading users" className="py-8" />
                  </td>
                </tr>
              )}
              {result?.items.length === 0 && (
                <tr>
                  <td colSpan={7} className="px-4 py-10 text-center text-sm text-muted">
                    No users match these filters.
                  </td>
                </tr>
              )}
              {result?.items.map((user) => (
                <tr key={user.id} className="hover:bg-sunken/50">
                  <td className="px-4 py-3">
                    <div className="font-semibold">{user.name ?? "Unnamed user"}</div>
                    <div className="mt-0.5 text-[11px] text-muted">{user.email}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span className={`inline-flex rounded-full px-2.5 py-1 font-medium ${statusBadge(user.status)}`}>
                      {titleCase(user.status)}
                    </span>
                  </td>
                  <td className="px-4 py-3 text-muted">{user.emailVerified ? "Verified" : "Not verified"}</td>
                  <td className="px-4 py-3 text-muted">{user.workspaces}</td>
                  <td className="px-4 py-3">
                    {user.platformRoleName ? (
                      <span className="inline-flex rounded-full bg-violet-50 px-2.5 py-1 font-medium text-violet-700">
                        {user.platformRoleName}
                      </span>
                    ) : (
                      <span className="text-faint">—</span>
                    )}
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted">{formatDateTime(user.lastLoginAt)}</td>
                  <td className="px-4 py-3 text-right">
                    <button
                      onClick={() => void openUser(user.id)}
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
          <span>{result ? `${result.total} users · Page ${result.page} of ${totalPages}` : "—"}</span>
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
          <div className="w-full max-w-3xl rounded-2xl border border-line bg-surface shadow-2xl">
            <div className="flex items-start justify-between gap-4 border-b border-line p-5">
              <div className="min-w-0">
                <h2 className="truncate text-lg font-bold">{detail?.email || "User details"}</h2>
                {detail?.name && <p className="mt-0.5 text-xs text-muted">{detail.name}</p>}
              </div>
              <button
                onClick={closeDetail}
                className="rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-sunken"
              >
                Close
              </button>
            </div>

            <div className="max-h-[70vh] space-y-5 overflow-y-auto p-5">
              {detailError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800"
                >
                  <span>{detailError}</span>
                  {!detail && detailId && (
                    <button
                      type="button"
                      onClick={() => void openUser(detailId)}
                      disabled={detailLoading}
                      className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
                    >
                      {detailLoading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
                    </button>
                  )}
                </div>
              )}
              {detailLoading ? (
                <LoadingBlock label="Loading user details" className="py-10" />
              ) : detail?.createdAt ? (
                <>
                  <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
                    {[
                      ["Account status", titleCase(detail.status)],
                      ["Email verified", detail.emailVerified ? "Yes" : "No"],
                      ["Platform role", detail.platformRole?.name ?? "None"],
                      ["Created", formatDate(detail.createdAt)],
                    ].map(([label, value]) => (
                      <div key={label} className="rounded-xl border border-line bg-sunken p-3">
                        <span className="block text-[10px] font-medium uppercase tracking-wide text-faint">{label}</span>
                        <strong className="mt-1 block text-sm">{value}</strong>
                      </div>
                    ))}
                  </div>

                  <div className="flex flex-wrap gap-2">
                    <button
                      onClick={() => void toggleVerified()}
                      disabled={actionBusy}
                      aria-busy={actionKind === "verify"}
                      className="rounded-xl border border-line px-3 py-2 text-xs font-medium disabled:opacity-50"
                    >
                      {actionKind === "verify"
                        ? <LoadingLabel>Updating verification</LoadingLabel>
                        : detail.emailVerified ? "Mark email unverified" : "Mark email verified"}
                    </button>
                    <button
                      onClick={() => void toggleSuspended()}
                      disabled={actionBusy}
                      aria-busy={actionKind === "suspend"}
                      className="rounded-xl border border-line px-3 py-2 text-xs font-medium disabled:opacity-50"
                    >
                      {actionKind === "suspend"
                        ? <LoadingLabel>Updating access</LoadingLabel>
                        : detail.status === "ACTIVE" ? "Suspend account" : "Reactivate account"}
                    </button>
                    <button
                      onClick={() => setDeleteOpen((current) => !current)}
                      disabled={actionBusy}
                      className="rounded-xl border border-red-200 px-3 py-2 text-xs font-medium text-red-700 disabled:opacity-50"
                    >
                      Delete account
                    </button>
                  </div>

                  {deleteOpen && (
                    <div className="rounded-xl border border-red-200 bg-red-50/60 p-4">
                      <h3 className="text-sm font-semibold text-red-900">Anonymize this account</h3>
                      <p className="mt-1 text-xs text-red-800">
                        Personal details and sessions are removed while financial and audit records are retained. Platform
                        roles must be revoked first, and this action cannot be undone.
                      </p>
                      <textarea
                        value={deleteReason}
                        onChange={(event) => setDeleteReason(event.target.value)}
                        maxLength={500}
                        rows={2}
                        placeholder="Optional reason recorded in the audit log"
                        className="mt-3 w-full rounded-xl border border-red-200 bg-surface px-3 py-2 text-sm outline-none"
                      />
                      <div className="mt-3 flex justify-end gap-2">
                        <button
                          onClick={() => setDeleteOpen(false)}
                          className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs"
                        >
                          Cancel
                        </button>
                        <button
                          onClick={() => void deleteUser()}
                          disabled={actionBusy}
                          className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                        >
                          {actionKind === "delete" ? <LoadingLabel>Deleting account</LoadingLabel> : "Confirm delete"}
                        </button>
                      </div>
                    </div>
                  )}

                  <div>
                    <h3 className="text-sm font-bold">Workspace memberships</h3>
                    <div className="mt-2 overflow-hidden rounded-xl border border-line">
                      <table className="w-full text-left text-xs">
                        <thead className="bg-sunken text-[10px] uppercase tracking-wide text-faint">
                          <tr>
                            <th className="px-3 py-2">Workspace</th>
                            <th className="px-3 py-2">Membership</th>
                            <th className="px-3 py-2">Roles</th>
                            <th className="px-3 py-2">Joined</th>
                          </tr>
                        </thead>
                        <tbody className="divide-y divide-line">
                          {detail.workspaces.length === 0 && (
                            <tr>
                              <td colSpan={4} className="px-3 py-5 text-center text-muted">
                                No active workspace memberships.
                              </td>
                            </tr>
                          )}
                          {detail.workspaces.map((workspace) => (
                            <tr key={workspace.id}>
                              <td className="px-3 py-2.5 font-medium">{workspace.name}</td>
                              <td className="px-3 py-2.5 text-muted">{titleCase(workspace.status)}</td>
                              <td className="px-3 py-2.5 text-muted">{workspace.roles.join(", ") || "—"}</td>
                              <td className="px-3 py-2.5 text-muted">{formatDate(workspace.joinedAt)}</td>
                            </tr>
                          ))}
                        </tbody>
                      </table>
                    </div>
                  </div>

                  <div>
                    <h3 className="text-sm font-bold">Recent user activity</h3>
                    <div className="mt-2 divide-y divide-line rounded-xl border border-line">
                      {detail.activity.length === 0 && (
                        <p className="px-3 py-5 text-center text-xs text-muted">No recorded activity.</p>
                      )}
                      {detail.activity.map((entry) => (
                        <div key={entry.id} className="flex items-start justify-between gap-3 px-3 py-2.5 text-xs">
                          <div>
                            <span className="font-medium">{titleCase(entry.action.replace(/\./g, "_"))}</span>
                            <span className="ml-2 text-faint">
                              {entry.targetType}
                              {entry.targetId ? ` · ${entry.targetId}` : ""}
                            </span>
                          </div>
                          <time className="whitespace-nowrap text-[10px] text-faint">{formatDateTime(entry.createdAt)}</time>
                        </div>
                      ))}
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
