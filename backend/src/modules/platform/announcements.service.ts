import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import {
  AnnouncementAudience,
  AnnouncementStatus,
  AnnouncementType,
  Prisma,
  type Announcement,
} from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { FREE_PLAN_KEY } from '../billing/entitlements.constants';
import { TenantAccessService, type AuthenticatedActor } from '../permissions/tenant-access.service';
import { PlatformSettingsService } from './platform-settings.service';
import type {
  CreateAnnouncementDto,
  ListAnnouncementsDto,
  ScheduleAnnouncementDto,
  UpdateAnnouncementDto,
} from './platform.dto';

type AnnouncementWithCount = Announcement & { _count?: { deliveries: number } };

export type AnnouncementPhase = 'draft' | 'scheduled' | 'active' | 'expired' | 'disabled' | 'archived';

export function announcementPhase(row: Pick<Announcement, 'status' | 'isEnabled' | 'startsAt' | 'endsAt'>, now = new Date()): AnnouncementPhase {
  if (row.status === AnnouncementStatus.ARCHIVED) return 'archived';
  if (!row.isEnabled) return 'disabled';
  if (row.status === AnnouncementStatus.DRAFT) return 'draft';
  if (row.endsAt && row.endsAt.getTime() <= now.getTime()) return 'expired';
  if (row.startsAt && row.startsAt.getTime() > now.getTime()) return 'scheduled';
  return 'active';
}

function serializeAnnouncement(row: AnnouncementWithCount) {
  return {
    id: row.id,
    title: row.title,
    body: row.body,
    type: row.type,
    audience: row.audience,
    planKey: row.planKey,
    workspaceId: row.workspaceId,
    status: row.status,
    isEnabled: row.isEnabled,
    startsAt: row.startsAt,
    endsAt: row.endsAt,
    phase: announcementPhase(row),
    createdById: row.createdById,
    updatedById: row.updatedById,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    deliveries: row._count?.deliveries ?? 0,
  };
}

function parseOptionalDate(value: string | null | undefined, label: string): Date | null | undefined {
  if (value === undefined) return undefined;
  if (value === null || value.trim() === '') return null;
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) throw new BadRequestException(`${label} must be a valid date`);
  return date;
}

function assertWindow(startsAt: Date | null, endsAt: Date | null): void {
  if (startsAt && endsAt && endsAt.getTime() <= startsAt.getTime()) {
    throw new BadRequestException('Announcement expiry must be after its start date');
  }
}

/**
 * Admin announcement workflow plus subscriber delivery. Delivery is recorded whenever an
 * active announcement is surfaced to a user; seen/dismissed state is per user.
 */
