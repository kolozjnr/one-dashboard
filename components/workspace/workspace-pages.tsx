"use client";

import Link from "next/link";
import { Fragment, useSyncExternalStore, useState, useEffect, type FormEvent, type ReactNode } from "react";
import { useAuthUser } from "@/components/auth/auth-user-provider";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { LoadingLabel } from "@/components/ui/metrispot-loader";
import { Modal } from "@/components/ui/modal";
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table";
import { authUserDisplayName } from "@/lib/auth-user";
import { initialWorkspace, ownerOnlyPermissions, permissionCategories } from "@/lib/workspace/mock-data";
import { workspaceService } from "@/lib/workspace/service";
import type { WorkspaceMember, WorkspaceRole } from "@/lib/workspace/types";

function useWorkspace() {
  const { user } = useAuthUser();
  const value = useSyncExternalStore(workspaceService.subscribe, workspaceService.getSnapshot, () => initialWorkspace);
  useEffect(() => {
    const controller = new AbortController();
    void workspaceService.initialize(controller.signal).catch(() => undefined);
    return () => controller.abort();
  }, []);
  if (!user || workspaceService.getId()) return value;
  const displayName = authUserDisplayName(user);
  return {
    ...value,
    ownerName: displayName,
    ownerEmail: user.email,
    members: value.members.map((member) =>
      member.role === "Owner"
        ? { ...member, name: displayName, email: user.email }
        : member,
    ),
    activity: value.activity.map((item) =>
      item.actor === value.ownerName || item.actor === "Workspace owner"
        ? { ...item, actor: displayName }
        : item,
    ),
  };
}

function Card({ title, children, action }: { title: string; children: ReactNode; action?: ReactNode }) {
  return <section className="rounded-xl border border-line bg-surface"><div className="flex items-center justify-between gap-3 border-b border-line px-4 py-3"><h2 className="text-sm font-semibold text-ink">{title}</h2>{action}</div><div className="p-4">{children}</div></section>;
}

function Stat({ label, value, detail }: { label: string; value: string; detail: string }) {
  return <div className="rounded-xl border border-line bg-surface p-4"><p className="text-sm text-faint">{label}</p><p className="mt-2 text-2xl font-semibold text-ink">{value}</p><p className="mt-1 text-xs text-faint">{detail}</p></div>;
}

function ConfirmDialog({ title, description, confirmLabel, onConfirm, onClose, destructive = false }: { title: string; description: string; confirmLabel: string; onConfirm: () => void; onClose: () => void; destructive?: boolean }) {
  return <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title={title} description={description} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button className={destructive ? "bg-red-600 hover:bg-red-700" : ""} onClick={onConfirm}>{confirmLabel}</Button></>}><p className="text-sm text-muted">This change is simulated in the frontend preview.</p></Modal>;
}

function InviteMemberModal({ onClose, onSuccess }: { onClose: () => void; onSuccess: (message: string) => void }) {
  const workspace = useWorkspace();
  const [name, setName] = useState("");
  const [email, setEmail] = useState("");
  const [role, setRole] = useState<WorkspaceRole>("Analyst");
  const [message, setMessage] = useState("");
  const [error, setError] = useState("");
  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    try {
      await workspaceService.invite(name, email, role, message);
      onSuccess(`Invitation sent to ${email.trim()}.`);
    } catch (reason) { setError(reason instanceof Error ? reason.message : "Could not create invitation."); }
  }
  return <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title="Invite a team member" description={`${workspace.seats - workspace.members.length - workspace.invitations.filter((invite) => invite.status === "Pending").length} seats available. No email will be sent.`} footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" form="invite-member-form">Invite member</Button></>}>
    <form id="invite-member-form" onSubmit={submit} className="space-y-4">
      <label className="block text-sm font-medium text-muted">Full name <span className="font-normal text-faint">(optional)</span><input value={name} onChange={(event) => setName(event.target.value)} className="mt-1.5 h-10 w-full rounded-lg border border-line bg-surface px-3 font-normal text-ink outline-none focus:border-brand" placeholder="Alex Morgan"/></label>
      <label className="block text-sm font-medium text-muted">Email address<input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} className="mt-1.5 h-10 w-full rounded-lg border border-line bg-surface px-3 font-normal text-ink outline-none focus:border-brand" placeholder="alex@example.com"/></label>
      <label className="block text-sm font-medium text-muted">Role<select value={role} onChange={(event) => setRole(event.target.value)} className="mt-1.5 h-10 w-full rounded-lg border border-line bg-surface px-3 font-normal text-ink">{workspaceService.getRoles().filter((item) => item.role !== "Owner").map((item) => <option key={item.role}>{item.role}</option>)}</select></label>
      <label className="block text-sm font-medium text-muted">Personal message <span className="font-normal text-faint">(optional)</span><textarea rows={3} value={message} onChange={(event) => setMessage(event.target.value)} className="mt-1.5 w-full resize-y rounded-lg border border-line bg-surface px-3 py-2 font-normal text-ink outline-none focus:border-brand" placeholder="Add a note for your teammate"/></label>
      {error && <p role="alert" className="text-sm text-red-600 dark:text-red-400">{error}</p>}
    </form>
  </Modal>;
}

