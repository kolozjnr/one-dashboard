"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { apiRequest } from "@/lib/api-client";
import { LoadingBlock, LoadingLabel } from "@/components/ui/metrispot-loader";

type Status = "OPEN" | "IN_PROGRESS" | "WAITING_ON_CUSTOMER" | "RESOLVED" | "CLOSED";
type Attachment = { id: string; fileName: string; size: number };
type Message = { id: string; body: string; isStaff: boolean; createdAt: string; attachments: Attachment[] };
type Ticket = { id: string; subject: string; category: string; status: Status; priority: string; createdAt: string; updatedAt: string; messages: number };
type Detail = Ticket & { messages: Message[]; attachments: Attachment[] };
type Workspace = { id: string; name: string };
type BusyKind = "create" | "reply" | "upload" | "reopen";

const labels: Record<Status, string> = {
  OPEN: "Open",
  IN_PROGRESS: "In progress",
  WAITING_ON_CUSTOMER: "Waiting on you",
  RESOLVED: "Resolved",
  CLOSED: "Closed",
};
const priorities: Record<string, string> = { LOW: "Low", NORMAL: "Normal", HIGH: "High", URGENT: "Urgent" };
const MAX_ATTACHMENT_BYTES = 10 * 1024 * 1024;
const allowedAttachmentTypes = new Set(["application/pdf", "image/png", "image/jpeg", "image/webp", "text/plain"]);
const field = "w-full rounded-lg border border-line bg-surface px-3 py-2.5 text-sm";

function messageOf(cause: unknown, fallback: string): string {
  return cause instanceof Error && cause.message ? cause.message : fallback;
}

