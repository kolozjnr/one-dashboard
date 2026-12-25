"use client";

import { useCallback, useEffect, useMemo, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";

type Status = "OPEN" | "IN_PROGRESS" | "WAITING_ON_CUSTOMER" | "RESOLVED" | "CLOSED";
type Priority = "LOW" | "NORMAL" | "HIGH" | "URGENT";
type Attachment = { id: string; fileName: string; contentType: string; size: number };
type Message = { id: string; body: string; isStaff: boolean; isInternal: boolean; createdAt: string; attachments: Attachment[] };
type Ticket = { id: string; subject: string; category: string; status: Status; priority: Priority; workspaceId: string; workspaceName: string; requesterEmail: string; requesterName: string; assignedAdminId: string | null; assignedAdmin: { id: string; name: string } | null; createdAt: string; updatedAt: string; messages: number };
type Detail = Omit<Ticket, "messages"> & { messages: Message[]; attachments: Attachment[] };
type Agent = { id: string; name: string; email: string };
type PageResult = { items: Ticket[]; total: number; counts?: Record<Status, number> };

const statusNames: Record<Status, string> = { OPEN: "Open", IN_PROGRESS: "In Progress", WAITING_ON_CUSTOMER: "Waiting for Customer", RESOLVED: "Resolved", CLOSED: "Closed" };
const priorityNames: Record<Priority, string> = { LOW: "Low", NORMAL: "Normal", HIGH: "High", URGENT: "Urgent" };
const statuses = Object.keys(statusNames) as Status[];
const priorities = Object.keys(priorityNames) as Priority[];
const PAGE_SIZE = 50;
const input = "mt-1 block w-full rounded-lg border border-line bg-surface px-3 py-2 text-xs text-ink";
const prettyDate = (value: string) => new Date(value).toLocaleString();

export default function Page() {
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [agents, setAgents] = useState<Agent[]>([]);
  const [total, setTotal] = useState(0);
  const [statusCounts, setStatusCounts] = useState<Partial<Record<Status, number>>>({});
  const [filter, setFilter] = useState<"ALL" | Status>("ALL");
  const [priority, setPriority] = useState<"ALL" | Priority>("ALL");
  const [search, setSearch] = useState("");
  const [page, setPage] = useState(1);
  const [loading, setLoading] = useState(true);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Detail | null>(null);
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [reply, setReply] = useState("");
  const [note, setNote] = useState(false);
  const [busy, setBusy] = useState(false);
  const [actionKind, setActionKind] = useState<"update" | "reply" | "note" | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");

  const reload = useCallback(async () => {
    setLoading(true);
    setError("");
    try {
      const params = new URLSearchParams({ page: String(page), limit: String(PAGE_SIZE) });
      if (filter !== "ALL") params.set("status", filter);
      if (priority !== "ALL") params.set("priority", priority);
      if (search.trim()) params.set("q", search.trim());
      const [result, agentRows] = await Promise.all([
        apiRequest<PageResult>(`admin/support?${params}`),
        apiRequest<Agent[]>("admin/support-agents"),
      ]);
      setTickets(result.items);
      setTotal(result.total);
      setStatusCounts(result.counts ?? {});
      setAgents(agentRows);
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not load support tickets");
    } finally {
      setLoading(false);
    }
  }, [filter, priority, search, page]);

  useEffect(() => { const timer = window.setTimeout(() => { void reload(); }, 250); return () => window.clearTimeout(timer); }, [reload]);

  const openTicket = async (ticketId: string) => {
    setSelectedId(ticketId);
    setSelected(null);
    setError("");
    setDetailError("");
    setDetailLoading(true);
    setNote(false);
    try {
      setSelected(await apiRequest<Detail>(`admin/support/${ticketId}`));
    } catch (cause) {
      setDetailError(cause instanceof Error ? cause.message : "Could not load ticket details");
    } finally {
      setDetailLoading(false);
    }
  };

  const closeTicket = () => {
    setSelectedId(null);
    setSelected(null);
    setDetailLoading(false);
    setDetailError("");
  };

  const updateTicket = async (change: { status?: Status; priority?: Priority; assignedAdminId?: string | null }) => {
    if (!selected) return;
    setBusy(true);
    setActionKind("update");
    try {
      await apiRequest(`admin/support/${selected.id}`, { method: "PATCH", body: change });
      await reload();
      await openTicket(selected.id);
      setNotice("Ticket updated");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not update ticket");
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  };

  const postReply = async () => {
    if (!selected || !reply.trim()) return;
    setBusy(true);
    setActionKind(note ? "note" : "reply");
    try {
      await apiRequest(`admin/support/${selected.id}/messages`, { method: "POST", body: { body: reply.trim(), internal: note } });
      setReply("");
      await reload();
      await openTicket(selected.id);
      setNotice(note ? "Internal note added" : "Reply sent");
    } catch (cause) {
      setError(cause instanceof Error ? cause.message : "Could not send message");
    } finally {
      setBusy(false);
      setActionKind(null);
    }
  };

  const counts = useMemo(() => {
    const perStatus = Object.fromEntries(statuses.map((status) => [status, statusCounts[status] ?? 0])) as Record<Status, number>;
    const all = statuses.reduce((sum, status) => sum + perStatus[status], 0);
    return { ALL: all || total, ...perStatus } as Record<"ALL" | Status, number>;
  }, [statusCounts, total]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));

  return <section className="space-y-6">
    <div className="flex flex-wrap items-end justify-between gap-4">
      <div><div className="mb-2 text-xs text-faint">Platform administration · Support Messages</div><h1 className="text-2xl font-bold sm:text-[28px]">Support Messages</h1><p className="mt-1 text-sm text-muted">Review and manage customer support requests.</p></div>
      <button
        onClick={() => void reload()}
        disabled={loading}
        aria-busy={loading}
        className="rounded-xl border border-line bg-surface px-4 py-2.5 text-xs font-medium disabled:opacity-50"
      >
        {loading ? <LoadingLabel>Refreshing tickets</LoadingLabel> : "Refresh"}
      </button>
    </div>
    {error && !selectedId && (
      <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
        <span>{error}</span>
        <button type="button" onClick={() => void reload()} disabled={loading} className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50">
          {loading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
        </button>
      </div>
    )}
    <div className="grid grid-cols-2 gap-3 sm:grid-cols-3 xl:grid-cols-6">{(["ALL", ...statuses] as const).map((value) => <button key={value} onClick={() => { setFilter(value); setPage(1); }} className={`rounded-xl border bg-surface p-3 text-left ${filter === value ? "border-brand" : "border-line"}`}><span className="text-[10px] text-faint">{value === "ALL" ? "All tickets" : statusNames[value]}</span><b className="mt-1 block text-lg">{counts[value] ?? "—"}</b></button>)}</div>
    <div className="overflow-hidden rounded-2xl border border-line bg-surface"><div className="flex flex-wrap gap-3 border-b border-line p-4"><input value={search} onChange={(event) => { setSearch(event.target.value); setPage(1); }} placeholder="Search subject, workspace, or email" className="min-w-[220px] flex-1 rounded-lg border border-line bg-sunken px-3 py-2 text-xs"/><select value={priority} onChange={(event) => { setPriority(event.target.value as "ALL" | Priority); setPage(1); }} className="rounded-lg border border-line bg-surface px-3 py-2 text-xs"><option value="ALL">All priorities</option>{priorities.map((value) => <option key={value} value={value}>{priorityNames[value]}</option>)}</select><span className="self-center text-[11px] text-faint">{total} tickets</span>{loading && <LoadingLabel className="self-center text-[11px] text-muted">Refreshing</LoadingLabel>}</div>
      <div className="overflow-x-auto"><table className="w-full min-w-[1000px] text-left"><thead className="bg-sunken text-[10px] uppercase text-faint"><tr>{["Subject", "Customer", "Workspace", "Priority", "Status", "Assigned administrator", "Updated"].map((label) => <th key={label} className="px-3 py-3">{label}</th>)}</tr></thead><tbody className="divide-y divide-line">{tickets.map((ticket) => <tr key={ticket.id} onClick={() => void openTicket(ticket.id)} className="cursor-pointer text-xs hover:bg-sunken/50"><td className="max-w-60 px-3 py-3"><b className="block truncate">{ticket.subject}</b><span className="text-[10px] text-faint">{ticket.category}</span></td><td className="px-3 py-3">{ticket.requesterName}<span className="block text-[10px] text-muted">{ticket.requesterEmail}</span></td><td className="px-3 py-3">{ticket.workspaceName}</td><td className="px-3 py-3">{priorityNames[ticket.priority]}</td><td className="px-3 py-3">{statusNames[ticket.status]}</td><td className="px-3 py-3">{ticket.assignedAdmin?.name ?? "Unassigned"}</td><td className="px-3 py-3 text-muted">{prettyDate(ticket.updatedAt)}</td></tr>)}</tbody></table></div>
      {loading && !tickets.length ? (
        <LoadingBlock label="Loading support tickets" className="py-10" />
      ) : !tickets.length ? (
        <p className="p-8 text-center text-xs text-muted">No support tickets found.</p>
      ) : null}
      <div className="flex flex-wrap items-center justify-between gap-2 border-t border-line p-3 text-xs text-muted"><span>{total} tickets · page {page} of {pages}</span><div className="flex gap-2"><button disabled={page <= 1 || loading} onClick={() => setPage((value) => Math.max(1, value - 1))} className="rounded-lg border border-line px-3 py-1.5 disabled:opacity-40">Previous</button><button disabled={page >= pages || loading} onClick={() => setPage((value) => value + 1)} className="rounded-lg border border-line px-3 py-1.5 disabled:opacity-40">Next</button></div></div>
    </div>
    {notice && <div className="fixed bottom-5 right-5 z-50 rounded-xl bg-ink p-3 text-xs text-white">{notice}<button onClick={() => setNotice("")} className="ml-3">×</button></div>}
    {selectedId && (
      <div className="fixed inset-0 z-50 flex justify-end bg-black/40" onMouseDown={(event) => { if (event.target === event.currentTarget) closeTicket(); }}>
        <aside className="flex h-full w-full max-w-[720px] flex-col overflow-y-auto bg-surface shadow-xl">
          <header className="sticky top-0 z-10 flex justify-between border-b border-line bg-surface p-5">
            <div>
              <p className="text-[10px] uppercase tracking-widest text-faint">{selected ? `${selected.id} · ${selected.category}` : "Support ticket"}</p>
              <h2 className="mt-1 font-bold">{selected?.subject ?? "Ticket details"}</h2>
            </div>
            <button onClick={closeTicket} className="rounded-lg border border-line px-3">×</button>
          </header>
          <div className="space-y-4 p-5">
            {detailError && (
              <div role="alert" className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">
                <span>{detailError}</span>
                {!selected && selectedId && (
                  <button type="button" onClick={() => void openTicket(selectedId)} disabled={detailLoading} className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50">
                    {detailLoading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
                  </button>
                )}
              </div>
            )}
            {error && <div role="alert" className="rounded-xl border border-red-200 bg-red-50 p-3 text-xs text-red-800">{error}</div>}
            {detailLoading && !selected ? (
              <LoadingBlock label="Loading ticket details" className="py-10" />
            ) : selected ? (
              <>
      <Card title="Customer details"><Info label="Customer" value={`${selected.requesterName} · ${selected.requesterEmail}`}/><Info label="Workspace" value={selected.workspaceName}/><Info label="Created" value={prettyDate(selected.createdAt)}/></Card>
      <Card title="Ticket controls"><div className="grid gap-3 sm:grid-cols-3"><label className="text-[10px] text-faint">Assigned administrator<select disabled={busy} value={selected.assignedAdminId ?? ""} onChange={(event) => void updateTicket({ assignedAdminId: event.target.value || null })} className={input}><option value="">Unassigned</option>{agents.map((agent) => <option key={agent.id} value={agent.id}>{agent.name}</option>)}</select></label><label className="text-[10px] text-faint">Priority<select disabled={busy} value={selected.priority} onChange={(event) => void updateTicket({ priority: event.target.value as Priority })} className={input}>{priorities.map((value) => <option key={value} value={value}>{priorityNames[value]}</option>)}</select></label><label className="text-[10px] text-faint">Status<select disabled={busy} value={selected.status} onChange={(event) => void updateTicket({ status: event.target.value as Status })} className={input}>{statuses.map((value) => <option key={value} value={value}>{statusNames[value]}</option>)}</select></label></div><button disabled={busy} aria-busy={actionKind === "update"} onClick={() => void updateTicket({ status: selected.status === "CLOSED" ? "OPEN" : "CLOSED" })} className="mt-3 rounded-lg border border-line px-3 py-2 text-xs disabled:opacity-50">{actionKind === "update" ? <LoadingLabel>Updating ticket</LoadingLabel> : selected.status === "CLOSED" ? "Reopen ticket" : "Close ticket"}</button></Card>
      <Card title="Attachments"><FileList ticketId={selected.id} files={[...selected.attachments, ...selected.messages.flatMap((message) => message.attachments)]}/></Card>
      <Card title="Conversation history"><div className="space-y-3">{selected.messages.map((message) => <div key={message.id} className={`rounded-xl p-3 ${message.isInternal ? "border border-amber-200 bg-amber-50" : "bg-sunken"}`}><div className="flex justify-between text-[10px] font-semibold"><span>{message.isInternal ? "Internal note · staff only" : message.isStaff ? "Support team" : selected.requesterName}</span><span className="font-normal text-faint">{prettyDate(message.createdAt)}</span></div><p className="mt-2 whitespace-pre-wrap text-xs leading-5">{message.body}</p><FileList ticketId={selected.id} files={message.attachments}/></div>)}</div></Card>
      <Card title={note ? "Internal note" : "Reply to customer"}><div className="mb-2 flex gap-2"><button onClick={() => setNote(false)} className={`rounded-lg px-3 py-1.5 text-[10px] ${!note ? "bg-brand text-white" : "border border-line"}`}>Reply</button><button onClick={() => setNote(true)} className={`rounded-lg px-3 py-1.5 text-[10px] ${note ? "bg-amber-500 text-white" : "border border-line"}`}>Internal note</button></div><textarea value={reply} onChange={(event) => setReply(event.target.value)} rows={4} placeholder={note ? "Only administrators can see this note..." : "Write a response..."} className={input}/><button onClick={() => void postReply()} disabled={busy || !reply.trim()} aria-busy={actionKind === "reply" || actionKind === "note"} className="mt-2 rounded-lg bg-brand px-4 py-2 text-xs font-semibold text-white disabled:opacity-40">{actionKind === "note" ? <LoadingLabel>Adding note</LoadingLabel> : actionKind === "reply" ? <LoadingLabel>Sending reply</LoadingLabel> : note ? "Add internal note" : "Send reply"}</button></Card>
              </>
            ) : null}
          </div>
        </aside>
      </div>
    )}
  </section>;
}

function FileList({ ticketId, files }: { ticketId: string; files: Attachment[] }) { if (!files.length) return <p className="text-xs text-faint">No attachments</p>; return <ul className="space-y-1">{files.map((file) => <li key={file.id}><a className="text-xs text-brand underline" href={`/api/backend/admin/support/${ticketId}/attachments/${file.id}`}>{file.fileName} · {(file.size / 1024).toFixed(0)} KB</a></li>)}</ul>; }
function Card({ title, children }: { title: string; children: React.ReactNode }) { return <section className="rounded-xl border border-line p-4"><h3 className="mb-3 text-sm font-semibold">{title}</h3>{children}</section>; }
function Info({ label, value }: { label: string; value: string }) { return <div className="flex justify-between border-t border-line py-2 first:border-0"><span className="text-xs text-faint">{label}</span><span className="text-right text-xs">{value}</span></div>; }