export function WorkspaceOverview() {
  const workspace = useWorkspace();
  const seatsUsed = workspace.members.length + workspace.invitations.filter((invitation) => invitation.status === "Pending").length;
  return <div className="space-y-6"><div className="flex flex-wrap items-start justify-between gap-4"><div><h2 className="text-xl font-semibold text-ink">{workspace.name}</h2><p className="mt-1 text-sm text-faint">Owned by {workspace.ownerName}</p></div><Badge variant="success">{workspace.subscription}</Badge></div>
    <div className="grid gap-3 sm:grid-cols-2 xl:grid-cols-4"><Stat label="Team members" value={`${workspace.members.length}`} detail="Including workspace owner"/><Stat label="Available seats" value={`${Math.max(0, workspace.seats - seatsUsed)}`} detail={`${seatsUsed} of ${workspace.seats} seats assigned`}/><Stat label="Connected accounts" value={`${workspace.connectedAccounts}`} detail="Social and website sources"/><Stat label="Created" value={new Date(`${workspace.createdAt}T00:00:00`).toLocaleDateString("en", { month: "short", year: "numeric" })} detail="Workspace start date"/></div>
    <div className="grid gap-6 xl:grid-cols-2"><Card title="Workspace owner" action={<Badge variant="outline">Owner</Badge>}><p className="font-medium text-ink">{workspace.ownerName}</p><p className="mt-1 text-sm text-faint">{workspace.ownerEmail}</p><p className="mt-4 text-xs text-faint">The Owner controls workspace membership, roles, and settings.</p></Card><Card title="Subscription" action={<Link href="/billing" className="text-xs font-medium text-brand hover:text-brand-hover">View billing</Link>}><p className="font-medium text-ink">{workspace.subscription}</p><p className="mt-1 text-sm text-faint">{workspace.seats} team seats included in this workspace.</p><p className="mt-3 text-xs text-faint">Plan changes are shown in the Billing section.</p></Card><Card title="Recent team activity" action={<Link href="/workspace/team" className="text-xs font-medium text-brand hover:text-brand-hover">Manage team</Link>}><ul className="divide-y divide-line">{workspace.activity.slice(0, 4).map((item) => <li key={item.id} className="flex flex-wrap items-start justify-between gap-2 py-3 first:pt-0 last:pb-0"><p className="text-sm text-ink"><span className="font-medium">{item.actor}</span> {item.action}<span className="text-faint"> · {item.target}</span></p><span className="shrink-0 text-xs text-faint">{item.when}</span></li>)}</ul></Card><Card title="Connected accounts"><p className="text-3xl font-semibold text-ink">{workspace.connectedAccounts}</p><p className="mt-1 text-sm text-faint">Accounts available to workspace members.</p><Link href="/connection" className="mt-4 inline-block text-sm font-medium text-brand hover:text-brand-hover">View connections →</Link></Card></div>
    <p className="text-xs text-faint">Workspace data and activity are sample data. Changes in this preview are stored in frontend memory only.</p>
  </div>;
}

function MemberDetails({ member, onClose }: { member: WorkspaceMember; onClose: () => void }) {
  return <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title={member.name} description="Workspace member details"><div className="space-y-3 text-sm"><p><span className="text-faint">Email</span><br/><span className="text-ink">{member.email}</span></p><p><span className="text-faint">Role</span><br/><span className="text-ink">{member.role}</span></p><p><span className="text-faint">Account status</span><br/><span className="text-ink">{member.status}</span></p><p><span className="text-faint">Date added</span><br/><span className="text-ink">{new Date(`${member.joinedAt}T00:00:00`).toLocaleDateString()}</span></p><p><span className="text-faint">Last active</span><br/><span className="text-ink">{member.lastActive}</span></p></div></Modal>;
}

function EditMemberModal({ member, onClose, onSave }: { member: WorkspaceMember; onClose: () => void; onSave: (name: string, email: string) => void }) {
  const [name, setName] = useState(member.name);
  const [email, setEmail] = useState(member.email);
  return <Modal open onOpenChange={(open) => { if (!open) onClose(); }} title="Edit member" description="Update this member's display details." footer={<><Button variant="ghost" onClick={onClose}>Cancel</Button><Button type="submit" form="edit-member-form">Save changes</Button></>}><form id="edit-member-form" className="space-y-4" onSubmit={(event) => { event.preventDefault(); onSave(name.trim(), email.trim()); }}><label className="block text-sm font-medium text-muted">Full name<input required value={name} onChange={(event) => setName(event.target.value)} className="mt-1.5 h-10 w-full rounded-lg border border-line bg-surface px-3 font-normal text-ink"/></label><label className="block text-sm font-medium text-muted">Email address<input type="email" required value={email} onChange={(event) => setEmail(event.target.value)} className="mt-1.5 h-10 w-full rounded-lg border border-line bg-surface px-3 font-normal text-ink"/></label></form></Modal>;
}

