"use client";

import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";

type Phase = "draft" | "scheduled" | "active" | "expired" | "disabled" | "archived";
type Status = "DRAFT" | "SCHEDULED" | "PUBLISHED" | "ARCHIVED";
type AnnouncementType = "INFORMATION" | "MAINTENANCE" | "UPDATE" | "WARNING";
type Audience = "ALL_USERS" | "SUBSCRIBERS" | "PLAN" | "WORKSPACE";

type Announcement = {
  id: string;
  title: string;
  body: string;
  type: AnnouncementType;
  audience: Audience;
  planKey: string | null;
  workspaceId: string | null;
  status: Status;
  isEnabled: boolean;
  startsAt: string | null;
  endsAt: string | null;
  phase: Phase;
  createdAt: string;
  updatedAt: string;
  deliveries: number;
  seen?: number;
  dismissed?: number;
};

type Delivery = { userId: string; email: string; name: string; deliveredAt: string; seenAt: string | null; dismissedAt: string | null };
type Detail = Announcement & {
  workspaceName: string | null;
  visible: boolean;
  stats: { delivered: number; seen: number; dismissed: number };
  recentDeliveries: Delivery[];
};

type Options = {
  plans: { key: string; name: string }[];
  workspaces: { id: string; name: string; slug: string }[];
};

type ListResponse = { items: Announcement[]; total: number; options: Options };

type Draft = {
  id?: string;
  title: string;
  body: string;
  type: AnnouncementType;
  audience: Audience;
  planKey: string;
  workspaceId: string;
  startsAt: string;
  endsAt: string;
  isEnabled: boolean;
};

const typeNames: Record<AnnouncementType, string> = { INFORMATION: "Information", MAINTENANCE: "Maintenance", UPDATE: "Update", WARNING: "Warning" };
const audienceNames: Record<Audience, string> = { ALL_USERS: "All users", SUBSCRIBERS: "Subscribers", PLAN: "Specific plan", WORKSPACE: "Specific workspace" };
const phaseNames: Record<Phase, string> = { draft: "Draft", scheduled: "Scheduled", active: "Active", expired: "Expired", disabled: "Disabled", archived: "Archived" };
const phaseClasses: Record<Phase, string> = {
  draft: "bg-sunken text-muted",
  scheduled: "bg-blue-50 text-blue-700",
  active: "bg-emerald-50 text-emerald-700",
  expired: "bg-amber-50 text-amber-800",
  disabled: "bg-sunken text-muted",
  archived: "bg-sunken text-faint",
};
const input = "mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-xs outline-none focus:border-brand";

const blankDraft = (): Draft => ({
  title: "",
  body: "",
  type: "INFORMATION",
  audience: "ALL_USERS",
  planKey: "",
  workspaceId: "",
  startsAt: "",
  endsAt: "",
  isEnabled: true,
});

const toInput = (iso: string | null) => (iso ? new Date(iso).toISOString().slice(0, 16) : "");
const prettyDate = (iso: string | null) => (iso ? new Date(iso).toLocaleString() : "—");

