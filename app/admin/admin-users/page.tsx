"use client";

import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";
import { errorMessage, formatDate, formatDateTime, titleCase } from "@/lib/admin/display";

type AdminRow = {
  userId: string;
  email: string;
  name: string | null;
  status: string;
  lastLoginAt: string | null;
  role: { key: string; name: string };
  grantedAt: string;
};

type Role = {
  key: string;
  name: string;
  description: string | null;
  permissions: string[];
  members: number;
};

type UserOption = {
  id: string;
  email: string;
  name: string | null;
  status: string;
  platformRole: string | null;
  platformRoleName: string | null;
};

type ModalState =
  | { type: "assign" }
  | { type: "manage"; admin: AdminRow }
  | null;

export default function Page() {
  const [admins, setAdmins] = useState<AdminRow[]>([]);
  const [roles, setRoles] = useState<Role[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [modal, setModal] = useState<ModalState>(null);
  const [roleKey, setRoleKey] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionKind, setActionKind] = useState<"save" | "remove" | null>(null);
  const [modalError, setModalError] = useState("");
  const [confirmRemove, setConfirmRemove] = useState(false);

  const [userSearch, setUserSearch] = useState("");
  const [userOptions, setUserOptions] = useState<UserOption[]>([]);
  const [userOptionsLoading, setUserOptionsLoading] = useState(false);
  const [selectedUserId, setSelectedUserId] = useState("");

  const load = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const [adminList, roleList] = await Promise.all([
        apiRequest<AdminRow[]>("admin/admins"),
        apiRequest<Role[]>("admin/roles"),
      ]);
      setAdmins(adminList);
      setRoles(roleList);
    } catch (cause) {
      setError(errorMessage(cause, "Could not load platform administrators"));
    } finally {
      setLoading(false);
    }
  }, []);

  useEffect(() => {
    // Intentional request effect; load owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void load();
  }, [load]);

  const searchUsers = useCallback(async (query: string) => {
    setUserOptionsLoading(true);
    setModalError("");
    try {
      const result = await apiRequest<{ items: UserOption[] }>(
        `admin/users?limit=20&q=${encodeURIComponent(query.trim())}`,
      );
      setUserOptions(result.items);
    } catch (cause) {
      setModalError(errorMessage(cause, "Could not search users"));
    } finally {
      setUserOptionsLoading(false);
    }
  }, []);

  async function openAssign() {
    setModal({ type: "assign" });
    setRoleKey(roles[0]?.key ?? "");
    setSelectedUserId("");
    setUserSearch("");
    setUserOptions([]);
    setModalError("");
    setConfirmRemove(false);
    await searchUsers("");
  }

  function openManage(admin: AdminRow) {
    setModal({ type: "manage", admin });
    setRoleKey(admin.role.key);
    setModalError("");
    setConfirmRemove(false);
  }

  async function saveRole() {
    if (!modal || !roleKey) return;
    const userId = modal.type === "manage" ? modal.admin.userId : selectedUserId;
    if (!userId) {
      setModalError("Select a user first");
      return;
    }
    setBusy(true);
    setActionKind("save");
    setModalError("");
    try {
      await apiRequest(`admin/users/${userId}/role`, { method: "PUT", body: { roleKey } });
      const roleName = roles.find((role) => role.key === roleKey)?.name ?? roleKey;
      setNotice(`Platform role set to ${roleName}`);
      setModal(null);
      await load();
    } catch (cause) {
      setModalError(errorMessage(cause, "Could not update platform role"));
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  }

  async function removeRole() {
    if (!modal || modal.type !== "manage") return;
    setBusy(true);
    setActionKind("remove");
    setModalError("");
    try {
      await apiRequest(`admin/users/${modal.admin.userId}/role`, { method: "DELETE" });
      setNotice(`Platform role removed from ${modal.admin.email}`);
      setModal(null);
      await load();
    } catch (cause) {
      setModalError(errorMessage(cause, "Could not remove platform role"));
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  }

  return (
    <div className="space-y-5">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Admin users</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Admin users</h1>
          <p className="mt-1 text-sm text-muted">Assign platform roles to existing accounts and review role permissions.</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => void load()}
            disabled={loading}
            aria-busy={loading}
            className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
          >
            {loading ? <LoadingLabel>Refreshing admins</LoadingLabel> : "Refresh"}
          </button>
          <button onClick={() => void openAssign()} className="rounded-xl bg-brand px-4 py-2.5 text-xs font-medium text-white">
            Assign platform role
          </button>
        </div>
      </div>

      {notice && (
        <div role="status" className="rounded-xl border border-emerald-200 bg-emerald-50 p-3 text-sm text-emerald-800">
          {notice}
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
            onClick={() => void load()}
            disabled={loading}
            className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
          >
            {loading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
          </button>
        </div>
      )}

      {loading && roles.length === 0 ? (
        <section className="rounded-2xl border border-line bg-surface">
          <LoadingBlock label="Loading platform roles" className="py-10" />
        </section>
      ) : (
      <div className="grid gap-4 md:grid-cols-2 xl:grid-cols-4">
        {roles.map((role) => (
          <article key={role.key} className="rounded-2xl border border-line bg-surface p-5">
            <div className="flex items-start justify-between gap-2">
              <h2 className="text-sm font-bold">{role.name}</h2>
              <span className="rounded-full bg-sunken px-2.5 py-1 text-[10px] font-medium text-muted">
                {role.members} member{role.members === 1 ? "" : "s"}
              </span>
            </div>
            <p className="mt-2 min-h-[40px] text-xs leading-5 text-muted">{role.description ?? "No description."}</p>
            <p className="mt-3 border-t border-line pt-3 text-[11px] text-faint">
              {role.permissions.length} permission{role.permissions.length === 1 ? "" : "s"}
            </p>
          </article>
        ))}
      </div>
      )}

      <section className="overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="border-b border-line px-5 py-4">
          <h2 className="text-sm font-bold">Platform administrators</h2>
          <p className="mt-0.5 text-xs text-faint">Accounts with access to the platform administration area.</p>
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[850px] text-left text-xs">
            <thead className="border-b border-line bg-sunken text-[11px] font-medium uppercase tracking-wide text-faint">
              <tr>
                <th className="px-4 py-3">Administrator</th>
                <th className="px-4 py-3">Platform role</th>
                <th className="px-4 py-3">Account status</th>
                <th className="px-4 py-3">Granted</th>
                <th className="px-4 py-3">Last login</th>
                <th className="px-4 py-3" />
              </tr>
            </thead>
            <tbody className="divide-y divide-line">
              {loading && admins.length === 0 && (
                <tr>
                  <td colSpan={6} className="p-4">
                    <LoadingBlock label="Loading administrators" className="py-10" />
                  </td>
                </tr>
              )}
              {!loading && admins.length === 0 && (
                <tr>
                  <td colSpan={6} className="px-4 py-10 text-center text-sm text-muted">
                    No platform administrators found.
                  </td>
                </tr>
              )}
              {admins.map((admin) => (
                <tr key={admin.userId} className="hover:bg-sunken/50">
                  <td className="px-4 py-3">
                    <div className="font-semibold">{admin.name ?? "Unnamed administrator"}</div>
                    <div className="mt-0.5 text-[11px] text-muted">{admin.email}</div>
                  </td>
                  <td className="px-4 py-3">
                    <span className="inline-flex rounded-full bg-violet-50 px-2.5 py-1 font-medium text-violet-700">
                      {admin.role.name}
                    </span>
                  </td>
                  <td className="px-4 py-3">
                    <span
                      className={`inline-flex rounded-full px-2.5 py-1 font-medium ${
                        admin.status === "ACTIVE" ? "bg-emerald-50 text-emerald-700" : "bg-red-50 text-red-700"
                      }`}
                    >
                      {titleCase(admin.status)}
                    </span>
                  </td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted">{formatDate(admin.grantedAt)}</td>
                  <td className="whitespace-nowrap px-4 py-3 text-muted">{formatDateTime(admin.lastLoginAt)}</td>
                  <td className="px-4 py-3 text-right">
                    <button
                      onClick={() => openManage(admin)}
                      className="rounded-lg border border-line px-3 py-1.5 text-[11px] font-medium hover:bg-sunken"
                    >
                      Manage role
                    </button>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </section>

      <p className="text-[11px] leading-5 text-faint">
        Platform roles are separate from workspace memberships. Only Super Admins can grant the Super Admin role, nobody can
        change their own platform role, and every change is recorded in the audit log.
      </p>

      {modal && (
        <div className="fixed inset-0 z-50 flex items-start justify-center overflow-y-auto bg-black/40 p-4 sm:p-8">
          <div className="w-full max-w-2xl rounded-2xl border border-line bg-surface shadow-2xl">
            <div className="flex items-center justify-between border-b border-line p-5">
              <div>
                <h2 className="text-lg font-bold">{modal.type === "assign" ? "Assign platform role" : "Manage platform role"}</h2>
                {modal.type === "manage" && (
                  <p className="mt-0.5 text-xs text-muted">
                    {modal.admin.name ?? "Unnamed administrator"} · {modal.admin.email}
                  </p>
                )}
              </div>
              <button onClick={() => setModal(null)} className="rounded-lg border border-line px-3 py-1.5 text-xs hover:bg-sunken">
                Close
              </button>
            </div>
            <div className="space-y-4 p-5">
              {modalError && (
                <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                  {modalError}
                </div>
              )}

              {modal.type === "assign" && (
                <div>
                  <form
                    onSubmit={(event) => {
                      event.preventDefault();
                      void searchUsers(userSearch);
                    }}
                    className="flex gap-2"
                  >
                    <input
                      value={userSearch}
                      onChange={(event) => setUserSearch(event.target.value)}
                      placeholder="Search existing accounts by email or name"
                      className="min-w-0 flex-1 rounded-xl border border-line bg-sunken px-3 py-2.5 text-sm outline-none focus:border-brand"
                    />
                    <button type="submit" className="rounded-xl border border-line px-4 py-2 text-xs font-medium">
                      Search
                    </button>
                  </form>
                  <div className="mt-3 max-h-64 divide-y divide-line overflow-y-auto rounded-xl border border-line">
                    {userOptionsLoading && (
                      <LoadingBlock label="Searching users" size="sm" className="py-5" />
                    )}
                    {!userOptionsLoading && userOptions.length === 0 && (
                      <p className="px-3 py-5 text-center text-xs text-muted">No matching accounts. The user must already have an account.</p>
                    )}
                    {userOptions.map((user) => (
                      <label
                        key={user.id}
                        className={`flex cursor-pointer items-center gap-3 px-3 py-2.5 text-xs ${
                          selectedUserId === user.id ? "bg-sunken" : "hover:bg-sunken/50"
                        }`}
                      >
                        <input
                          type="radio"
                          name="assign-user"
                          checked={selectedUserId === user.id}
                          onChange={() => setSelectedUserId(user.id)}
                        />
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{user.name ?? "Unnamed user"}</span>
                          <span className="block truncate text-[11px] text-muted">{user.email}</span>
                        </span>
                        <span className="whitespace-nowrap text-[10px] text-faint">
                          {user.platformRoleName ? `Current: ${user.platformRoleName}` : "No platform role"}
                        </span>
                      </label>
                    ))}
                  </div>
                </div>
              )}

              <label className="block text-[11px] font-medium text-muted">
                Platform role
                <select
                  value={roleKey}
                  onChange={(event) => setRoleKey(event.target.value)}
                  className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm outline-none focus:border-brand"
                >
                  {roles.map((role) => (
                    <option key={role.key} value={role.key}>
                      {role.name} · {role.permissions.length} permissions
                    </option>
                  ))}
                </select>
                <span className="mt-1 block text-[10px] text-faint">
                  {roles.find((role) => role.key === roleKey)?.description ?? ""}
                </span>
              </label>

              {modal.type === "manage" && (
                <div className="rounded-xl border border-red-200 bg-red-50/50 p-4">
                  <h3 className="text-xs font-semibold text-red-900">Remove platform access</h3>
                  <p className="mt-1 text-[11px] text-red-800">
                    Removes this account&apos;s platform role without deleting the user or their workspace memberships.
                  </p>
                  {!confirmRemove ? (
                    <button
                      onClick={() => setConfirmRemove(true)}
                      className="mt-3 rounded-lg border border-red-200 bg-surface px-3 py-1.5 text-xs font-medium text-red-700"
                    >
                      Remove platform role
                    </button>
                  ) : (
                    <div className="mt-3 flex flex-wrap gap-2">
                      <button onClick={() => setConfirmRemove(false)} className="rounded-lg border border-line bg-surface px-3 py-1.5 text-xs">
                        Keep role
                      </button>
                      <button
                        onClick={() => void removeRole()}
                        disabled={busy}
                        aria-busy={actionKind === "remove"}
                        className="rounded-lg bg-red-600 px-3 py-1.5 text-xs font-medium text-white disabled:opacity-50"
                      >
                        {actionKind === "remove" ? <LoadingLabel>Removing role</LoadingLabel> : "Confirm removal"}
                      </button>
                    </div>
                  )}
                </div>
              )}
            </div>
            <div className="flex justify-end gap-2 border-t border-line p-5">
              <button onClick={() => setModal(null)} className="rounded-xl border border-line px-4 py-2.5 text-xs font-medium">
                Cancel
              </button>
              <button
                onClick={() => void saveRole()}
                disabled={busy || !roleKey || (modal.type === "assign" && !selectedUserId)}
                aria-busy={actionKind === "save"}
                className="rounded-xl bg-brand px-5 py-2.5 text-xs font-medium text-white disabled:opacity-50"
              >
                {actionKind === "save"
                  ? <LoadingLabel>Saving role</LoadingLabel>
                  : modal.type === "assign" ? "Assign role" : "Save role change"}
              </button>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