export function TeamMembersPage() {
  const workspace = useWorkspace();
  const [inviteOpen, setInviteOpen] = useState(false);
  const [selected, setSelected] = useState<WorkspaceMember | null>(null);
  const [editing, setEditing] = useState<WorkspaceMember | null>(null);
  const [confirm, setConfirm] = useState<{ title: string; description: string; confirmLabel: string; action: () => void; destructive?: boolean } | null>(null);
  const [toast, setToast] = useState("");
  const pending = workspace.invitations.filter((invitation) => invitation.status === "Pending").length;
  const seatsUsed = workspace.members.length + pending;
  const roles = workspaceService.getRoles().filter((role) => role.role !== "Owner");
  const notify = (message: string) => { setToast(message); window.setTimeout(() => setToast(""), 5000); };
  return <div className="space-y-5"><div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-lg font-semibold text-ink">Team Members</h2><p className="mt-1 text-sm text-faint">Invite people, manage workspace access, and assign roles.</p></div><Button onClick={() => setInviteOpen(true)}>Invite Member</Button></div>
    <div className="grid gap-3 sm:grid-cols-3">
      <Stat label="Total members" value={String(workspace.members.length)} detail="Active and suspended accounts" />
      <Stat label="Pending invitations" value={String(pending)} detail={`${workspace.invitations.filter((item) => item.status === "Expired").length} expired invitations`} />
      <Stat label="Available seats" value={String(Math.max(0, workspace.seats - seatsUsed))} detail={`${seatsUsed} of ${workspace.seats} seats assigned`} />
    </div>
    {toast && <div role="status" className="rounded-lg border border-green-500/30 bg-green-500/10 px-4 py-3 text-sm text-green-700 dark:text-green-300">{toast}</div>}
    <Card title={`Workspace members · ${workspace.members.length}`}><Table><TableHeader><TableRow><TableHead>User</TableHead><TableHead>Email</TableHead><TableHead>Role</TableHead><TableHead>Account status</TableHead><TableHead>Date added</TableHead><TableHead>Last active</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader><TableBody>{workspace.members.map((member) => <TableRow key={member.id}><TableCell className="whitespace-nowrap font-medium">{member.name}</TableCell><TableCell>{member.email}</TableCell><TableCell>{member.role === "Owner" ? <Badge variant="success">Owner</Badge> : <select aria-label={`Role for ${member.name}`} value={member.role} onChange={(event) => { const role = event.target.value; setConfirm({ title: "Change member role?", description: `Change ${member.name}'s role to ${role}? Their workspace permissions will change.`, confirmLabel: "Change role", action: () => workspaceService.updateRole(member.id, role) }); }} className="rounded-md border border-line bg-surface px-2 py-1.5 text-xs text-ink">{roles.map((role) => <option key={role.role}>{role.role}</option>)}</select>}</TableCell><TableCell><Badge variant={member.status === "Active" ? "success" : "warning"}>{member.status}</Badge></TableCell><TableCell className="whitespace-nowrap text-faint">{new Date(`${member.joinedAt}T00:00:00`).toLocaleDateString()}</TableCell><TableCell className="whitespace-nowrap text-faint">{member.lastActive}</TableCell><TableCell><details className="relative"><summary className="cursor-pointer list-none rounded-md px-2 py-1 text-sm text-muted hover:bg-sunken" aria-label={`Actions for ${member.name}`}>•••</summary><div className="absolute right-0 z-20 mt-1 w-44 rounded-lg border border-line bg-surface p-1 shadow-lg"><button className="block w-full rounded px-3 py-2 text-left text-xs hover:bg-sunken" onClick={() => setSelected(member)}>View details</button>{member.role !== "Owner" && <><button className="block w-full rounded px-3 py-2 text-left text-xs hover:bg-sunken" onClick={() => setEditing(member)}>Edit information</button><button className="block w-full rounded px-3 py-2 text-left text-xs hover:bg-sunken" onClick={() => setConfirm({ title: `${member.status === "Active" ? "Suspend" : "Restore"} member access?`, description: `${member.status === "Active" ? "Suspend" : "Restore"} ${member.name}'s access to this workspace?`, confirmLabel: member.status === "Active" ? "Suspend access" : "Restore access", destructive: member.status === "Active", action: () => { workspaceService.updateMember(member.id, { status: member.status === "Active" ? "Suspended" : "Active" }); notify(`${member.name}'s access was updated in this simulation.`); } })}>{member.status === "Active" ? "Suspend access" : "Restore access"}</button><button className="block w-full rounded px-3 py-2 text-left text-xs text-red-600 hover:bg-red-500/10" onClick={() => setConfirm({ title: "Remove team member?", description: `Remove ${member.name} from ${workspace.name}? They will lose workspace access.`, confirmLabel: "Remove member", destructive: true, action: () => { workspaceService.removeMember(member.id); notify(`${member.name} was removed from this workspace.`); } })}>Remove member</button></>}</div></details></TableCell></TableRow>)}</TableBody></Table>{workspace.members.length === 0 && <p className="py-8 text-center text-sm text-faint">No team members yet. Invite someone to get started.</p>}</Card>
    <div className="flex items-center justify-between gap-3"><p className="text-xs text-faint">Account actions are simulated. No email is sent and access is not enforced.</p><Link href="/workspace/invitations" className="text-sm font-medium text-brand hover:text-brand-hover">View invitations →</Link></div>
    {inviteOpen && <InviteMemberModal onClose={() => setInviteOpen(false)} onSuccess={(message) => { setInviteOpen(false); notify(message); }}/>} {selected && <MemberDetails member={selected} onClose={() => setSelected(null)}/>}{editing && <EditMemberModal member={editing} onClose={() => setEditing(null)} onSave={(name, email) => { workspaceService.updateMember(editing.id, { name, email }); setEditing(null); notify("Member details updated in this simulation."); }}/ >}{confirm && <ConfirmDialog title={confirm.title} description={confirm.description} confirmLabel={confirm.confirmLabel} destructive={confirm.destructive} onClose={() => setConfirm(null)} onConfirm={() => { confirm.action(); setConfirm(null); }}/ >}</div>;
}