export default function Page() {
  const [list, setList] = useState<ListResponse | null>(null);
  const [loading, setLoading] = useState(true);
  const [detailId, setDetailId] = useState<string | null>(null);
  const [detail, setDetail] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [form, setForm] = useState<Draft | null>(null);
  const [filter, setFilter] = useState<"" | Status>("");
  const [search, setSearch] = useState("");
  const [scheduleAt, setScheduleAt] = useState("");
  const [busy, setBusy] = useState(false);
  const [actionKind, setActionKind] = useState<string | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams();
      if (filter) params.set("status", filter);
      if (search.trim()) params.set("q", search.trim());
      const query = params.toString();
      const result = await apiRequest<ListResponse>(`admin/announcements${query ? `?${query}` : ""}`);
      setList(result);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load announcements");
    } finally {
      setLoading(false);
    }
  }, [filter, search]);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void reload();
    }, 250);
    return () => window.clearTimeout(timer);
  }, [reload]);

  async function openDetail(id: string) {
    setDetailId(id);
    setDetail(null);
    setError("");
    setDetailError("");
    setDetailLoading(true);
    setForm(null);
    setScheduleAt("");
    try {
      setDetail(await apiRequest<Detail>(`admin/announcements/${id}`));
    } catch (cause) {
      setDetailError(cause instanceof Error ? cause.message : "Could not load announcement");
    } finally {
      setDetailLoading(false);
    }
  }

  function closeDetail() {
    setDetailId(null);
    setDetail(null);
    setDetailLoading(false);
    setDetailError("");
  }

  function openForm(item?: Announcement) {
    if (!item) {
      setForm(blankDraft());
    } else {
      setForm({
        id: item.id,
        title: item.title,
        body: item.body,
        type: item.type,
        audience: item.audience,
        planKey: item.planKey ?? "",
        workspaceId: item.workspaceId ?? "",
        startsAt: toInput(item.startsAt),
        endsAt: toInput(item.endsAt),
        isEnabled: item.isEnabled,
      });
    }
    setDetailId(null);
    setDetail(null);
    setDetailError("");
    setError("");
  }

  async function saveForm() {
    if (!form) return;
    if (form.title.trim().length < 2 || form.body.trim().length < 2) {
      setError("Title and message must each be at least 2 characters.");
      return;
    }
    if (form.audience === "PLAN" && !form.planKey) {
      setError("Choose a plan for plan-targeted announcements.");
      return;
    }
    if (form.audience === "WORKSPACE" && !form.workspaceId) {
      setError("Choose a workspace for workspace-targeted announcements.");
      return;
    }
    setBusy(true);
    setActionKind("save");
    setError("");
    const payload = {
      title: form.title.trim(),
      body: form.body.trim(),
      type: form.type,
      audience: form.audience,
      planKey: form.audience === "PLAN" ? form.planKey : null,
      workspaceId: form.audience === "WORKSPACE" ? form.workspaceId : null,
      startsAt: form.startsAt ? new Date(form.startsAt).toISOString() : null,
      endsAt: form.endsAt ? new Date(form.endsAt).toISOString() : null,
      isEnabled: form.isEnabled,
    };
    try {
      if (form.id) {
        await apiRequest(`admin/announcements/${form.id}`, {
          method: "PATCH",
          body: { ...payload, planKey: payload.planKey ?? undefined, workspaceId: payload.workspaceId ?? undefined },
        });
      } else {
        const body: Record<string, unknown> = {
          title: payload.title,
          body: payload.body,
          type: payload.type,
          audience: payload.audience,
          isEnabled: payload.isEnabled,
        };
        if (payload.planKey) body.planKey = payload.planKey;
        if (payload.workspaceId) body.workspaceId = payload.workspaceId;
        if (payload.startsAt) body.startsAt = payload.startsAt;
        if (payload.endsAt) body.endsAt = payload.endsAt;
        await apiRequest("admin/announcements", { method: "POST", body });
      }
      const editedId = form.id;
      setForm(null);
      await reload();
      setNotice(editedId ? "Announcement updated" : "Announcement created as draft");
      if (editedId) await openDetail(editedId);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not save announcement");
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  }

  async function runAction(id: string, action: string, body?: Record<string, unknown>, label?: string) {
    setBusy(true);
    setActionKind(action);
    setError("");
    try {
      await apiRequest(`admin/announcements/${id}/${action}`, { method: "POST", ...(body ? { body } : {}) });
      await reload();
      await openDetail(id);
      setNotice(label ?? "Announcement updated");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update announcement");
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  }

  async function archive(id: string) {
    if (!window.confirm("Archive this announcement? Delivery history is kept, and it will no longer be shown to subscribers.")) return;
    setBusy(true);
    setActionKind("archive");
    setError("");
    try {
      await apiRequest(`admin/announcements/${id}`, { method: "DELETE" });
      closeDetail();
      await reload();
      setNotice("Announcement archived");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not archive announcement");
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  }

  if (!list) {
    return (
      <section className="space-y-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Announcements</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Announcements</h1>
          <p className="mt-1 text-sm text-muted">Create, schedule and target platform notices, and track delivery to subscribers.</p>
        </div>
        {error ? (
          <div
            role="alert"
            className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-4 text-sm text-red-800"
          >
            <span>{error}</span>
            <button
              type="button"
              onClick={() => void reload()}
              disabled={loading}
              className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
            >
              {loading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
            </button>
          </div>
        ) : (
          <section className="rounded-2xl border border-line bg-surface">
            <LoadingBlock label="Loading announcements" className="py-16" />
          </section>
        )}
      </section>
    );
  }

  const audienceLabel = (item: Announcement) => {
    if (item.audience === "PLAN") return `Plan · ${item.planKey ?? "—"}`;
    if (item.audience === "WORKSPACE") return `Workspace · ${list.options.workspaces.find((w) => w.id === item.workspaceId)?.name ?? "—"}`;
    return audienceNames[item.audience];
  };

  return (
    <section className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <div className="mb-2 text-xs font-medium text-faint">Platform administration · Announcements</div>
          <h1 className="text-2xl font-bold tracking-tight sm:text-[28px]">Announcements</h1>
          <p className="mt-1 text-sm text-muted">Create, schedule and target platform notices, and track delivery to subscribers.</p>
        </div>
        <div className="flex gap-2">
          <button
            onClick={() => void reload()}
            disabled={loading}
            aria-busy={loading}
            className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
          >
            {loading ? <LoadingLabel>Refreshing announcements</LoadingLabel> : "Refresh"}
          </button>
          <button onClick={() => openForm()} className="rounded-xl bg-brand px-4 py-2.5 text-xs font-semibold text-white">New announcement</button>
        </div>
      </div>
      {error && !detailId && !form && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800"
        >
          <span>{error}</span>
          <button
            type="button"
            onClick={() => void reload()}
            disabled={loading}
            className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
          >
            {loading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
          </button>
        </div>
      )}

      <div className="overflow-hidden rounded-2xl border border-line bg-surface">
        <div className="flex flex-wrap gap-3 border-b border-line p-4">
          <input value={search} onChange={(e) => setSearch(e.target.value)} placeholder="Search title or message" className="min-w-[220px] flex-1 rounded-lg border border-line bg-sunken px-3 py-2 text-xs" />
          <select value={filter} onChange={(e) => setFilter(e.target.value as "" | Status)} className="rounded-lg border border-line bg-surface px-3 py-2 text-xs">
            <option value="">All statuses</option>
            <option value="DRAFT">Draft</option>
            <option value="SCHEDULED">Scheduled</option>
            <option value="PUBLISHED">Published</option>
            <option value="ARCHIVED">Archived</option>
          </select>
          <span className="self-center text-[11px] text-faint">{list.total} announcements</span>
          {loading && <LoadingLabel className="self-center text-[11px] text-muted">Refreshing</LoadingLabel>}
        </div>
        <div className="overflow-x-auto">
          <table className="w-full min-w-[980px] text-left">
            <thead className="bg-sunken text-[10px] uppercase text-faint">
              <tr>{["Title", "Type", "Audience", "Status", "Window", "Delivery", "Updated", ""].map((label) => <th key={label} className="px-3 py-3">{label}</th>)}</tr>
            </thead>
            <tbody className="divide-y divide-line">
              {list.items.map((item) => (
                <tr key={item.id} onClick={() => void openDetail(item.id)} className="cursor-pointer text-xs hover:bg-sunken/50">
                  <td className="max-w-72 px-3 py-3"><b className="block truncate">{item.title}</b><span className="line-clamp-1 text-[10px] text-faint">{item.body}</span></td>
                  <td className="px-3 py-3">{typeNames[item.type]}</td>
                  <td className="px-3 py-3">{audienceLabel(item)}</td>
                  <td className="px-3 py-3"><span className={`rounded-full px-2 py-0.5 text-[10px] ${phaseClasses[item.phase]}`}>{phaseNames[item.phase]}</span></td>
                  <td className="px-3 py-3 text-[11px] text-muted">{prettyDate(item.startsAt)}<span className="block text-[10px] text-faint">to {prettyDate(item.endsAt)}</span></td>
                  <td className="px-3 py-3 text-[11px] text-muted">{item.deliveries} delivered<span className="block text-[10px] text-faint">{item.seen ?? 0} seen · {item.dismissed ?? 0} dismissed</span></td>
                  <td className="px-3 py-3 text-[11px] text-muted">{prettyDate(item.updatedAt)}</td>
                  <td className="px-3 py-3"><button onClick={(e) => { e.stopPropagation(); openForm(item); }} disabled={item.status === "ARCHIVED"} className="rounded-lg border border-line px-2.5 py-1.5 text-[11px] disabled:opacity-40">Edit</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        {!list.items.length && <p className="p-8 text-center text-xs text-muted">No announcements found.</p>}
      </div>

      {notice && <div className="fixed bottom-5 right-5 z-50 rounded-xl bg-ink px-4 py-3 text-sm text-surface shadow-xl">{notice}<button onClick={() => setNotice("")} className="ml-4">×</button></div>}

      {detailId && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onMouseDown={(e) => { if (e.target === e.currentTarget) closeDetail(); }}>
          <aside className="flex h-full w-full max-w-2xl flex-col overflow-y-auto bg-surface shadow-xl">
            <header className="sticky top-0 z-10 flex items-start justify-between gap-3 border-b border-line bg-surface p-5">
              <div>
                <p className="text-[10px] uppercase tracking-widest text-faint">
                  {detail ? `${detail.id} · ${typeNames[detail.type]}` : "Announcement"}
                </p>
                <h2 className="mt-1 font-bold">{detail?.title ?? "Announcement details"}</h2>
                {detail && (
                  <div className="mt-2 flex flex-wrap gap-2">
                    <span className={`rounded-full px-2 py-0.5 text-[10px] ${phaseClasses[detail.phase]}`}>{phaseNames[detail.phase]}</span>
                    <span className="rounded-full bg-sunken px-2 py-0.5 text-[10px] text-muted">{audienceNames[detail.audience]}</span>
                    <span className="rounded-full bg-sunken px-2 py-0.5 text-[10px] text-muted">{detail.isEnabled ? "Enabled" : "Disabled"}</span>
                  </div>
                )}
              </div>
              <button onClick={closeDetail} className="rounded-lg border border-line px-3 py-2 text-xs">Close</button>
            </header>
            <div className="space-y-4 p-5">
              {detailError && (
                <div
                  role="alert"
                  className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800"
                >
                  <span>{detailError}</span>
                  {!detail && detailId && (
                    <button
                      type="button"
                      onClick={() => void openDetail(detailId)}
                      disabled={detailLoading}
                      className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
                    >
                      {detailLoading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
                    </button>
                  )}
                </div>
              )}
              {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">{error}</div>}
              {detailLoading && !detail ? (
                <LoadingBlock label="Loading announcement details" className="py-10" />
              ) : detail ? (
                <>
              <Card title="Message"><p className="whitespace-pre-wrap text-xs leading-5">{detail.body}</p></Card>
              <div className="grid grid-cols-3 gap-3">
                {([["Delivered", detail.stats.delivered], ["Seen", detail.stats.seen], ["Dismissed", detail.stats.dismissed]] as [string, number][]).map(([label, value]) => (
                  <div key={label} className="rounded-xl border border-line bg-sunken/40 p-3"><span className="block text-[10px] text-faint">{label}</span><b className="mt-1 block text-lg">{value}</b></div>
                ))}
              </div>
              <Card title="Targeting & schedule">
                <div className="space-y-2 text-xs">
                  <Info label="Audience" value={detail.audience === "PLAN" ? `Plan · ${detail.planKey ?? "—"}` : detail.audience === "WORKSPACE" ? `Workspace · ${detail.workspaceName ?? "—"}` : audienceNames[detail.audience]} />
                  <Info label="Start" value={prettyDate(detail.startsAt)} />
                  <Info label="Expiry" value={prettyDate(detail.endsAt)} />
                  <Info label="Visible to subscribers now" value={detail.visible ? "Yes" : "No"} />
                  <Info label="Last updated" value={prettyDate(detail.updatedAt)} />
                </div>
              </Card>
              {detail.status !== "ARCHIVED" && (
                <Card title="Actions">
                  <div className="flex flex-wrap gap-2">
                    <button disabled={busy} onClick={() => openForm(detail)} className="rounded-lg border border-line px-3 py-2 text-xs disabled:opacity-50">Edit</button>
                    <button disabled={busy} aria-busy={actionKind === "publish"} onClick={() => void runAction(detail.id, "publish", undefined, "Announcement published")} className="rounded-lg bg-brand px-3 py-2 text-xs font-semibold text-white disabled:opacity-50">
                      {actionKind === "publish" ? <LoadingLabel>Publishing</LoadingLabel> : "Publish now"}
                    </button>
                    {detail.isEnabled ? (
                      <button disabled={busy} aria-busy={actionKind === "disable"} onClick={() => void runAction(detail.id, "disable", undefined, "Announcement disabled")} className="rounded-lg border border-line px-3 py-2 text-xs disabled:opacity-50">
                        {actionKind === "disable" ? <LoadingLabel>Disabling</LoadingLabel> : "Disable"}
                      </button>
                    ) : (
                      <button disabled={busy} aria-busy={actionKind === "enable"} onClick={() => void runAction(detail.id, "enable", undefined, "Announcement enabled")} className="rounded-lg border border-line px-3 py-2 text-xs disabled:opacity-50">
                        {actionKind === "enable" ? <LoadingLabel>Enabling</LoadingLabel> : "Enable"}
                      </button>
                    )}
                    <button disabled={busy} aria-busy={actionKind === "archive"} onClick={() => void archive(detail.id)} className="rounded-lg border border-red-200 px-3 py-2 text-xs text-red-600 disabled:opacity-50">
                      {actionKind === "archive" ? <LoadingLabel>Archiving</LoadingLabel> : "Archive"}
                    </button>
                  </div>
                  <div className="mt-4 flex flex-wrap items-end gap-2 border-t border-line pt-4">
                    <label className="min-w-56 flex-1 text-[10px] font-medium text-faint">
                      Schedule start (UTC)
                      <input type="datetime-local" value={scheduleAt} onChange={(e) => setScheduleAt(e.target.value)} className={input} />
                    </label>
                    <button
                      disabled={busy || !scheduleAt}
                      aria-busy={actionKind === "schedule"}
                      onClick={() => void runAction(detail.id, "schedule", { startsAt: new Date(scheduleAt).toISOString() }, "Announcement scheduled")}
                      className="rounded-lg border border-line px-3 py-2.5 text-xs disabled:opacity-50"
                    >
                      {actionKind === "schedule" ? <LoadingLabel>Scheduling</LoadingLabel> : "Schedule"}
                    </button>
                  </div>
                </Card>
              )}
              <Card title={`Recent deliveries (${detail.recentDeliveries.length})`}>
                {detail.recentDeliveries.length ? (
                  <ul className="divide-y divide-line text-xs">
                    {detail.recentDeliveries.map((delivery) => (
                      <li key={delivery.userId} className="py-2">
                        <div className="flex justify-between gap-2"><span><b>{delivery.name}</b> <span className="text-faint">{delivery.email}</span></span><span className="text-[10px] text-faint">delivered {prettyDate(delivery.deliveredAt)}</span></div>
                        <span className="mt-0.5 block text-[10px] text-muted">seen {prettyDate(delivery.seenAt)} · dismissed {prettyDate(delivery.dismissedAt)}</span>
                      </li>
                    ))}
                  </ul>
                ) : <p className="text-xs text-faint">No deliveries recorded yet. Delivery is tracked when a subscriber surfaces the announcement.</p>}
              </Card>
                </>
              ) : null}
            </div>
          </aside>
        </div>
      )}

      {form && (
        <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onMouseDown={(e) => { if (e.target === e.currentTarget) setForm(null); }}>
          <aside className="flex h-full w-full max-w-xl flex-col overflow-y-auto bg-surface shadow-xl">
            <header className="sticky top-0 z-10 flex items-center justify-between border-b border-line bg-surface p-5">
              <h2 className="font-bold">{form.id ? "Edit announcement" : "New announcement"}</h2>
              <button onClick={() => setForm(null)} className="rounded-lg border border-line px-3 py-2 text-xs">Close ×</button>
            </header>
            <div className="space-y-4 p-5">
              {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">{error}</div>}
              <label className="block text-xs font-medium">Title<input maxLength={180} value={form.title} onChange={(e) => setForm({ ...form, title: e.target.value })} className={input} /></label>
              <label className="block text-xs font-medium">Message<textarea rows={6} maxLength={10000} value={form.body} onChange={(e) => setForm({ ...form, body: e.target.value })} className={input} /></label>
              <div className="grid gap-4 sm:grid-cols-2">
                <label className="text-xs font-medium">
                  Type
                  <select value={form.type} onChange={(e) => setForm({ ...form, type: e.target.value as AnnouncementType })} className={input}>
                    {(Object.keys(typeNames) as AnnouncementType[]).map((value) => <option key={value} value={value}>{typeNames[value]}</option>)}
                  </select>
                </label>
                <label className="text-xs font-medium">
                  Target audience
                  <select value={form.audience} onChange={(e) => setForm({ ...form, audience: e.target.value as Audience })} className={input}>
                    {(Object.keys(audienceNames) as Audience[]).map((value) => <option key={value} value={value}>{audienceNames[value]}</option>)}
                  </select>
                </label>
                {form.audience === "PLAN" && (
                  <label className="text-xs font-medium sm:col-span-2">
                    Plan
                    <select value={form.planKey} onChange={(e) => setForm({ ...form, planKey: e.target.value })} className={input}>
                      <option value="">Select a plan</option>
                      {list.options.plans.map((plan) => <option key={plan.key} value={plan.key}>{plan.name} ({plan.key})</option>)}
                    </select>
                  </label>
                )}
                {form.audience === "WORKSPACE" && (
                  <label className="text-xs font-medium sm:col-span-2">
                    Workspace
                    <select value={form.workspaceId} onChange={(e) => setForm({ ...form, workspaceId: e.target.value })} className={input}>
                      <option value="">Select a workspace</option>
                      {list.options.workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name} ({workspace.slug})</option>)}
                    </select>
                  </label>
                )}
                <label className="text-xs font-medium">
                  Starts at (optional)
                  <input type="datetime-local" value={form.startsAt} onChange={(e) => setForm({ ...form, startsAt: e.target.value })} className={input} />
                </label>
                <label className="text-xs font-medium">
                  Expires at (optional)
                  <input type="datetime-local" value={form.endsAt} onChange={(e) => setForm({ ...form, endsAt: e.target.value })} className={input} />
                </label>
              </div>
              <label className="flex items-center gap-2 text-xs">
                <input type="checkbox" checked={form.isEnabled} onChange={(e) => setForm({ ...form, isEnabled: e.target.checked })} className="accent-orange-600" />
                Enabled
              </label>
              <p className="text-[10px] leading-4 text-faint">New announcements are saved as drafts unless a future start date is provided. Use the announcement actions to publish or schedule explicitly.</p>
              <div className="flex justify-end gap-2 border-t border-line pt-4">
                <button onClick={() => setForm(null)} className="rounded-lg border border-line px-3 py-2 text-xs">Cancel</button>
                <button disabled={busy} aria-busy={actionKind === "save"} onClick={() => void saveForm()} className="rounded-lg bg-brand px-4 py-2 text-xs font-semibold text-white disabled:opacity-50">
                  {actionKind === "save" ? <LoadingLabel>{form.id ? "Saving changes" : "Creating announcement"}</LoadingLabel> : form.id ? "Save changes" : "Create announcement"}
                </button>
              </div>
            </div>
          </aside>
        </div>
      )}
    </section>
  );
}

function Card({ title, children }: { title: string; children: React.ReactNode }) {
  return (
    <section className="rounded-xl border border-line p-4">
      <h3 className="mb-3 text-sm font-semibold">{title}</h3>
      {children}
    </section>
  );
}

function Info({ label, value }: { label: string; value: string }) {
  return (
    <div className="flex justify-between gap-4 border-t border-line py-2 first:border-0">
      <span className="text-faint">{label}</span>
      <span className="text-right">{value}</span>
    </div>
  );
}
