import { initialWorkspace, roleDefinitions } from "./mock-data";
import type { Workspace, WorkspaceMember, WorkspaceOverviewResponse, WorkspaceRole, WorkspaceListItem } from "./types";
import { apiRequest } from "@/lib/api-client";

let workspace: Workspace = initialWorkspace;
let workspaceId = "";
let roles: (typeof roleDefinitions)[number][] = roleDefinitions;
const listeners = new Set<() => void>();
function publish(next: Workspace) { workspace = next; listeners.forEach((listener) => listener()); }
const date = (v: string | Date) => new Date(v).toISOString().slice(0, 10);

function toWorkspace(data: WorkspaceOverviewResponse): Workspace {
  roles = data.roles.map((role) => ({ ...role }));
  return {
    ...data,
    createdAt: date(data.createdAt),
    members: data.members.map((member) => ({
      ...member,
      joinedAt: date(member.joinedAt),
      lastActive: "—",
      status: member.status === "ACTIVE" ? "Active" : "Suspended",
    })),
    invitations: data.invitations.map((invitation) => ({
      ...invitation,
      message: invitation.message ?? undefined,
      invitedAt: date(invitation.invitedAt),
      status: ({ PENDING: "Pending", ACCEPTED: "Accepted", EXPIRED: "Expired", REVOKED: "Revoked" } as const)[invitation.status],
    })),
    activity: data.activity.map((activity) => ({ ...activity, when: new Date(activity.when).toLocaleString() })),
  };
}

async function hydrate(signal?: AbortSignal) {
  const list = await apiRequest<WorkspaceListItem[]>("workspaces", { signal });
  if (!list.length) return;
  const selected = typeof window !== "undefined" ? sessionStorage.getItem("metrispot.workspace") : null;
  const chosen = list.find((w) => w.id === selected) ?? list[0];
  workspaceId = chosen.id;
  if (typeof window !== "undefined") sessionStorage.setItem("metrispot.workspace", workspaceId);
  const data = await apiRequest<WorkspaceOverviewResponse>(`workspaces/${workspaceId}`, { signal });
  if (!signal?.aborted) publish(toWorkspace(data));
}
async function reload(signal?: AbortSignal) { if (workspaceId) { const data = await apiRequest<WorkspaceOverviewResponse>(`workspaces/${workspaceId}`, { signal }); if (!signal?.aborted) publish(toWorkspace(data)); } }

export const workspaceService = {
  initialize: hydrate,
  refresh: reload,
  getSnapshot: () => workspace,
  getServerSnapshot: () => initialWorkspace,
  /** Current workspace id ("" until initialize() resolves). */
  getId: () => workspaceId,
  subscribe(listener: () => void) { listeners.add(listener); return () => listeners.delete(listener); },
  getRoles: () => roles,
  async invite(name: string, email: string, role: WorkspaceRole, message?: string) {
    const selected = roles.find((r) => r.role === role);
    if (!selected?.id) throw new Error("This role is unavailable. Refresh and try again.");
    await apiRequest(`workspaces/${workspaceId}/invitations`, { method:"POST", body:{ email, displayName:name || undefined, message, roleId:selected.id } }); await reload();
  },
  async updateMember(id: string, update: Partial<Pick<WorkspaceMember,"role"|"status"|"name"|"email">>) {
    const member = workspace.members.find((m) => m.id === id); if (!member) return;
    if (update.role) { const role = roles.find((r) => r.role === update.role); if (!role?.id) throw new Error("This role is unavailable. Refresh and try again."); await apiRequest(`workspaces/${workspaceId}/members/${id}/role`, {method:"PATCH",body:{roleId:role.id}}); }
    if (update.status) await apiRequest(`workspaces/${workspaceId}/members/${id}/${update.status === "Suspended" ? "suspend" : "reactivate"}`, {method:"POST"}); await reload();
  },
  async removeMember(id: string) { await apiRequest(`workspaces/${workspaceId}/members/${id}`, {method:"DELETE"}); await reload(); },
  updateRole(id: string, role: WorkspaceRole) { return this.updateMember(id,{role}); },
  async updateInvitationRole(id: string, role: WorkspaceRole) { void id; void role; throw new Error("Invitation role editing is not enabled by the backend contract yet."); },
  async setInvitationStatus(id: string, status: "Pending"|"Revoked") { const invite=workspace.invitations.find((i)=>i.id===id); if(!invite)return; if(status==="Pending") await apiRequest(`workspaces/${workspaceId}/invitations/${id}/resend`,{method:"POST"}); else await apiRequest(`workspaces/${workspaceId}/invitations/${id}`,{method:"DELETE"}); await reload(); },
  async createRole(name: string, description: string, permissions: string[]) { await apiRequest(`workspaces/${workspaceId}/roles`, { method: "POST", body: { name, description, permissions } }); await reload(); },
  async updateSettings(name: string) { await apiRequest(`workspaces/${workspaceId}`, {method:"PATCH",body:{name}}); await reload(); },
};