export function InvitationsPage() {
  const workspace = useWorkspace();
  const [toast, setToast] = useState("");
  const pending = workspace.invitations.filter((item) => item.status === "Pending");
  const history = workspace.invitations.filter((item) => item.status !== "Pending");
  const badgeVariant = (status: string) => status === "Pending" ? "warning" : status === "Accepted" ? "success" : status === "Expired" ? "neutral" : "danger";
  return <div className="space-y-5"><div className="flex flex-wrap items-end justify-between gap-3"><div><h2 className="text-lg font-semibold text-ink">Invitations</h2><p className="mt-1 text-sm text-faint">Track pending invites and invitation history.</p></div><Link href="/workspace/team"><Button>Invite a member</Button></Link></div>{toast && <p role="status" className="rounded-lg border border-line bg-sunken px-3 py-2 text-sm text-muted">{toast}</p>}
    <Card title={`Pending · ${pending.length}`}><Table><TableHeader><TableRow><TableHead>Invitee</TableHead><TableHead>Role</TableHead><TableHead>Invited</TableHead><TableHead>Status</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader><TableBody>{pending.length === 0 ? <TableRow><TableCell colSpan={5} className="py-8 text-center text-faint">No pending invitations. Invite a teammate from the Team Members page.</TableCell></TableRow> : pending.map((invitation) => <TableRow key={invitation.id}><TableCell><p className="font-medium">{invitation.name}</p><p className="text-xs text-faint">{invitation.email}</p>{invitation.message && <p className="mt-1 max-w-xs truncate text-xs text-faint">“{invitation.message}”</p>}</TableCell><TableCell><select aria-label={`Role for invitation to ${invitation.email}`} value={invitation.role} onChange={(event) => workspaceService.updateInvitationRole(invitation.id, event.target.value)} className="rounded-md border border-line bg-surface px-2 py-1 text-xs text-ink">{workspaceService.getRoles().filter((role) => role.role !== "Owner").map((role) => <option key={role.role}>{role.role}</option>)}</select></TableCell><TableCell className="whitespace-nowrap text-faint">{new Date(`${invitation.invitedAt}T00:00:00`).toLocaleDateString()}</TableCell><TableCell><Badge variant={badgeVariant(invitation.status)}>{invitation.status}</Badge></TableCell><TableCell className="text-right"><Button variant="ghost" size="sm" onClick={() => { workspaceService.setInvitationStatus(invitation.id, "Pending"); setToast(`Invitation for ${invitation.email} resent in the frontend simulation. No email was sent.`); }}>Resend</Button><Button variant="ghost" size="sm" onClick={() => { workspaceService.setInvitationStatus(invitation.id, "Revoked"); setToast(`Invitation for ${invitation.email} revoked.`); }}>Revoke</Button></TableCell></TableRow>)}</TableBody></Table></Card>
    <Card title={`Invitation history · ${history.length}`}><Table><TableHeader><TableRow><TableHead>Invitee</TableHead><TableHead>Role</TableHead><TableHead>Date</TableHead><TableHead>Status</TableHead><TableHead><span className="sr-only">Actions</span></TableHead></TableRow></TableHeader><TableBody>{history.length === 0 ? <TableRow><TableCell colSpan={5} className="py-8 text-center text-faint">Accepted, expired, or revoked invitations will appear here.</TableCell></TableRow> : history.map((invitation) => <TableRow key={invitation.id}><TableCell><p className="font-medium">{invitation.name}</p><p className="text-xs text-faint">{invitation.email}</p></TableCell><TableCell>{invitation.role}</TableCell><TableCell className="whitespace-nowrap text-faint">{new Date(`${invitation.invitedAt}T00:00:00`).toLocaleDateString()}</TableCell><TableCell><Badge variant={badgeVariant(invitation.status)}>{invitation.status}</Badge></TableCell><TableCell className="text-right">{invitation.status !== "Accepted" && <Button variant="ghost" size="sm" onClick={() => { workspaceService.setInvitationStatus(invitation.id, "Pending"); setToast(`Invitation for ${invitation.email} restored to pending in the simulation. No email was sent.`); }}>Resend</Button>}</TableCell></TableRow>)}</TableBody></Table></Card><p className="text-xs text-faint">Invitation delivery and acceptance are not connected to email or authentication services.</p></div>;
}