export default function SupportPage() {
  const [workspaces, setWorkspaces] = useState<Workspace[]>([]);
  const [workspaceId, setWorkspaceId] = useState("");
  const [tickets, setTickets] = useState<Ticket[]>([]);
  const [selectedId, setSelectedId] = useState<string | null>(null);
  const [selected, setSelected] = useState<Detail | null>(null);
  const [subject, setSubject] = useState("");
  const [category, setCategory] = useState("general");
  const [body, setBody] = useState("");
  const [reply, setReply] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [loadingWorkspaces, setLoadingWorkspaces] = useState(true);
  const [workspacesError, setWorkspacesError] = useState("");
  const [ticketsLoading, setTicketsLoading] = useState(false);
  const [ticketsError, setTicketsError] = useState("");
  const [detailLoading, setDetailLoading] = useState(false);
  const [detailError, setDetailError] = useState("");
  const [busyKind, setBusyKind] = useState<BusyKind | null>(null);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [pendingTicket, setPendingTicket] = useState<string | null>(null);

  const workspaceControllerRef = useRef<AbortController | null>(null);
  const ticketsControllerRef = useRef<AbortController | null>(null);
  const detailControllerRef = useRef<AbortController | null>(null);
  const busy = busyKind !== null;

  const loadWorkspaces = useCallback(async () => {
    workspaceControllerRef.current?.abort();
    const controller = new AbortController();
    workspaceControllerRef.current = controller;
    setLoadingWorkspaces(true);
    setWorkspacesError("");
    try {
      const rows = await apiRequest<Workspace[]>("workspaces", { signal: controller.signal });
      if (controller.signal.aborted) return;
      setWorkspaces(rows);
      setWorkspaceId((current) => {
        if (current && rows.some((row) => row.id === current)) return current;
        const saved = sessionStorage.getItem("metrispot.workspace");
        return rows.find((row) => row.id === saved)?.id ?? rows[0]?.id ?? "";
      });
    } catch (cause) {
      if (!controller.signal.aborted) {
        setWorkspacesError(messageOf(cause, "Could not load workspaces"));
      }
    } finally {
      if (!controller.signal.aborted) setLoadingWorkspaces(false);
    }
  }, []);

  const loadTickets = useCallback(async () => {
    if (!workspaceId) {
      setTickets([]);
      setTicketsError("");
      setTicketsLoading(false);
      return;
    }
    ticketsControllerRef.current?.abort();
    const controller = new AbortController();
    ticketsControllerRef.current = controller;
    setTicketsLoading(true);
    setTicketsError("");
    try {
      const result = await apiRequest<{ items: Ticket[] }>(
        `workspaces/${workspaceId}/support/tickets`,
        { signal: controller.signal },
      );
      if (!controller.signal.aborted) setTickets(result.items);
    } catch (cause) {
      if (!controller.signal.aborted) {
        setTicketsError(messageOf(cause, "Could not load tickets"));
      }
    } finally {
      if (!controller.signal.aborted) setTicketsLoading(false);
    }
  }, [workspaceId]);

  const openTicket = useCallback(
    async (ticketId: string) => {
      if (!workspaceId) return;
      detailControllerRef.current?.abort();
      const controller = new AbortController();
      detailControllerRef.current = controller;
      setSelectedId(ticketId);
      setDetailLoading(true);
      setDetailError("");
      setSelected((current) => (current?.id === ticketId ? current : null));
      try {
        const detail = await apiRequest<Detail>(
          `workspaces/${workspaceId}/support/tickets/${ticketId}`,
          { signal: controller.signal },
        );
        if (!controller.signal.aborted) setSelected(detail);
      } catch (cause) {
        if (!controller.signal.aborted) {
          setDetailError(messageOf(cause, "Could not open ticket"));
        }
      } finally {
        if (!controller.signal.aborted) setDetailLoading(false);
      }
    },
    [workspaceId],
  );

  useEffect(() => {
    // Initial request effect; loadWorkspaces owns and finalizes its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadWorkspaces();
    const ticket = new URLSearchParams(window.location.search).get("ticket");
    if (ticket) setPendingTicket(ticket);
    return () => {
      workspaceControllerRef.current?.abort();
      ticketsControllerRef.current?.abort();
      detailControllerRef.current?.abort();
    };
  }, [loadWorkspaces]);

  useEffect(() => {
    if (workspaceId) sessionStorage.setItem("metrispot.workspace", workspaceId);
  }, [workspaceId]);

  useEffect(() => {
    if (!workspaceId) return;
    // Request effect tied to the selected workspace; loadTickets owns its pending state.
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void loadTickets();
    return () => ticketsControllerRef.current?.abort();
  }, [workspaceId, loadTickets]);

  // Notification links deep-link here as /support?ticket=<id>; select it once
  // the workspace (and therefore the ticket list) is known.
  useEffect(() => {
    if (!pendingTicket || !workspaceId || loadingWorkspaces) return;
    const ticketId = pendingTicket;
    // eslint-disable-next-line react-hooks/set-state-in-effect
    setPendingTicket(null);
    void openTicket(ticketId);
  }, [pendingTicket, workspaceId, loadingWorkspaces, openTicket]);

  function changeWorkspace(id: string) {
    ticketsControllerRef.current?.abort();
    detailControllerRef.current?.abort();
    setWorkspaceId(id);
    setTickets([]);
    setTicketsLoading(true);
    setTicketsError("");
    setSelectedId(null);
    setSelected(null);
    setDetailLoading(false);
    setDetailError("");
    setReply("");
    setFile(null);
    setPendingTicket(null);
    setError("");
    setNotice("");
  }

  const createTicket = async (event: React.FormEvent) => {
    event.preventDefault();
    if (!workspaceId) return;
    setBusyKind("create");
    setError("");
    setNotice("");
    try {
      const created = await apiRequest<Ticket>(`workspaces/${workspaceId}/support/tickets`, {
        method: "POST",
        body: { subject, category, body },
      });
      setSubject("");
      setBody("");
      setNotice("Support ticket created");
      await loadTickets();
      await openTicket(created.id);
    } catch (cause) {
      setError(messageOf(cause, "Could not create ticket"));
    } finally {
      setBusyKind(null);
    }
  };

  const sendReply = async () => {
    if (!selected || !reply.trim()) return;
    setBusyKind("reply");
    setError("");
    setNotice("");
    try {
      await apiRequest(`workspaces/${workspaceId}/support/tickets/${selected.id}/messages`, {
        method: "POST",
        body: { body: reply.trim() },
      });
      setReply("");
      setNotice("Reply sent");
      await loadTickets();
      await openTicket(selected.id);
    } catch (cause) {
      setError(messageOf(cause, "Could not send reply"));
    } finally {
      setBusyKind(null);
    }
  };

  const upload = async () => {
    if (!selected || !file) return;
    if (file.size > MAX_ATTACHMENT_BYTES || !allowedAttachmentTypes.has(file.type)) {
      setError("Attach a PDF, PNG, JPEG, WebP, or plain-text file no larger than 10 MB.");
      return;
    }
    const form = new FormData();
    form.append("file", file);
    setBusyKind("upload");
    setError("");
    setNotice("");
    try {
      await apiRequest(`workspaces/${workspaceId}/support/tickets/${selected.id}/attachments`, {
        method: "POST",
        body: form,
      });
      setFile(null);
      setNotice("Attachment uploaded");
      await openTicket(selected.id);
    } catch (cause) {
      setError(messageOf(cause, "Could not upload attachment"));
    } finally {
      setBusyKind(null);
    }
  };

  const reopen = async () => {
    if (!selected) return;
    setBusyKind("reopen");
    setError("");
    setNotice("");
    try {
      await apiRequest(`workspaces/${workspaceId}/support/tickets/${selected.id}/reopen`, {
        method: "POST",
      });
      await loadTickets();
      await openTicket(selected.id);
      setNotice("Ticket reopened");
    } catch (cause) {
      setError(messageOf(cause, "Could not reopen ticket"));
    } finally {
      setBusyKind(null);
    }
  };

  const hasDetail = selected !== null && selected.id === selectedId;

  return (
    <main className="mx-auto max-w-6xl space-y-6 p-5 sm:p-8">
      <header className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <p className="mb-2 text-xs text-faint">Help center</p>
          <h1 className="text-2xl font-bold sm:text-[28px]">Support</h1>
          <p className="mt-1 text-sm text-muted">Create a ticket and follow replies from our support team.</p>
        </div>
        {workspaces.length > 1 && (
          <label className="text-xs text-muted">
            Workspace
            <select
              value={workspaceId}
              disabled={busy}
              onChange={(event) => changeWorkspace(event.target.value)}
              className="ml-2 rounded-lg border border-line bg-surface px-3 py-2 disabled:opacity-50"
            >
              {workspaces.map((workspace) => (
                <option key={workspace.id} value={workspace.id}>{workspace.name}</option>
              ))}
            </select>
          </label>
        )}
      </header>

      {workspacesError && (
        <div
          role="alert"
          className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"
        >
          <span>{workspacesError}</span>
          <button
            type="button"
            onClick={() => void loadWorkspaces()}
            disabled={loadingWorkspaces}
            className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
          >
            {loadingWorkspaces ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
          </button>
        </div>
      )}
      {error && <p role="alert" className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800">{error}</p>}
      {notice && <p role="status" className="rounded-lg border border-green-200 bg-green-50 p-3 text-sm text-green-800">{notice}</p>}

      {loadingWorkspaces ? (
        <section className="rounded-2xl border border-line bg-surface">
          <LoadingBlock label="Loading support" className="py-16" />
        </section>
      ) : workspacesError ? null : !workspaceId ? (
        <section className="rounded-2xl border border-line bg-surface p-8 text-center text-sm text-muted">
          No workspace is available for support yet.
        </section>
      ) : (
        <div className="grid gap-6 lg:grid-cols-[minmax(280px,0.8fr)_1.2fr]">
          <section className="space-y-5">
            <form onSubmit={createTicket} className="space-y-3 rounded-2xl border border-line bg-surface p-5">
              <h2 className="font-semibold">Create a ticket</h2>
              <input
                value={subject}
                onChange={(event) => setSubject(event.target.value)}
                required
                minLength={3}
                maxLength={200}
                placeholder="Subject"
                disabled={busyKind === "create"}
                className={field}
              />
              <select
                value={category}
                onChange={(event) => setCategory(event.target.value)}
                disabled={busyKind === "create"}
                className={field}
              >
                <option value="general">General</option>
                <option value="billing">Billing</option>
                <option value="technical">Technical issue</option>
                <option value="account">Account</option>
                <option value="feedback">Feedback</option>
              </select>
              <textarea
                value={body}
                onChange={(event) => setBody(event.target.value)}
                required
                maxLength={4000}
                rows={4}
                placeholder="Describe how we can help"
                disabled={busyKind === "create"}
                className={field}
              />
              <button
                type="submit"
                disabled={busy || !workspaceId}
                aria-busy={busyKind === "create"}
                className="rounded-lg bg-brand px-4 py-2.5 text-sm font-semibold text-white disabled:opacity-50"
              >
                {busyKind === "create" ? <LoadingLabel>Submitting ticket</LoadingLabel> : "Submit ticket"}
              </button>
            </form>

            <section className="rounded-2xl border border-line bg-surface p-5">
              <div className="mb-3 flex flex-wrap items-center justify-between gap-2">
                <h2 className="font-semibold">Your tickets</h2>
                {ticketsLoading && tickets.length > 0 && (
                  <LoadingLabel className="text-[11px] text-muted">Refreshing tickets</LoadingLabel>
                )}
              </div>
              {ticketsError && (
                <div
                  role="alert"
                  className="mb-3 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-xs text-red-800"
                >
                  <span>{ticketsError}</span>
                  <button
                    type="button"
                    onClick={() => void loadTickets()}
                    disabled={ticketsLoading}
                    className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
                  >
                    {ticketsLoading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
                  </button>
                </div>
              )}
              {ticketsLoading && tickets.length === 0 ? (
                <LoadingBlock label="Loading tickets" size="sm" className="py-6" />
              ) : tickets.length === 0 ? (
                ticketsError ? null : (
                  <p className="text-sm text-muted">You don’t have any support tickets yet.</p>
                )
              ) : (
                <div className="space-y-2">
                  {tickets.map((ticket) => (
                    <button
                      key={ticket.id}
                      type="button"
                      disabled={busy}
                      onClick={() => void openTicket(ticket.id)}
                      className={`w-full rounded-xl border p-3 text-left disabled:opacity-60 ${selectedId === ticket.id ? "border-brand" : "border-line"}`}
                    >
                      <span className="flex items-center justify-between gap-2">
                        <b className="truncate text-sm">{ticket.subject}</b>
                        <span className="shrink-0 rounded-full bg-sunken px-2 py-1 text-[10px]">{labels[ticket.status]}</span>
                      </span>
                      <span className="mt-1 block text-[11px] text-muted">
                        {ticket.category} · Updated {new Date(ticket.updatedAt).toLocaleDateString()}
                      </span>
                    </button>
                  ))}
                </div>
              )}
            </section>
          </section>

          <section className="min-h-80 rounded-2xl border border-line bg-surface p-5">
            {selectedId ? (
              <>
                {detailError && (
                  <div
                    role="alert"
                    className="mb-4 flex flex-wrap items-center justify-between gap-3 rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-800"
                  >
                    <span>{detailError}</span>
                    <button
                      type="button"
                      onClick={() => void openTicket(selectedId)}
                      disabled={detailLoading}
                      className="rounded-lg border border-red-300 px-3 py-1 text-xs disabled:opacity-50"
                    >
                      {detailLoading ? <LoadingLabel>Retrying</LoadingLabel> : "Retry"}
                    </button>
                  </div>
                )}
                {detailLoading && !hasDetail ? (
                  <LoadingBlock label="Loading ticket conversation" className="py-16" />
                ) : hasDetail && selected ? (
                  <>
                    <div className="flex flex-wrap items-start justify-between gap-3 border-b border-line pb-4">
                      <div>
                        <p className="text-[10px] text-faint">
                          {selected.category} · {priorities[selected.priority] ?? selected.priority}
                        </p>
                        <h2 className="mt-1 text-lg font-semibold">{selected.subject}</h2>
                      </div>
                      <div className="flex items-center gap-2">
                        {detailLoading && <LoadingLabel className="text-[10px] text-muted">Refreshing</LoadingLabel>}
                        <span className="rounded-full bg-sunken px-3 py-1 text-xs">{labels[selected.status]}</span>
                      </div>
                    </div>
                    <div className="space-y-3 py-4">
                      {selected.messages.map((message) => (
                        <article key={message.id} className={`rounded-xl p-4 ${message.isStaff ? "bg-orange-50" : "bg-sunken"}`}>
                          <p className="mb-2 text-[10px] font-semibold">
                            {message.isStaff ? "Support team" : "You"}
                            <span className="ml-2 font-normal text-faint">{new Date(message.createdAt).toLocaleString()}</span>
                          </p>
                          <p className="whitespace-pre-wrap text-sm leading-6">{message.body}</p>
                          <AttachmentLinks workspaceId={workspaceId} ticketId={selected.id} files={message.attachments} />
                        </article>
                      ))}
                    </div>
                    <div className="border-t border-line pt-4">
                      <AttachmentLinks workspaceId={workspaceId} ticketId={selected.id} files={selected.attachments} />
                      {selected.status === "CLOSED" || selected.status === "RESOLVED" ? (
                        <button
                          type="button"
                          disabled={busy}
                          aria-busy={busyKind === "reopen"}
                          onClick={() => void reopen()}
                          className="mt-4 rounded-lg border border-line px-4 py-2 text-sm disabled:opacity-50"
                        >
                          {busyKind === "reopen" ? <LoadingLabel>Reopening ticket</LoadingLabel> : "Reopen ticket"}
                        </button>
                      ) : (
                        <>
                          <textarea
                            value={reply}
                            onChange={(event) => setReply(event.target.value)}
                            rows={3}
                            placeholder="Write a reply"
                            disabled={busyKind === "reply"}
                            className={`${field} mt-3`}
                          />
                          <div className="mt-2 flex flex-wrap items-center justify-between gap-3">
                            <label className="text-xs text-muted">
                              Attach file
                              <input
                                type="file"
                                accept="application/pdf,image/png,image/jpeg,image/webp,text/plain"
                                disabled={busy}
                                onChange={(event) => setFile(event.target.files?.[0] ?? null)}
                                className="ml-2 max-w-48 text-xs"
                              />
                            </label>
                            <button
                              type="button"
                              disabled={busy || !reply.trim()}
                              aria-busy={busyKind === "reply"}
                              onClick={() => void sendReply()}
                              className="rounded-lg bg-brand px-4 py-2 text-sm font-semibold text-white disabled:opacity-50"
                            >
                              {busyKind === "reply" ? <LoadingLabel>Sending reply</LoadingLabel> : "Send reply"}
                            </button>
                          </div>
                          {file && (
                            <div className="mt-2 flex items-center justify-between text-xs">
                              <span>{file.name} · {(file.size / 1024).toFixed(0)} KB</span>
                              <button
                                type="button"
                                disabled={busy}
                                aria-busy={busyKind === "upload"}
                                onClick={() => void upload()}
                                className="text-brand underline disabled:opacity-50"
                              >
                                {busyKind === "upload" ? <LoadingLabel>Uploading</LoadingLabel> : "Upload attachment"}
                              </button>
                            </div>
                          )}
                          <p className="mt-2 text-[10px] text-faint">PDF, PNG, JPEG, WebP, or plain text · maximum 10 MB.</p>
                        </>
                      )}
                    </div>
                  </>
                ) : !detailError ? (
                  <LoadingBlock label="Loading ticket conversation" className="py-16" />
                ) : null}
              </>
            ) : (
              <div className="grid min-h-72 place-items-center text-center">
                <p className="text-sm text-muted">Choose a ticket to view its conversation.</p>
              </div>
            )}
          </section>
        </div>
      )}
    </main>
  );
}

function AttachmentLinks({ workspaceId, ticketId, files }: { workspaceId: string; ticketId: string; files: Attachment[] }) {
  if (!files?.length) return null;
  return (
    <ul className="mt-2 space-y-1">
      {files.map((file) => (
        <li key={file.id}>
          <a
            className="text-xs text-brand underline"
            href={`/api/backend/workspaces/${workspaceId}/support/tickets/${ticketId}/attachments/${file.id}`}
          >
            {file.fileName} · {(file.size / 1024).toFixed(0)} KB
          </a>
        </li>
      ))}
    </ul>
  );
}
