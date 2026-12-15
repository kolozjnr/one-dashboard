"use client";

import { useCallback, useEffect, useState } from "react";
import { apiRequest } from "@/lib/api-client";

type Status = "OPEN" | "IN_PROGRESS" | "WAITING_ON_CUSTOMER" | "RESOLVED" | "CLOSED";
type Attachment = { id: string; fileName: string; size: number };
type Message = { id: string; body: string; isStaff: boolean; createdAt: string; attachments: Attachment[] };
type Ticket = { id: string; subject: string; category: string; status: Status; priority: string; createdAt: string; updatedAt: string; messages: number };
type Detail = Ticket & { messages: Message[]; attachments: Attachment[] };
type Workspace = { id: string; name: string };
const labels: Record<Status, string> = { OPEN: "Open", IN_PROGRESS: "In progress", WAITING_ON_CUSTOMER: "Waiting on you", RESOLVED: "Resolved", CLOSED: "Closed" };
const field = "w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-sm";

export default function SupportPage() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState("");
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [selected, setSelected] = useState<Detail | null>(null);
  const [subject, setSubject] = useState("");
  const [category, setCategory] = useState("general");
  const [body, setBody] = useState("");
  const [reply, setReply] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");

  const refreshTickets = useCallback(async (id: string) => {
    const result = await apiRequest<{ items: Ticket[] }>(`workspaces/${id}/support/tickets`);
    setTickets(result.items);
  }, []);

  useEffect(() => {
    const timer = window.setTimeout(() => {
      void apiRequest<Workspace[]>("workspaces").then((rows) => {
        setWorkspaces(rows);
        const saved = sessionStorage.getItem("metrispot.workspace");
        const selectedWorkspace = rows.find((row) => row.id === saved) ?? rows[0];
        if (selectedWorkspace) { setWorkspaceId(selectedWorkspace.id); sessionStorage.setItem("metrispot.workspace", selectedWorkspace.id); }
        setLoading(false);
      }).catch((cause: unknown) => { setError(cause instanceof Error ? cause.message : "Could not load workspaces"); setLoading(false); });
    }, 0);
    return () => window.clearTimeout(timer);
  }, []);

  useEffect(() => {
    if (!workspaceId) return;
    const timer = window.setTimeout(() => { void refreshTickets(workspaceId).catch((cause: unknown) => setError(cause instanceof Error ? cause.message : "Could not load tickets")); }, 0);
    return () => window.clearTimeout(timer);
  }, [workspaceId, refreshTickets]);

  const openTicket = async (ticketId: string) => {
    if (!workspaceId) return;
    setError("");
    try { setSelected(await apiRequest<Detail>(`workspaces/${workspaceId}/support/tickets/${ticketId}`)); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not open ticket"); }
  };

  const createTicket = async (event: React.FormEvent) => {
    event.preventDefault(); if (!workspaceId) return;
    setBusy(true); setError("");
    try {
      const created = await apiRequest<Ticket>(`workspaces/${workspaceId}/support/tickets`, { method: "POST", body: { subject, category, body } });
      setSubject(""); setBody(""); setNotice("Support ticket created"); await refreshTickets(workspaceId); await openTicket(created.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not create ticket"); }
    finally { setBusy(false); }
  };

  const sendReply = async () => {
    if (!selected || !reply.trim()) return;
    setBusy(true); setError("");
    try {
      await apiRequest(`workspaces/${workspaceId}/support/tickets/${selected.id}/messages`, { method: "POST", body: { body: reply.trim() } });
      setReply(""); setNotice("Reply sent"); await refreshTickets(workspaceId); await openTicket(selected.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not send reply"); }
    finally { setBusy(false); }
  };

  const upload = async () => {
    if (!selected || !file) return;
    const form = new FormData(); form.append("file", file); setBusy(true); setError("");
    try {
      await apiRequest(`workspaces/${workspaceId}/support/tickets/${selected.id}/attachments`, { method: "POST", body: form });
      setFile(null); setNotice("Attachment uploaded"); await openTicket(selected.id);
    } catch (cause) { setError(cause instanceof Error ? cause.message : "Could not upload attachment"); }
    finally { setBusy(false); }
  };

  const reopen = async () => {
    if (!selected) return;
    setBusy(true);
    try { await apiRequest(`workspaces/${workspaceId}/support/tickets/${selected.id}/reopen`, { method: "POST" }); await refreshTickets(workspaceId); await openTicket(selected.id); setNotice("Ticket reopened"); }
    catch (cause) { setError(cause instanceof Error ? cause.message : "Could not reopen ticket"); }
    finally { setBusy(false); }
  };

  return <main className="mx-auto max-w-6xl space-y-6 p-5 sm:p-8">
    <header className="flex flex-wrap items-end justify-between gap-4"><div><p className="mb-2 text-xs text-faint">Help center</p><h1 className="text-2xl font-bold sm:text-[28px]">Support</h1><p className="mt-1 text-sm text-muted">Create a ticket and follow replies from our support team.</p></div>{workspaces.length > 1 && <label className="text-xs text-muted">Workspace<select value={workspaceId} onChange={(event) => { setWorkspaceId(event.target.value); sessionStorage.setItem("metrispot.workspace", event.target.value); setSelected(null); }} className="ml-2 rounded-lg border border-line bg-surface px-3 py-2">{workspaces.map((workspace) => <option key={workspace.id} value={workspace.id}>{workspace.name}</option>)}</select></label>}</header>
    {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}{notice && <p className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">{notice}</p>}
    {loading ? <p className="text-sm text-muted">Loading support…</p> : <div className="grid gap-6 lg:grid-cols-[minmax(280px,0.8fr)_1.2fr]">
      <section className="space-y-5"><form onSubmit={createTicket} className="space-y-3 rounded-2xl border border-line bg-surface p-5"><h2 className="font-semibold">Create a ticket</h2><input value={subject} onChange={(event) => setSubject(event.target.value)} required minLength={3} maxLength={200} placeholder="Subject" className={field}/><select value={category} onChange={(event) => setCategory(event.target.value)} className={field}><option value="general">General</option><option value="billing">Billing</option><option value="technical">Technical issue</option><option value="account">Account</option><option value="feedback">Feedback</option></select><textarea value={body} onChange={(event) => setBody(event.target.value)} required maxLength={4000} rows={4} placeholder="Describe how we can help" className={field}/><button disabled={busy || !workspaceId} className="rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50">Submit ticket</button></form>
      <section className="rounded-2xl border border-line bg-surface p-5"><h2 className="mb-3 font-semibold">Your tickets</h2><div className="space-y-2">{tickets.map((ticket) => <button key={ticket.id} onClick={() => void openTicket(ticket.id)} className={`w-full rounded-xl border p-3 text-left ${selected?.id === ticket.id ? "border-brand" : "border-line"}`}><span className="flex items-center justify-between gap-2"><b className="truncate text-sm">{ticket.subject}</b><span className="shrink-0 rounded-full bg-sunken px-2 py-1 text-[10px]">{labels[ticket.status]}</span></span><span className="mt-1 block text-[11px] text-muted">{ticket.category} · Updated {new Date(ticket.updatedAt).toLocaleDateString()}</span></button>)}{tickets.length === 0 && <p className="text-sm text-muted">You don’t have any support tickets yet.</p>}</div></section></section>
      <section className="min-h-80 rounded-2xl border border-line bg-surface p-5">{selected ? <><div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4"><div><p className="text-[10px] text-faint">{selected.category} · {selected.priority}</p><h2 className="mt-1 text-lg font-semibold">{selected.subject}</h2></div><span className="rounded-full bg-sunken px-3 py-1 text-xs">{labels[selected.status]}</span></div><div className="space-y-3 py-4">{selected.messages.map((message) => <article key={message.id} className={`rounded-xl p-4 ${message.isStaff ? "bg-orange-50" : "bg-sunken"}`}><p className="mb-2 text-[10px] font-semibold">{message.isStaff ? "Support team" : "You"}<span className="ml-2 font-normal text-faint">{new Date(message.createdAt).toLocaleString()}</span></p><p className="whitespace-pre-wrap text-sm leading-6">{message.body}</p><AttachmentLinks workspaceId={workspaceId} ticketId={selected.id} files={message.attachments}/></article>)}</div><div className="border-t border-line pt-4"><AttachmentLinks workspaceId={workspaceId} ticketId={selected.id} files={selected.attachments}/>{selected.status === "CLOSED" || selected.status === "RESOLVED" ? <button disabled={busy} onClick={() => void reopen()} className="mt-4 rounded-lg border border-line px-4 py-2 text-sm">Reopen ticket</button> : <><textarea value={reply} onChange={(event) => setReply(event.target.value)} rows={3} placeholder="Write a reply" className={`${field} mt-3`}/><div className="mt-2 flex flex-wrap items-center justify-between gap-3"><label className="text-xs text-muted">Attach file<input type="file" accept="application/pdf,image/png,image/jpeg,image/webp,text/plain" onChange={(event) => setFile(event.target.files?.[0] ?? null)} className="ml-2 max-w-48 text-xs"/></label><button disabled={busy || !reply.trim()} onClick={() => void sendReply()} className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white disabled:opacity-50">Send reply</button></div>{file && <div className="mt-2 flex items-center justify-between text-xs"><span>{file.name} · {(file.size / 1024).toFixed(0)} KB</span><button disabled={busy} onClick={() => void upload()} className="text-brand underline">Upload attachment</button></div>}<p className="mt-2 text-[10px] text-faint">PDF, PNG, JPEG, WebP, or plain text · maximum 10 MB.</p></>}</div></> : <div className="grid min-h-72 place-items-center text-center"><p className="text-sm text-muted">Choose a ticket to view its conversation.</p></div>}</section>
    </div>}
  </main>;
}

function AttachmentLinks({ workspaceId, ticketId, files }: { workspaceId: string; ticketId: string; files: Attachment[] }) { if (!files?.length) return null; return <ul className="mt-2 space-y-1">{files.map((file) => <li key={file.id}><a className="text-xs text-brand underline" href={`/api/backend/workspaces/${workspaceId}/support/tickets/${ticketId}/attachments/${file.id}`}>{file.fileName} · {(file.size / 1024).toFixed(0)} KB</a></li>)}</ul>; }