export function WorkspaceRolesPage() {
  const workspace = useWorkspace();
  const [revision, setRevision] = useState(0);
  const [roleName, setRoleName] = useState("");
  const [roleDescription, setRoleDescription] = useState("");
  const [selectedPermissions, setSelectedPermissions] = useState<string[]>([]);
  const [message, setMessage] = useState("");
  const [savingRole, setSavingRole] = useState(false);
  const [confirm, setConfirm] = useState<{ title: string; description: string; action: () => void } | null>(null);
  const roles = workspaceService.getRoles();
  void revision;
  const permissionKeys: Record<string, string> = {
    "View dashboard": "dashboard.view", "View analytics": "analytics.view", "Compare platforms": "analytics.compare", "Export analytics": "analytics.export",
    "View connected accounts": "integrations.view", "Connect social accounts": "integrations.connect", "Disconnect social accounts": "integrations.disconnect", "Manage account settings": "integrations.manage",
    "View reports": "reports.view", "Create reports": "reports.create", "Export reports": "reports.export", "Delete reports": "reports.delete",
    "View team members": "team.view", "Invite team members": "team.invite", "Manage team roles": "team.manage", "Remove team members": "team.remove",
    "View workspace settings": "workspace.view", "Edit workspace settings": "workspace.update", "Manage billing": "workspace.billing", "Manage subscription": "workspace.billing",
  };
  const permissionList = permissionCategories.flatMap((category) => [...category.permissions]);
  async function createRole(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const saveRole = async () => {
      setSavingRole(true);
      try {
        await workspaceService.createRole(roleName, roleDescription, selectedPermissions.map((permission) => permissionKeys[permission] ?? permission));
        setRoleName(""); setRoleDescription(""); setSelectedPermissions([]); setMessage("Custom role created."); setRevision((value) => value + 1);
      } catch (error) { setMessage(error instanceof Error ? error.message : "Could not create role."); }
      finally { setSavingRole(false); }
    };
    const important = selectedPermissions.filter((permission) => ["Disconnect social accounts", "Delete reports", "Invite team members", "Manage team roles", "Remove team members", "Edit workspace settings"].includes(permission));
    if (important.length > 0) {
      setConfirm({ title: "Create role with elevated permissions?", description: `This role will be able to: ${important.join(", ")}. Review the role carefully before assigning it.`, action: () => { void saveRole(); } });
      return;
    }
    await saveRole();
  }
  return <div className="space-y-5"><div><h2 className="text-lg font-semibold text-ink">Roles & Permissions</h2><p className="mt-1 text-sm text-faint">Review the permission matrix and define access for each team role.</p></div><Card title="Permission matrix"><Table><TableHeader><TableRow><TableHead className="sticky left-0 z-10 bg-surface">Permission</TableHead>{roles.map((role) => <TableHead key={role.role} className="min-w-28 text-center">{role.role}<span className="mt-1 block text-[10px] font-normal">{workspace.members.filter((member) => member.role === role.role).length} users</span></TableHead>)}</TableRow></TableHeader><TableBody>{permissionCategories.map((category) => <Fragment key={category.name}><TableRow className="bg-sunken/60"><TableCell colSpan={roles.length + 1} className="py-2 text-xs font-semibold uppercase tracking-wide text-faint">{category.name}</TableCell></TableRow>{category.permissions.map((permission) => <TableRow key={permission}><TableCell className="whitespace-nowrap">{permission}{ownerOnlyPermissions.includes(permission) && <span className="ml-2 text-[10px] text-faint">Owner only</span>}</TableCell>{roles.map((role) => <TableCell key={`${permission}-${role.role}`} className="text-center">{(role.permissions.includes(permissionKeys[permission] ?? permission) || role.permissions.includes(permission)) ? <span aria-label={`${role.role} can ${permission}`} className="font-semibold text-brand">✓</span> : <span aria-label={`${role.role} cannot ${permission}`} className="text-ghost">—</span>}</TableCell>)}</TableRow>)}</Fragment>)}</TableBody></Table><p className="mt-3 text-xs text-faint">Workspace role permissions are enforced by the backend.</p></Card>
    <Card title="Role descriptions"><div className="grid gap-3 md:grid-cols-2">{roles.map((role) => <div key={role.role} className="rounded-lg border border-line p-3"><div className="flex items-center justify-between gap-2"><h3 className="text-sm font-semibold text-ink">{role.role}</h3><Badge variant="outline">{workspace.members.filter((member) => member.role === role.role).length} users</Badge></div><p className="mt-1 text-sm text-faint">{role.description}</p>{role.custom && <p className="mt-2 text-xs text-faint">Custom role · managed by this workspace</p>}</div>)}</div></Card>
    <Card title="Create a custom role"><form onSubmit={createRole} className="space-y-4"><div className="grid gap-4 sm:grid-cols-2"><label className="text-sm font-medium text-muted">Role name<input required value={roleName} onChange={(event) => setRoleName(event.target.value)} className="mt-1.5 h-10 w-full rounded-lg border border-line bg-surface px-3 font-normal text-ink" placeholder="Campaign Manager"/></label><label className="text-sm font-medium text-muted">Description<input value={roleDescription} onChange={(event) => setRoleDescription(event.target.value)} className="mt-1.5 h-10 w-full rounded-lg border border-line bg-surface px-3 font-normal text-ink" placeholder="Describe this role's access"/></label></div><div className="grid gap-2 sm:grid-cols-2 lg:grid-cols-3">{permissionList.map((permission) => <label key={permission} className={`flex items-center gap-2 text-sm ${ownerOnlyPermissions.includes(permission) ? "text-faint" : "text-muted"}`}><input type="checkbox" disabled={ownerOnlyPermissions.includes(permission)} checked={selectedPermissions.includes(permission)} onChange={(event) => setSelectedPermissions((current) => event.target.checked ? [...current, permission] : current.filter((item) => item !== permission))}/>{permission}{ownerOnlyPermissions.includes(permission) && <span className="text-xs">Owner only</span>}</label>)}</div><Button type="submit" disabled={savingRole} aria-busy={savingRole}>{savingRole ? <LoadingLabel>Creating role</LoadingLabel> : "Create custom role"}</Button>{message && <p role="status" className="text-sm text-muted">{message}</p>}</form></Card>
    <p className="text-xs text-faint">Owner-only billing and subscription permissions cannot be assigned to ordinary or custom roles.</p>{confirm && <ConfirmDialog title={confirm.title} description={confirm.description} confirmLabel="Create role" onClose={() => setConfirm(null)} onConfirm={() => { confirm.action(); setConfirm(null); }}/>}</div>;
}