@Injectable()
export class AnnouncementsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: TenantAccessService,
    private readonly audit: AuditService,
    private readonly settings: PlatformSettingsService,
  ) {}

  private async resolveAudience(
    audience: AnnouncementAudience,
    planKeyInput: string | null | undefined,
    workspaceIdInput: string | null | undefined,
  ): Promise<{ audience: AnnouncementAudience; planKey: string | null; workspaceId: string | null }> {
    if (audience === AnnouncementAudience.PLAN) {
      const key = (planKeyInput ?? '').trim().toLowerCase();
      if (!key) throw new BadRequestException('Plan-targeted announcements require a plan key');
      const plan = await this.prisma.subscriptionPlan.findUnique({ where: { key }, select: { key: true } });
      if (!plan) throw new BadRequestException('Target plan does not exist');
      return { audience, planKey: plan.key, workspaceId: null };
    }
    if (audience === AnnouncementAudience.WORKSPACE) {
      if (!workspaceIdInput) throw new BadRequestException('Workspace-targeted announcements require a workspace id');
      const workspace = await this.prisma.workspace.findFirst({ where: { id: workspaceIdInput, deletedAt: null }, select: { id: true } });
      if (!workspace) throw new BadRequestException('Target workspace does not exist');
      return { audience, planKey: null, workspaceId: workspace.id };
    }
    return { audience, planKey: null, workspaceId: null };
  }

  private async audienceOptions() {
    const [plans, workspaces] = await Promise.all([
      this.prisma.subscriptionPlan.findMany({ select: { key: true, name: true }, orderBy: { displayOrder: 'asc' } }),
      this.prisma.workspace.findMany({ where: { deletedAt: null }, select: { id: true, name: true, slug: true }, orderBy: { name: 'asc' }, take: 200 }),
    ]);
    return { plans, workspaces };
  }

  async listAdmin(actor: AuthenticatedActor, query: ListAnnouncementsDto) {
    await this.access.requireAdminPermission(actor, 'admin.settings.view');
    const where: Prisma.AnnouncementWhereInput = {
      ...(query.status ? { status: query.status } : {}),
      ...(query.audience ? { audience: query.audience } : {}),
      ...(query.q
        ? {
            OR: [
              { title: { contains: query.q, mode: 'insensitive' as const } },
              { body: { contains: query.q, mode: 'insensitive' as const } },
            ],
          }
        : {}),
    };
    const [items, options] = await Promise.all([
      this.prisma.announcement.findMany({
        where,
        include: { _count: { select: { deliveries: true } } },
        orderBy: { updatedAt: 'desc' },
        take: 200,
      }),
      this.audienceOptions(),
    ]);
    const ids = items.map((item) => item.id);
    const seenCounts = new Map<string, number>();
    const dismissedCounts = new Map<string, number>();
    if (ids.length) {
      const [seen, dismissed] = await Promise.all([
        this.prisma.announcementDelivery.groupBy({
          by: ['announcementId'],
          where: { announcementId: { in: ids }, seenAt: { not: null } },
          _count: { _all: true },
        }),
        this.prisma.announcementDelivery.groupBy({
          by: ['announcementId'],
          where: { announcementId: { in: ids }, dismissedAt: { not: null } },
          _count: { _all: true },
        }),
      ]);
      for (const row of seen) seenCounts.set(row.announcementId, row._count._all);
      for (const row of dismissed) dismissedCounts.set(row.announcementId, row._count._all);
    }
    return {
      items: items.map((item) => ({
        ...serializeAnnouncement(item),
        seen: seenCounts.get(item.id) ?? 0,
        dismissed: dismissedCounts.get(item.id) ?? 0,
      })),
      total: items.length,
      options,
    };
  }

  async getAdmin(actor: AuthenticatedActor, id: string) {
    await this.access.requireAdminPermission(actor, 'admin.settings.view');
    return this.adminDetail(id);
  }

  private async adminDetail(id: string) {
    const row = await this.prisma.announcement.findUnique({
      where: { id },
      include: {
        _count: { select: { deliveries: true } },
        workspace: { select: { name: true } },
      },
    });
    if (!row) throw new NotFoundException('Announcement not found');
    const [seen, dismissed, recent] = await Promise.all([
      this.prisma.announcementDelivery.count({ where: { announcementId: id, seenAt: { not: null } } }),
      this.prisma.announcementDelivery.count({ where: { announcementId: id, dismissedAt: { not: null } } }),
      this.prisma.announcementDelivery.findMany({
        where: { announcementId: id },
        orderBy: { deliveredAt: 'desc' },
        take: 20,
        select: {
          userId: true,
          deliveredAt: true,
          seenAt: true,
          dismissedAt: true,
          user: { select: { email: true, profile: { select: { displayName: true } } } },
        },
      }),
    ]);
    return {
      ...serializeAnnouncement(row),
      workspaceName: row.workspace?.name ?? null,
      visible: announcementPhase(row) === 'active',
      stats: {
        delivered: row._count?.deliveries ?? 0,
        seen,
        dismissed,
      },
      recentDeliveries: recent.map((delivery) => ({
        userId: delivery.userId,
        email: delivery.user.email,
        name: delivery.user.profile?.displayName ?? delivery.user.email,
        deliveredAt: delivery.deliveredAt,
        seenAt: delivery.seenAt,
        dismissedAt: delivery.dismissedAt,
      })),
    };
  }

  async create(actor: AuthenticatedActor, input: CreateAnnouncementDto) {
    await this.access.requireAdminPermission(actor, 'admin.settings.manage');
    const title = input.title.trim();
    const body = input.body.trim();
    if (title.length < 2 || body.length < 2) throw new BadRequestException('Title and message are required');
    const audience = input.audience ?? AnnouncementAudience.ALL_USERS;
    const target = await this.resolveAudience(audience, input.planKey, input.workspaceId);
    const startsAt = parseOptionalDate(input.startsAt, 'Start date') ?? null;
    const endsAt = parseOptionalDate(input.endsAt, 'End date') ?? null;
    assertWindow(startsAt, endsAt);
    const now = new Date();
    const requestedStatus = input.status ?? (startsAt && startsAt.getTime() > now.getTime() ? AnnouncementStatus.SCHEDULED : AnnouncementStatus.DRAFT);
    if (requestedStatus === AnnouncementStatus.SCHEDULED) {
      if (!startsAt) throw new BadRequestException('Scheduled announcements require a start date');
      if (startsAt.getTime() <= now.getTime()) throw new BadRequestException('Scheduled announcements must start in the future');
      if (endsAt && endsAt.getTime() <= now.getTime()) throw new BadRequestException('Announcement expiry must be in the future');
    }
    const data: Prisma.AnnouncementUncheckedCreateInput = {
      title,
      body,
      type: input.type ?? AnnouncementType.INFORMATION,
      audience: target.audience,
      planKey: target.planKey,
      workspaceId: target.workspaceId,
      status: requestedStatus,
      isEnabled: input.isEnabled ?? true,
      startsAt,
      endsAt,
      createdById: actor.userId,
      updatedById: actor.userId,
    };
    const row = await this.prisma.$transaction(async (tx) => {
      const created = await tx.announcement.create({ data, include: { _count: { select: { deliveries: true } } } });
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'announcement.created',
          targetType: 'announcement',
          targetId: created.id,
          workspaceId: created.workspaceId,
          metadata: { status: created.status, audience: created.audience, type: created.type },
        },
        tx,
      );
      return created;
    });
    return serializeAnnouncement(row);
  }

  async update(actor: AuthenticatedActor, id: string, input: UpdateAnnouncementDto) {
    await this.access.requireAdminPermission(actor, 'admin.settings.manage');
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Announcement not found');
    if (existing.status === AnnouncementStatus.ARCHIVED) throw new BadRequestException('Archived announcements cannot be edited');

    const audience = input.audience ?? existing.audience;
    const planKeyInput = input.planKey !== undefined ? input.planKey : existing.planKey;
    const workspaceIdInput = input.workspaceId !== undefined ? input.workspaceId : existing.workspaceId;
    const target = await this.resolveAudience(audience, planKeyInput, workspaceIdInput);
    const startsAt = input.startsAt !== undefined ? (parseOptionalDate(input.startsAt, 'Start date') ?? null) : existing.startsAt;
    const endsAt = input.endsAt !== undefined ? (parseOptionalDate(input.endsAt, 'End date') ?? null) : existing.endsAt;
    assertWindow(startsAt, endsAt);

    const data: Prisma.AnnouncementUncheckedUpdateInput = { updatedById: actor.userId };
    const changed: string[] = [];
    if (input.title !== undefined) {
      const title = input.title.trim();
      if (title.length < 2) throw new BadRequestException('Title is too short');
      if (title !== existing.title) {
        data.title = title;
        changed.push('title');
      }
    }
    if (input.body !== undefined) {
      const body = input.body.trim();
      if (body.length < 2) throw new BadRequestException('Message is too short');
      if (body !== existing.body) {
        data.body = body;
        changed.push('body');
      }
    }
    if (input.type !== undefined && input.type !== existing.type) {
      data.type = input.type;
      changed.push('type');
    }
    if (target.audience !== existing.audience || target.planKey !== existing.planKey || target.workspaceId !== existing.workspaceId) {
      data.audience = target.audience;
      data.planKey = target.planKey;
      data.workspaceId = target.workspaceId;
      changed.push('audience');
    }
    if ((startsAt?.getTime() ?? null) !== (existing.startsAt?.getTime() ?? null)) {
      data.startsAt = startsAt;
      changed.push('startsAt');
    }
    if ((endsAt?.getTime() ?? null) !== (existing.endsAt?.getTime() ?? null)) {
      data.endsAt = endsAt;
      changed.push('endsAt');
    }
    if (input.isEnabled !== undefined && input.isEnabled !== existing.isEnabled) {
      data.isEnabled = input.isEnabled;
      changed.push('isEnabled');
    }
    if (!changed.length) return this.adminDetail(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.announcement.update({ where: { id }, data });
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'announcement.updated',
          targetType: 'announcement',
          targetId: id,
          workspaceId: existing.workspaceId,
          metadata: { fields: changed },
        },
        tx,
      );
    });
    return this.adminDetail(id);
  }

  async schedule(actor: AuthenticatedActor, id: string, input: ScheduleAnnouncementDto) {
    await this.access.requireAdminPermission(actor, 'admin.settings.manage');
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Announcement not found');
    if (existing.status === AnnouncementStatus.ARCHIVED) throw new BadRequestException('Archived announcements cannot be scheduled');
    const startsAt = parseOptionalDate(input.startsAt, 'Start date');
    if (!startsAt) throw new BadRequestException('A schedule start date is required');
    const now = new Date();
    if (startsAt.getTime() <= now.getTime()) throw new BadRequestException('Scheduled announcements must start in the future');
    const endsAt = input.endsAt !== undefined ? (parseOptionalDate(input.endsAt, 'End date') ?? null) : existing.endsAt;
    assertWindow(startsAt, endsAt);
    if (endsAt && endsAt.getTime() <= now.getTime()) throw new BadRequestException('Announcement expiry must be in the future');
    await this.prisma.$transaction(async (tx) => {
      await tx.announcement.update({
        where: { id },
        data: { status: AnnouncementStatus.SCHEDULED, startsAt, endsAt, isEnabled: true, updatedById: actor.userId },
      });
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'announcement.scheduled',
          targetType: 'announcement',
          targetId: id,
          workspaceId: existing.workspaceId,
          metadata: { startsAt: startsAt.toISOString(), endsAt: endsAt?.toISOString() ?? null },
        },
        tx,
      );
    });
    return this.adminDetail(id);
  }

  async publish(actor: AuthenticatedActor, id: string) {
    await this.access.requireAdminPermission(actor, 'admin.settings.manage');
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Announcement not found');
    if (existing.status === AnnouncementStatus.ARCHIVED) throw new BadRequestException('Archived announcements cannot be published');
    const now = new Date();
    if (existing.endsAt && existing.endsAt.getTime() <= now.getTime()) {
      throw new BadRequestException('Announcement expiry is in the past; update the expiry before publishing');
    }
    const startsAt = existing.startsAt && existing.startsAt.getTime() <= now.getTime() ? existing.startsAt : now;
    await this.prisma.$transaction(async (tx) => {
      await tx.announcement.update({
        where: { id },
        data: { status: AnnouncementStatus.PUBLISHED, startsAt, isEnabled: true, updatedById: actor.userId },
      });
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'announcement.published',
          targetType: 'announcement',
          targetId: id,
          workspaceId: existing.workspaceId,
          metadata: { startsAt: startsAt.toISOString() },
        },
        tx,
      );
    });
    return this.adminDetail(id);
  }

  async setEnabled(actor: AuthenticatedActor, id: string, enabled: boolean) {
    await this.access.requireAdminPermission(actor, 'admin.settings.manage');
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Announcement not found');
    if (existing.status === AnnouncementStatus.ARCHIVED) throw new BadRequestException('Archived announcements cannot be re-enabled');
    if (existing.isEnabled === enabled) return this.adminDetail(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.announcement.update({ where: { id }, data: { isEnabled: enabled, updatedById: actor.userId } });
      await this.audit.record(
        {
          actorId: actor.userId,
          action: enabled ? 'announcement.enabled' : 'announcement.disabled',
          targetType: 'announcement',
          targetId: id,
          workspaceId: existing.workspaceId,
          metadata: { enabled },
        },
        tx,
      );
    });
    return this.adminDetail(id);
  }

  async archive(actor: AuthenticatedActor, id: string) {
    await this.access.requireAdminPermission(actor, 'admin.settings.manage');
    const existing = await this.prisma.announcement.findUnique({ where: { id } });
    if (!existing) throw new NotFoundException('Announcement not found');
    if (existing.status === AnnouncementStatus.ARCHIVED) return this.adminDetail(id);
    await this.prisma.$transaction(async (tx) => {
      await tx.announcement.update({
        where: { id },
        data: { status: AnnouncementStatus.ARCHIVED, isEnabled: false, updatedById: actor.userId },
      });
      await this.audit.record(
        {
          actorId: actor.userId,
          action: 'announcement.archived',
          targetType: 'announcement',
          targetId: id,
          workspaceId: existing.workspaceId,
          metadata: {},
        },
        tx,
      );
    });
    return this.adminDetail(id);
  }

  // ---- Subscriber delivery ----------------------------------------------------------

  private async workspacePlanKey(workspaceId: string): Promise<string | null> {
    const now = new Date();
    const subscription = await this.prisma.subscription.findFirst({
      where: {
        workspaceId,
        status: { in: ['TRIALING', 'ACTIVE', 'PAST_DUE'] },
        OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }],
      },
      orderBy: { createdAt: 'desc' },
      select: { plan: { select: { key: true } } },
    });
    if (subscription?.plan.key) return subscription.plan.key;
    const settings = await this.settings.getSystemSettings();
    return settings.freePlanEnabled ? FREE_PLAN_KEY : null;
  }

  private audienceClauses(workspaceId: string, planKey: string | null): Prisma.AnnouncementWhereInput[] {
    const clauses: Prisma.AnnouncementWhereInput[] = [
      { audience: AnnouncementAudience.ALL_USERS },
      { audience: AnnouncementAudience.SUBSCRIBERS },
      { audience: AnnouncementAudience.WORKSPACE, workspaceId },
    ];
    if (planKey) clauses.push({ audience: AnnouncementAudience.PLAN, planKey });
    return clauses;
  }

  private activeWhere(workspaceId: string, planKey: string | null): Prisma.AnnouncementWhereInput {
    const now = new Date();
    return {
      status: { in: [AnnouncementStatus.PUBLISHED, AnnouncementStatus.SCHEDULED] },
      isEnabled: true,
      AND: [
        { OR: [{ startsAt: null }, { startsAt: { lte: now } }] },
        { OR: [{ endsAt: null }, { endsAt: { gt: now } }] },
        { OR: this.audienceClauses(workspaceId, planKey) },
      ],
    };
  }

  async listForWorkspace(actor: AuthenticatedActor, workspaceId: string) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'workspace.view');
    const planKey = await this.workspacePlanKey(workspaceId);
    const items = await this.prisma.announcement.findMany({
      where: this.activeWhere(workspaceId, planKey),
      orderBy: { createdAt: 'desc' },
      take: 50,
    });
    if (!items.length) return { planKey, items: [] };
    const ids = items.map((item) => item.id);
    await this.prisma.announcementDelivery.createMany({
      data: ids.map((announcementId) => ({ announcementId, userId: actor.userId })),
      skipDuplicates: true,
    });
    const deliveries = await this.prisma.announcementDelivery.findMany({
      where: { userId: actor.userId, announcementId: { in: ids } },
    });
    const byAnnouncement = new Map(deliveries.map((delivery) => [delivery.announcementId, delivery]));
    return {
      planKey,
      items: items
        .filter((item) => !byAnnouncement.get(item.id)?.dismissedAt)
        .map((item) => {
          const delivery = byAnnouncement.get(item.id);
          return {
            ...serializeAnnouncement(item),
            deliveredAt: delivery?.deliveredAt ?? null,
            seenAt: delivery?.seenAt ?? null,
          };
        }),
    };
  }

  private async requireVisibleAnnouncement(workspaceId: string, announcementId: string, planKey: string | null) {
    const row = await this.prisma.announcement.findFirst({
      where: { AND: [{ id: announcementId }, this.activeWhere(workspaceId, planKey)] },
      select: { id: true, workspaceId: true },
    });
    if (!row) throw new NotFoundException('Announcement not found');
    return row;
  }

  async markSeen(actor: AuthenticatedActor, workspaceId: string, announcementId: string) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'workspace.view');
    const planKey = await this.workspacePlanKey(workspaceId);
    await this.requireVisibleAnnouncement(workspaceId, announcementId, planKey);
    const existing = await this.prisma.announcementDelivery.findUnique({
      where: { announcementId_userId: { announcementId, userId: actor.userId } },
    });
    const now = new Date();
    await this.prisma.announcementDelivery.upsert({
      where: { announcementId_userId: { announcementId, userId: actor.userId } },
      update: { seenAt: existing?.seenAt ?? now },
      create: { announcementId, userId: actor.userId, seenAt: now },
    });
    return { seen: true };
  }

  async dismiss(actor: AuthenticatedActor, workspaceId: string, announcementId: string) {
    await this.access.requireWorkspacePermission(actor, workspaceId, 'workspace.view');
    const planKey = await this.workspacePlanKey(workspaceId);
    await this.requireVisibleAnnouncement(workspaceId, announcementId, planKey);
    const existing = await this.prisma.announcementDelivery.findUnique({
      where: { announcementId_userId: { announcementId, userId: actor.userId } },
    });
    const now = new Date();
    await this.prisma.announcementDelivery.upsert({
      where: { announcementId_userId: { announcementId, userId: actor.userId } },
      update: { dismissedAt: existing?.dismissedAt ?? now },
      create: { announcementId, userId: actor.userId, dismissedAt: now },
    });
    return { dismissed: true };
  }
}
