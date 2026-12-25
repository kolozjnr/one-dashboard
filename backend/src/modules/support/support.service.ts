import { BadRequestException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { SupportPriority, SupportTicketStatus, type Prisma } from '@prisma/client';
import { createHash } from 'node:crypto';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { NotificationsService } from '../notifications/notifications.service';
import { TenantAccessService } from '../permissions/tenant-access.service';
import type { AuthenticatedActor } from '../permissions/tenant-access.service';
import type { AdminListSupportTicketsDto, CreateSupportTicketDto, UpdateSupportTicketDto } from './support.dto';

const attachmentMetadata = { id: true, fileName: true, contentType: true, size: true, createdAt: true } as const;
const MAX_ATTACHMENT_SIZE = 10 * 1024 * 1024;
const ALLOWED_MIME = new Set(['application/pdf', 'image/png', 'image/jpeg', 'image/webp', 'text/plain']);
const STATUS_LABELS: Record<SupportTicketStatus, string> = {
  OPEN: 'Open',
  IN_PROGRESS: 'In progress',
  WAITING_ON_CUSTOMER: 'Waiting on customer',
  RESOLVED: 'Resolved',
  CLOSED: 'Closed',
};
export interface SupportUpload { originalname: string; mimetype: string; size: number; buffer: Buffer }

@Injectable()
export class SupportService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: TenantAccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  async create(actor: AuthenticatedActor, workspaceId: string, input: CreateSupportTicketDto) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'workspace.view');
    const subject = input.subject.trim();
    const body = input.body.trim();
    if (!subject || !body) throw new BadRequestException('Subject and message are required');
    const ticket = await this.prisma.$transaction(async (tx) => {
      const row = await tx.supportTicket.create({ data: { workspaceId, createdById: actor.userId, subject, category: input.category.trim().toLowerCase() || 'general', priority: SupportPriority.NORMAL }, select: { id: true, workspaceId: true, subject: true, status: true, priority: true, category: true, createdAt: true, updatedAt: true } });
      await tx.supportMessage.create({ data: { workspaceId, ticketId: row.id, senderId: actor.userId, body } });
      await this.audit.record({ workspaceId, actorId: actor.userId, action: 'support.ticket_created', targetType: 'support_ticket', targetId: row.id }, tx);
      return row;
    });
    return ticket;
  }

  async listSubscriber(actor: AuthenticatedActor, workspaceId: string, status?: SupportTicketStatus) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'workspace.view');
    const where = { workspaceId, createdById: actor.userId, ...(status ? { status } : {}) };
    const [items, total] = await Promise.all([
      this.prisma.supportTicket.findMany({ where, orderBy: { updatedAt: 'desc' }, select: { id: true, subject: true, category: true, status: true, priority: true, createdAt: true, updatedAt: true, _count: { select: { messages: { where: { isInternal: false } } } } } }),
      this.prisma.supportTicket.count({ where }),
    ]);
    return { items: items.map(({ _count, ...row }) => ({ ...row, messages: _count.messages })), total };
  }

  async getSubscriber(actor: AuthenticatedActor, workspaceId: string, ticketId: string) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'workspace.view');
    const ticket = await this.prisma.supportTicket.findFirst({
      where: { id: ticketId, workspaceId, createdById: actor.userId },
      include: { messages: { where: { isInternal: false }, orderBy: { createdAt: 'asc' }, select: { id: true, senderId: true, isStaff: true, body: true, createdAt: true, attachments: { select: attachmentMetadata } } }, attachments: { where: { messageId: null }, select: attachmentMetadata } },
    });
    if (!ticket) throw new NotFoundException('Support ticket not found');
    return ticket;
  }

  async replySubscriber(actor: AuthenticatedActor, workspaceId: string, ticketId: string, body: string) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'workspace.view');
    const ticket = await this.prisma.supportTicket.findFirst({ where: { id: ticketId, workspaceId, createdById: actor.userId } });
    if (!ticket) throw new NotFoundException('Support ticket not found');
    if (ticket.status === SupportTicketStatus.CLOSED) throw new ForbiddenException('Reopen this ticket before replying');
    const text = body.trim();
    if (!text) throw new BadRequestException('Message cannot be empty');
    return this.prisma.$transaction(async (tx) => {
      const message = await tx.supportMessage.create({ data: { workspaceId, ticketId, senderId: actor.userId, body: text } });
      // A customer reply pulls a waiting-for-customer or resolved ticket back into
      // active work; OPEN/IN_PROGRESS tickets keep their stage.
      const nextStatus = ticket.status === SupportTicketStatus.WAITING_ON_CUSTOMER || ticket.status === SupportTicketStatus.RESOLVED ? SupportTicketStatus.IN_PROGRESS : ticket.status;
      await tx.supportTicket.update({ where: { id: ticketId }, data: { status: nextStatus, closedAt: null, updatedAt: new Date() } });
      await this.audit.record({ workspaceId, actorId: actor.userId, action: 'support.customer_replied', targetType: 'support_ticket', targetId: ticketId }, tx);
      return { id: message.id, body: message.body, createdAt: message.createdAt };
    });
  }

  async reopenSubscriber(actor: AuthenticatedActor, workspaceId: string, ticketId: string) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'workspace.view');
    const ticket = await this.prisma.supportTicket.findFirst({ where: { id: ticketId, workspaceId, createdById: actor.userId } });
    if (!ticket) throw new NotFoundException('Support ticket not found');
    if (ticket.status !== SupportTicketStatus.RESOLVED && ticket.status !== SupportTicketStatus.CLOSED) throw new BadRequestException('Only resolved or closed tickets can be reopened');
    await this.prisma.$transaction(async (tx) => {
      await tx.supportTicket.update({ where: { id: ticketId }, data: { status: SupportTicketStatus.OPEN, closedAt: null, updatedAt: new Date() } });
      await this.audit.record({ workspaceId, actorId: actor.userId, action: 'support.ticket_reopened', targetType: 'support_ticket', targetId: ticketId }, tx);
    });
    return { reopened: true };
  }

  async attachSubscriber(actor: AuthenticatedActor, workspaceId: string, ticketId: string, file: SupportUpload) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'workspace.view');
    const ticket = await this.prisma.supportTicket.findFirst({ where: { id: ticketId, workspaceId, createdById: actor.userId }, select: { id: true, status: true } });
    if (!ticket) throw new NotFoundException('Support ticket not found');
    if (ticket.status === SupportTicketStatus.CLOSED) throw new ForbiddenException('Reopen this ticket before adding attachments');
    this.validateFile(file);
    const row = await this.prisma.supportAttachment.create({ data: { workspaceId, ticketId, uploadedById: actor.userId, fileName: safeFileName(file.originalname), contentType: file.mimetype, size: file.size, data: Uint8Array.from(file.buffer), sha256: createHash('sha256').update(file.buffer).digest('hex') }, select: attachmentMetadata });
    return row;
  }

  async downloadSubscriber(actor: AuthenticatedActor, workspaceId: string, ticketId: string, attachmentId: string) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'workspace.view');
    const row = await this.prisma.supportAttachment.findFirst({ where: { id: attachmentId, ticketId, workspaceId, ticket: { createdById: actor.userId }, OR: [{ messageId: null }, { message: { isInternal: false } }] } });
    if (!row) throw new NotFoundException('Attachment not found');
    return row;
  }

  async listAdmin(actor: AuthenticatedActor, query: AdminListSupportTicketsDto) {
    await this.access.requireAdminPermission(actor, 'admin.support.view');
    const baseWhere: Prisma.SupportTicketWhereInput = {
      ...(query.priority ? { priority: query.priority } : {}),
      ...(query.q ? { OR: [ { subject: { contains: query.q, mode: 'insensitive' } }, { workspace: { name: { contains: query.q, mode: 'insensitive' } } }, { createdBy: { user: { email: { contains: query.q, mode: 'insensitive' } } } } ] } : {}),
    };
    const where: Prisma.SupportTicketWhereInput = { ...baseWhere, ...(query.status ? { status: query.status } : {}) };
    const [items, total, grouped] = await Promise.all([
      this.prisma.supportTicket.findMany({ where, include: { workspace: { select: { name: true } }, createdBy: { include: { user: { select: { email: true, profile: { select: { displayName: true } } } } } }, assignedAdmin: { select: { id: true, email: true, profile: { select: { displayName: true } } } }, _count: { select: { messages: true } } }, orderBy: { updatedAt: 'desc' }, skip: (query.page - 1) * query.limit, take: query.limit }),
      this.prisma.supportTicket.count({ where }),
      // Per-status totals ignore the status filter so the summary cards stay accurate
      // while a status or priority filter is active.
      this.prisma.supportTicket.groupBy({ by: ['status'], where: baseWhere, _count: { _all: true } }),
    ]);
    const counts = Object.fromEntries(Object.values(SupportTicketStatus).map((status) => [status, 0])) as Record<SupportTicketStatus, number>;
    for (const row of grouped) counts[row.status] = row._count._all;
    return { items: items.map(({ workspace, createdBy, assignedAdmin, _count, ...ticket }) => ({ ...ticket, workspaceName: workspace.name, requesterEmail: createdBy.user.email, requesterName: createdBy.user.profile?.displayName ?? createdBy.user.email, assignedAdmin: assignedAdmin ? { id: assignedAdmin.id, name: assignedAdmin.profile?.displayName ?? assignedAdmin.email, email: assignedAdmin.email } : null, messages: _count.messages })), total, counts, page: query.page, limit: query.limit };
  }

  async listAgents(actor: AuthenticatedActor) {
    await this.access.requireAdminPermission(actor, 'admin.support.view');
    const rows = await this.prisma.adminMembership.findMany({ where: { role: { permissions: { some: { permission: { key: 'admin.support.manage' } } } }, user: { deletedAt: null, status: 'ACTIVE' } }, include: { user: { select: { id: true, email: true, profile: { select: { displayName: true } } } } }, orderBy: { grantedAt: 'asc' } });
    return rows.map(({ user }) => ({ id: user.id, email: user.email, name: user.profile?.displayName ?? user.email }));
  }

  async getAdmin(actor: AuthenticatedActor, ticketId: string) {
    await this.access.requireAdminPermission(actor, 'admin.support.view');
    const ticket = await this.prisma.supportTicket.findUnique({
      where: { id: ticketId },
      include: {
        workspace: { select: { name: true } },
        createdBy: { include: { user: { select: { email: true, profile: { select: { displayName: true } } } } } },
        assignedAdmin: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
        messages: { orderBy: { createdAt: 'asc' }, include: { attachments: { select: attachmentMetadata } } },
        attachments: { where: { messageId: null }, select: attachmentMetadata },
      },
    });
    if (!ticket) throw new NotFoundException('Support ticket not found');
    // Admin list and detail must speak the same shape: the detail drawer renders the
    // flattened requester/workspace/assignee labels, never the nested relations.
    const { workspace, createdBy, assignedAdmin, ...rest } = ticket;
    return {
      ...rest,
      workspaceName: workspace.name,
      requesterEmail: createdBy.user.email,
      requesterName: createdBy.user.profile?.displayName ?? createdBy.user.email,
      assignedAdmin: assignedAdmin ? { id: assignedAdmin.id, name: assignedAdmin.profile?.displayName ?? assignedAdmin.email, email: assignedAdmin.email } : null,
    };
  }

  async updateAdmin(actor: AuthenticatedActor, ticketId: string, input: UpdateSupportTicketDto) {
    await this.access.requireAdminPermission(actor, 'admin.support.manage');
    const previous = await this.prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!previous) throw new NotFoundException('Support ticket not found');
    if (input.assignedAdminId) {
      const admin = await this.prisma.adminMembership.findUnique({ where: { userId: input.assignedAdminId } });
      if (!admin) throw new BadRequestException('Assignee must have an administrator account');
    }
    const data: Prisma.SupportTicketUpdateInput = {};
    if (input.status !== undefined) { data.status = input.status; data.closedAt = input.status === SupportTicketStatus.CLOSED ? new Date() : null; }
    if (input.priority !== undefined) data.priority = input.priority;
    if (input.assignedAdminId !== undefined) data.assignedAdmin = input.assignedAdminId ? { connect: { id: input.assignedAdminId } } : { disconnect: true };
    if (!Object.keys(data).length) throw new BadRequestException('No ticket changes supplied');
    await this.prisma.$transaction(async (tx) => {
      await tx.supportTicket.update({ where: { id: ticketId }, data });
      await this.audit.record({ actorId: actor.userId, workspaceId: previous.workspaceId, action: 'support.ticket_updated', targetType: 'support_ticket', targetId: ticketId, metadata: input as Prisma.InputJsonValue }, tx);
      if (input.status !== undefined && input.status !== previous.status) await this.notifications.emit({ event: 'support.ticket_status_changed', workspaceId: previous.workspaceId, recipients: [{ userId: previous.createdById }], variables: { ticket_subject: previous.subject, ticket_status: STATUS_LABELS[input.status] }, actionUrl: `/support?ticket=${ticketId}`, dedupeKey: `support.status:${ticketId}:${input.status}:${Date.now()}`, tx });
    });
    return { updated: true };
  }

  async replyAdmin(actor: AuthenticatedActor, ticketId: string, body: string, internal: boolean) {
    await this.access.requireAdminPermission(actor, 'admin.support.manage');
    const ticket = await this.prisma.supportTicket.findUnique({ where: { id: ticketId } });
    if (!ticket) throw new NotFoundException('Support ticket not found');
    // A public staff reply hands the conversation back to the customer, which also
    // reopens a resolved/closed ticket. Internal notes never move the ticket.
    const nextStatus = internal ? ticket.status : SupportTicketStatus.WAITING_ON_CUSTOMER;
    const statusChanged = nextStatus !== ticket.status;
    const text = body.trim();
    if (!text) throw new BadRequestException('Message cannot be empty');
    return this.prisma.$transaction(async (tx) => {
      const message = await tx.supportMessage.create({ data: { workspaceId: ticket.workspaceId, ticketId, senderId: null, isStaff: true, isInternal: internal, body: text } });
      await tx.supportTicket.update({ where: { id: ticketId }, data: internal ? { updatedAt: new Date() } : { status: nextStatus, closedAt: null, updatedAt: new Date() } });
      await this.audit.record({ actorId: actor.userId, workspaceId: ticket.workspaceId, action: internal ? 'support.internal_note_added' : 'support.replied', targetType: 'support_ticket', targetId: ticketId }, tx);
      if (!internal) await this.notifications.emit({ event: 'support.reply', workspaceId: ticket.workspaceId, recipients: [{ userId: ticket.createdById }], variables: { ticket_subject: ticket.subject }, actionUrl: `/support?ticket=${ticketId}`, dedupeKey: `support.reply:${message.id}`, tx });
      if (statusChanged) await this.notifications.emit({ event: 'support.ticket_status_changed', workspaceId: ticket.workspaceId, recipients: [{ userId: ticket.createdById }], variables: { ticket_subject: ticket.subject, ticket_status: STATUS_LABELS[nextStatus] }, actionUrl: `/support?ticket=${ticketId}`, dedupeKey: `support.status:${ticketId}:${nextStatus}:${message.id}`, tx });
      return { id: message.id, isStaff: true, isInternal: internal, body: message.body, createdAt: message.createdAt, status: nextStatus };
    });
  }

  async downloadAdmin(actor: AuthenticatedActor, ticketId: string, attachmentId: string) {
    await this.access.requireAdminPermission(actor, 'admin.support.view');
    const row = await this.prisma.supportAttachment.findFirst({ where: { id: attachmentId, ticketId } });
    if (!row) throw new NotFoundException('Attachment not found');
    return row;
  }

  private validateFile(file?: SupportUpload): asserts file is SupportUpload {
    if (!file?.buffer?.length || file.size > MAX_ATTACHMENT_SIZE) throw new BadRequestException('Attachment must be 10 MB or smaller');
    if (!ALLOWED_MIME.has(file.mimetype) || !hasValidSignature(file.mimetype, file.buffer)) throw new BadRequestException('Allowed attachments: PDF, PNG, JPEG, WebP, and plain text');
  }
}

function safeFileName(name: string): string {
  const clean = name.replace(/[\\/\u0000-\u001f]/g, '_').trim().slice(0, 255);
  return clean || 'attachment';
}

function hasValidSignature(type: string, bytes: Buffer): boolean {
  if (type === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
  if (type === 'image/jpeg') return bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  if (type === 'image/webp') return bytes.toString('ascii', 0, 4) === 'RIFF' && bytes.toString('ascii', 8, 12) === 'WEBP';
  if (type === 'application/pdf') return bytes.toString('ascii', 0, 5) === '%PDF-';
  if (type === 'text/plain') {
    try {
      const text = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
      return !/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]/.test(text);
    } catch { return false; }
  }
  return false;
}