export function WorkspaceSettingsPage() {
  const workspace = useWorkspace();
  const [name, setName] = useState(workspace.name);
  const [description, setDescription] = useState("A shared workspace for our social and website analytics.");
  const [timezone, setTimezone] = useState("Africa/Lagos");
  const [currency, setCurrency] = useState("USD");
  const [message, setMessage] = useState("");
  const [logoName, setLogoName] = useState("");
  const [activityNotifications, setActivityNotifications] = useState(true);
  const [invitationNotifications, setInvitationNotifications] = useState(true);
  const [reportNotifications, setReportNotifications] = useState(false);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [deleteConfirmed, setDeleteConfirmed] = useState(false);
  return <div className="space-y-5"><div><h2 className="text-lg font-semibold text-ink">Workspace Settings</h2><p className="mt-1 text-sm text-faint">Manage workspace details, preferences, and notifications.</p></div>
    <Card title="General"><form onSubmit={(event) => { event.preventDefault(); workspaceService.updateSettings(name); setMessage("Workspace settings saved in this preview."); }} className="space-y-4"><div className="grid gap-4 md:grid-cols-2"><label className="block text-sm font-medium text-muted">Workspace name<input required value={name} onChange={(event) => setName(event.target.value)} className="mt-1.5 h-10 w-full rounded-lg border border-line bg-surface px-3 font-normal text-ink outline-none focus:border-brand"/></label><label className="block text-sm font-medium text-muted">Workspace logo<input type="file" accept="image/*" onChange={(event) => setLogoName(event.target.files?.[0]?.name ?? "")} className="mt-1.5 block w-full rounded-lg border border-line bg-surface px-3 py-2 text-sm font-normal text-muted file:mr-3 file:rounded-md file:border-0 file:bg-sunken file:px-2 file:py-1 file:text-xs file:text-ink"/><span className="mt-1 block text-xs text-faint">{logoName || "Choose an image for your workspace (preview only)."}</span></label><label className="block text-sm font-medium text-muted md:col-span-2">Workspace description<textarea rows={3} value={description} onChange={(event) => setDescription(event.target.value)} className="mt-1.5 w-full rounded-lg border border-line bg-surface px-3 py-2 font-normal text-ink outline-none focus:border-brand"/></label><label className="block text-sm font-medium text-muted">Timezone<select value={timezone} onChange={(event) => setTimezone(event.target.value)} className="mt-1.5 h-10 w-full rounded-lg border border-line bg-surface px-3 font-normal text-ink"><option>Africa/Lagos</option><option>Europe/London</option><option>America/New_York</option><option>UTC</option></select></label><label className="block text-sm font-medium text-muted">Default currency<select value={currency} onChange={(event) => setCurrency(event.target.value)} className="mt-1.5 h-10 w-full rounded-lg border border-line bg-surface px-3 font-normal text-ink"><option value="USD">USD — US Dollar</option><option value="NGN">NGN — Nigerian Naira</option><option value="EUR">EUR — Euro</option><option value="GBP">GBP — British Pound</option></select></label></div><div className="flex flex-wrap items-center gap-4"><Button type="submit">Save changes</Button><span className="text-xs text-faint">Workspace ID: <span className="font-mono">{workspace.id}</span></span></div>{message && <p role="status" className="text-sm text-muted">{message}</p>}</form></Card>
    <Card title="Security"><div className="divide-y divide-line">{[["Session information", "Review session duration and sign-in details."], ["Two-factor authentication", "Add another verification step to protect accounts."], ["Active sessions", "Review devices currently signed in to this workspace."]].map(([title, detail]) => <div key={title} className="flex flex-wrap items-center justify-between gap-3 py-3 first:pt-0 last:pb-0"><div><p className="text-sm font-medium text-ink">{title}</p><p className="mt-1 text-xs text-faint">{detail}</p></div><Badge variant="neutral">Not available yet</Badge></div>)}</div><p className="mt-4 text-xs text-faint">Security controls are placeholders. Authentication and session management are not implemented here.</p></Card>
    <Card title="Notifications"><div className="space-y-4">{[["Workspace activity notifications", "Get updates when workspace settings or connected accounts change.", activityNotifications, setActivityNotifications], ["Team invitation notifications", "Get updates when teammates are invited or accept an invitation.", invitationNotifications, setInvitationNotifications], ["Report notifications", "Get notified when a workspace report is ready.", reportNotifications, setReportNotifications]].map(([title, detail, checked, setChecked]) => <label key={title as string} className="flex cursor-pointer items-start gap-3"><input type="checkbox" checked={checked as boolean} onChange={(event) => (setChecked as (value: boolean) => void)(event.target.checked)} className="mt-1 accent-[var(--brand)]"/><span><span className="block text-sm font-medium text-ink">{title as string}</span><span className="mt-1 block text-xs text-faint">{detail as string}</span></span></label>)}</div><p className="mt-4 text-xs text-faint">Notification preferences are shown for this preview and are not connected to a delivery service.</p></Card>
    <section className="rounded-xl border border-red-500/30 bg-surface"><div className="border-b border-red-500/20 px-4 py-3"><h2 className="text-sm font-semibold text-red-700 dark:text-red-400">Danger Zone</h2></div><div className="space-y-4 p-4"><div className="flex flex-wrap items-center justify-between gap-3"><div><p className="text-sm font-medium text-ink">Transfer ownership</p><p className="mt-1 text-xs text-faint">Ownership transfers require a secure account service.</p></div><Button variant="outline" disabled>Transfer ownership</Button></div><div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4"><div><p className="text-sm font-medium text-ink">Delete workspace</p><p className="mt-1 text-xs text-faint">Permanently deleting a workspace cannot be undone.</p></div><Button className="border border-red-500/40 text-red-700 hover:bg-red-500/10 dark:text-red-400" onClick={() => { setDeleteOpen(true); setDeleteConfirmed(false); }}>Delete workspace</Button></div>{deleteOpen && <div role="dialog" aria-labelledby="delete-workspace-title" className="rounded-lg border border-red-500/30 bg-red-500/5 p-4"><h3 id="delete-workspace-title" className="text-sm font-semibold text-ink">Confirm workspace deletion</h3><p className="mt-1 text-sm text-muted">This confirmation is a UI preview. The workspace will not be deleted.</p><label className="mt-3 flex items-center gap-2 text-sm text-muted"><input type="checkbox" checked={deleteConfirmed} onChange={(event) => setDeleteConfirmed(event.target.checked)}/>I understand this is a simulated confirmation.</label><div className="mt-3 flex gap-2"><Button disabled={!deleteConfirmed} onClick={() => { setDeleteOpen(false); setMessage("Deletion is not available in this preview. No data was deleted."); }}>Confirm (preview only)</Button><Button variant="ghost" onClick={() => setDeleteOpen(false)}>Cancel</Button></div></div>}</div></section>
    <p className="text-xs text-faint">Workspace settings are stored in frontend memory for this session only. No security or deletion operation is connected.</p></div>;
}

type ActivityRecord = { id: string; activity: string; user: string; description: string; date: string; status: "Completed" | "Pending" };

export function WorkspaceActivityPage() {
  const workspace = useWorkspace();
  const [search, setSearch] = useState("");
  const [type, setType] = useState("All activity types");
  const [user, setUser] = useState("All users");
  const [from, setFrom] = useState("");
  const [to, setTo] = useState("");
  const [page, setPage] = useState(1);
  const pageSize = 6;
  const records: ActivityRecord[] = [
    { id: "a1", activity: "Social account connected", user: "Ada Okafor", description: "Connected Instagram · @metrispot", date: "2025-05-19T10:32:00", status: "Completed" },
    { id: "a2", activity: "Member invited", user: workspace.ownerName, description: "Invited Nia Campbell as Analyst", date: "2025-05-18T15:10:00", status: "Completed" },
    { id: "a3", activity: "Report generated", user: "Sam Williams", description: "Generated April performance summary", date: "2025-05-18T12:45:00", status: "Completed" },
    { id: "a4", activity: "Dashboard settings updated", user: workspace.ownerName, description: "Updated dashboard preferences", date: "2025-05-16T09:20:00", status: "Completed" },
    { id: "a5", activity: "Role changed", user: workspace.ownerName, description: "Changed Tobi Adebayo to Viewer", date: "2025-05-14T14:05:00", status: "Completed" },
    { id: "a6", activity: "Invitation accepted", user: "Lena Park", description: "Accepted workspace invitation as Viewer", date: "2025-05-12T11:18:00", status: "Completed" },
    { id: "a7", activity: "Social account disconnected", user: "Ada Okafor", description: "Disconnected X · @metrispot", date: "2025-05-09T16:40:00", status: "Completed" },
    { id: "a8", activity: "Workspace details changed", user: workspace.ownerName, description: "Updated workspace description", date: "2025-05-06T08:55:00", status: "Completed" },
    { id: "a9", activity: "Member invited", user: workspace.ownerName, description: "Invited Omar Yusuf as Editor", date: "2025-05-03T13:30:00", status: "Pending" },
    { id: "a10", activity: "Report generated", user: "Sam Williams", description: "Generated weekly audience report", date: "2025-04-30T10:12:00", status: "Completed" },
  ];
  const types = [...new Set(records.map((item) => item.activity))];
  const filtered = records.filter((item) => (!search || `${item.activity} ${item.user} ${item.description}`.toLowerCase().includes(search.toLowerCase())) && (type === "All activity types" || item.activity === type) && (user === "All users" || item.user === user) && (!from || item.date.slice(0, 10) >= from) && (!to || item.date.slice(0, 10) <= to));
  const pageCount = Math.max(1, Math.ceil(filtered.length / pageSize));
  const visible = filtered.slice((Math.min(page, pageCount) - 1) * pageSize, Math.min(page, pageCount) * pageSize);
  function updateFilter(setter: (value: string) => void, value: string) { setter(value); setPage(1); }
  return <div className="space-y-5"><div><h2 className="text-lg font-semibold text-ink">Workspace Activity Log</h2><p className="mt-1 text-sm text-faint">Review actions performed by {workspace.ownerName} and workspace members.</p></div>
    <Card title="Activity"><div className="mb-4 grid gap-3 sm:grid-cols-2 xl:grid-cols-5"><input aria-label="Search activity" placeholder="Search activities…" value={search} onChange={(event) => updateFilter(setSearch, event.target.value)} className="h-10 rounded-lg border border-line bg-surface px-3 text-sm text-ink outline-none focus:border-brand xl:col-span-1"/><select aria-label="Activity type" value={type} onChange={(event) => updateFilter(setType, event.target.value)} className="h-10 rounded-lg border border-line bg-surface px-3 text-sm text-ink"><option>All activity types</option>{types.map((item) => <option key={item}>{item}</option>)}</select><select aria-label="User" value={user} onChange={(event) => updateFilter(setUser, event.target.value)} className="h-10 rounded-lg border border-line bg-surface px-3 text-sm text-ink"><option>All users</option>{workspace.members.map((member) => <option key={member.id}>{member.name}</option>)}<option>Lena Park</option></select><label className="text-xs text-faint">From<input aria-label="From date" type="date" value={from} onChange={(event) => updateFilter(setFrom, event.target.value)} className="mt-1 block h-9 w-full rounded-lg border border-line bg-surface px-2 text-sm text-ink"/></label><label className="text-xs text-faint">To<input aria-label="To date" type="date" value={to} onChange={(event) => updateFilter(setTo, event.target.value)} className="mt-1 block h-9 w-full rounded-lg border border-line bg-surface px-2 text-sm text-ink"/></label></div>
      <Table><TableHeader><TableRow><TableHead>Activity</TableHead><TableHead>User</TableHead><TableHead>Description</TableHead><TableHead>Date and time</TableHead><TableHead>Status</TableHead></TableRow></TableHeader><TableBody>{visible.map((item) => <TableRow key={item.id}><TableCell className="whitespace-nowrap font-medium">{item.activity}</TableCell><TableCell className="whitespace-nowrap">{item.user}</TableCell><TableCell className="min-w-52 text-muted">{item.description}</TableCell><TableCell className="whitespace-nowrap text-faint">{new Date(item.date).toLocaleString("en", { dateStyle: "medium", timeStyle: "short" })}</TableCell><TableCell><Badge variant={item.status === "Completed" ? "success" : "warning"}>{item.status}</Badge></TableCell></TableRow>)}</TableBody></Table>
      {filtered.length === 0 ? <div className="py-12 text-center"><p className="text-sm font-medium text-ink">No activity found</p><p className="mt-1 text-sm text-faint">Try changing your search or filters.</p></div> : <div className="flex flex-wrap items-center justify-between gap-3 border-t border-line pt-4"><p className="text-xs text-faint">Showing {(Math.min(page, pageCount) - 1) * pageSize + 1}–{Math.min(page, pageCount) * pageSize} of {filtered.length} activities</p><div className="flex items-center gap-2"><Button variant="outline" size="sm" disabled={page <= 1} onClick={() => setPage((current) => Math.max(1, current - 1))}>Previous</Button><span className="text-xs text-faint">Page {Math.min(page, pageCount)} of {pageCount}</span><Button variant="outline" size="sm" disabled={page >= pageCount} onClick={() => setPage((current) => Math.min(pageCount, current + 1))}>Next</Button></div></div>}
    </Card><p className="text-xs text-faint">Activity shown is sample workspace data.</p></div>;
}

