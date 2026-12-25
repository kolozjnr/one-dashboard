import { BadRequestException, ConflictException, ForbiddenException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma, UserStatus, WorkspaceStatus } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { TenantAccessService } from '../permissions/tenant-access.service';
import { EntitlementsService } from '../billing/entitlements.service';
import { NotificationsService } from '../notifications/notifications.service';
import { effectiveStatus, monthlyRecurringAmount, serializePayment, serializeSubscription } from '../billing/billing.util';
import {
  METRIC_DEFINITIONS,
  METRIC_PLATFORMS,
  METRIC_PLATFORM_LABELS,
  isRegisteredMetric,
  metricIdsForPlatform,
  type MetricPlatform,
} from '../analytics/metric-registry';
import type { CreateProviderDto, GrantRoleDto, ListActivityLogsDto, ListSubscribersDto, ListUsersDto, SaveSettingsDto, UpdateProviderDto, UpdateSubscriberDto, UpdateSubscriberStatusDto, UpdateUserDto } from './admin.dto';
import type { AuthenticatedRequest } from '../auth/access-token.guard';

type Actor = AuthenticatedRequest['user'];

function round2(value: number): number {
  return Math.round(value * 100) / 100;
}

function platformForProviderKey(key: string): MetricPlatform | null {
  return (METRIC_PLATFORMS as readonly string[]).includes(key) ? (key as MetricPlatform) : null;
}

// Every account type any registered metric declares for this platform. This is the
// allow-list admins choose from — it can never introduce a type the analytics registry
// does not understand.
function accountTypesForPlatform(platform: MetricPlatform): string[] {
  const types = new Set<string>();
  for (const definition of METRIC_DEFINITIONS) {
    for (const accountType of definition.platformSupport[platform]?.accountTypes ?? []) types.add(accountType);
  }
  return [...types].sort();
}

// Platform administration. These endpoints are guarded by RequireAdminPermission on the
// controllers and re-check the same permission here (defense in depth). Platform roles
// are a separate system from workspace roles: only AdminMembership/AdminRole/AdminPermission
// records grant platform access, and no workspace record can elevate a user here.
@Injectable()
export class AdminService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: TenantAccessService,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
    private readonly entitlements: EntitlementsService,
  ) {}

  // ---- Platform overview -----------------------------------------------------------

  /**
   * One read-only snapshot of the platform. Subscriptions count only periods that are
   * still running, and MRR normalizes annual billing to a monthly figure so ARR is
   * always MRR × 12 — the same definitions used by billing reports.
   */
  async overview() {
    const now = new Date();
    const activeWhere: Prisma.SubscriptionWhereInput = {
      status: 'ACTIVE',
      OR: [{ currentPeriodEnd: null }, { currentPeriodEnd: { gt: now } }],
    };
    const [registeredUsers, subscribers, activeSubscriptions, pendingSubscriptions, cancelledSubscriptions, failedPayments, connectedAccounts, revenue, activeRows, recentActivities] = await Promise.all([
      this.prisma.user.count({ where: { deletedAt: null } }),
      this.prisma.workspace.count({ where: { deletedAt: null } }),
      this.prisma.subscription.count({ where: activeWhere }),
      this.prisma.subscription.count({ where: { status: 'PENDING' } }),
      this.prisma.subscription.count({ where: { status: 'CANCELED' } }),
      this.prisma.payment.count({ where: { status: 'FAILED' } }),
      this.prisma.connectedAccount.count({ where: { deletedAt: null } }),
      this.prisma.payment.aggregate({
        where: { status: { in: ['SUCCEEDED', 'PARTIALLY_REFUNDED', 'REFUNDED'] } },
        _sum: { amount: true, refundedAmount: true },
      }),
      this.prisma.subscription.findMany({ where: activeWhere, select: { interval: true, plan: { select: { amount: true, annualAmount: true } } } }),
      this.prisma.auditLog.findMany({
        orderBy: { createdAt: 'desc' },
        take: 10,
        select: {
          id: true,
          actorId: true,
          action: true,
          targetType: true,
          targetId: true,
          workspaceId: true,
          createdAt: true,
          actor: { select: { email: true } },
          workspace: { select: { name: true } },
        },
      }),
    ]);
    const grossRevenue = Number(revenue._sum.amount ?? 0);
    const refundedRevenue = Number(revenue._sum.refundedAmount ?? 0);
    const mrr = activeRows.reduce((total, row) => total + monthlyRecurringAmount(row.plan, row.interval), 0);
    return {
      registeredUsers,
      subscribers,
      activeSubscriptions,
      pendingSubscriptions,
      cancelledSubscriptions,
      failedPayments,
      connectedAccounts,
      revenue: round2(grossRevenue - refundedRevenue),
      grossRevenue: round2(grossRevenue),
      refundedRevenue: round2(refundedRevenue),
      mrr: round2(mrr),
      arr: round2(mrr * 12),
      recentActivities: recentActivities.map((entry) => ({
        id: entry.id,
        actorId: entry.actorId,
        actorEmail: entry.actor?.email ?? null,
        action: entry.action,
        targetType: entry.targetType,
        targetId: entry.targetId,
        workspaceId: entry.workspaceId,
        workspaceName: entry.workspace?.name ?? null,
        createdAt: entry.createdAt,
      })),
    };
  }

  // ---- Platform activity log ------------------------------------------------------

  /**
   * Paginated, read-only forensic trail. Only platform roles with dashboard access can
   * read it; filters are validated query input and never alter what is returned beyond
   * narrowing the same AuditLog table.
   */
  async listActivityLogs(actor: Actor, query: ListActivityLogsDto) {
    await this.access.requireAdminPermission(actor!, 'admin.dashboard.view');
    const q = query.q?.trim();
    const where: Prisma.AuditLogWhereInput = {
      ...(query.action ? { action: query.action } : {}),
      ...(query.actorId ? { actorId: query.actorId } : {}),
      ...(query.requestId ? { requestId: query.requestId.trim() } : {}),
      ...(query.ipAddress ? { ipAddress: query.ipAddress.trim() } : {}),
      ...(q
        ? {
            OR: [
              { action: { contains: q, mode: 'insensitive' } },
              { targetType: { contains: q, mode: 'insensitive' } },
              { targetId: { contains: q, mode: 'insensitive' } },
              { requestId: { contains: q, mode: 'insensitive' } },
              { ipAddress: { contains: q, mode: 'insensitive' } },
              { actor: { email: { contains: q, mode: 'insensitive' } } },
              { workspace: { name: { contains: q, mode: 'insensitive' } } },
            ],
          }
        : {}),
    };
    const skip = (query.page - 1) * query.limit;
    const [rows, total, actionRows, actorRows] = await Promise.all([
      this.prisma.auditLog.findMany({
        where,
        include: {
          actor: { select: { id: true, email: true, profile: { select: { displayName: true } } } },
          workspace: { select: { id: true, name: true } },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.auditLog.count({ where }),
      this.prisma.auditLog.findMany({ distinct: ['action'], select: { action: true }, orderBy: { action: 'asc' } }),
      this.prisma.auditLog.findMany({
        where: { actorId: { not: null } },
        distinct: ['actorId'],
        orderBy: { actorId: 'asc' },
        take: 100,
        select: { actorId: true, actor: { select: { email: true, profile: { select: { displayName: true } } } } },
      }),
    ]);
    return {
      items: rows.map((row) => ({
        id: row.id,
        action: row.action,
        targetType: row.targetType,
        targetId: row.targetId,
        workspaceId: row.workspaceId,
        workspaceName: row.workspace?.name ?? null,
        actorId: row.actorId,
        actorEmail: row.actor?.email ?? null,
        actorName: row.actor?.profile?.displayName ?? null,
        metadata: row.metadata,
        requestId: row.requestId ?? null,
        ipAddress: row.ipAddress ?? null,
        createdAt: row.createdAt,
      })),
      total,
      page: query.page,
      limit: query.limit,
      actions: actionRows.map((row) => row.action),
      actors: actorRows
        .filter((row) => row.actorId && row.actor)
        .map((row) => ({ id: row.actorId!, email: row.actor!.email, name: row.actor!.profile?.displayName ?? null })),
    };
  }

  // ---- Platform roles --------------------------------------------------------------

  async listRoles() {
    const roles = await this.prisma.adminRole.findMany({
      include: { permissions: { include: { permission: true } }, _count: { select: { memberships: true } } },
      orderBy: { name: 'asc' },
    });
    return roles.map((role) => ({ key: role.key, name: role.name, description: role.description, permissions: role.permissions.map((grant) => grant.permission.key), members: role._count.memberships }));
  }

  /**
   * Platform administrators with their current roles. This is a read model over
   * AdminMembership; changes still go through grantRole/revokeRole so escalation checks
   * and audit logging are never bypassed.
   */
  async listAdmins(actor: Actor) {
    await this.access.requireAdminPermission(actor!, 'admin.users.view');
    const memberships = await this.prisma.adminMembership.findMany({
      include: {
        user: { include: { profile: true } },
        role: true,
      },
      orderBy: { grantedAt: 'asc' },
    });
    return memberships
      .filter((membership) => membership.user.deletedAt === null)
      .map((membership) => ({
        userId: membership.userId,
        email: membership.user.email,
        name: membership.user.profile?.displayName ?? null,
        status: membership.user.status,
        lastLoginAt: membership.user.lastLoginAt,
        role: { key: membership.role.key, name: membership.role.name },
        grantedAt: membership.grantedAt,
      }));
  }

  // Grants or changes a user's platform role. Escalation guards: only Super Admins may
  // grant the Super Admin role, an admin can never grant a role holding permissions they
  // do not hold themselves, and nobody may change their own platform role.
  async grantRole(actor: Actor, targetUserId: string, input: GrantRoleDto) {
    const [targetRole, targetUser, previous] = await Promise.all([
      this.prisma.adminRole.findUnique({ where: { key: input.roleKey }, include: { permissions: { include: { permission: true } } } }),
      this.prisma.user.findFirst({ where: { id: targetUserId, deletedAt: null }, select: { id: true } }),
      this.prisma.adminMembership.findUnique({ where: { userId: targetUserId }, include: { role: true } }),
    ]);
    if (!targetUser) throw new NotFoundException('User not found');
    if (!targetRole) throw new NotFoundException('Platform role not found');
    if (targetUserId === actor!.userId) throw new ForbiddenException('You cannot change your own platform role');
    const actorMembership = await this.access.requireAdminPermission(actor!, 'admin.users.manage');
    if (targetRole.key === 'super-admin' && actorMembership.role.key !== 'super-admin') {
      throw new ForbiddenException('Only Super Admins can grant the Super Admin role');
    }
    if (previous?.role.key === 'super-admin' && actorMembership.role.key !== 'super-admin') {
      throw new ForbiddenException('Only Super Admins can modify Super Admin roles');
    }
    const held = new Set(actorMembership.role.permissions.map((grant) => grant.permission.key));
    const requested = targetRole.permissions.map((grant) => grant.permission.key);
    if (requested.some((key) => !held.has(key))) throw new ForbiddenException('Cannot grant a role with permissions you do not have');
    if (previous?.roleId === targetRole.id) return { granted: false, role: { key: targetRole.key, name: targetRole.name } };
    const membership = await this.prisma.$transaction(async (tx) => {
      const row = await tx.adminMembership.upsert({
        where: { userId: targetUserId },
        update: { roleId: targetRole.id, grantedAt: new Date() },
        create: { userId: targetUserId, roleId: targetRole.id },
        include: { role: true },
      });
      await this.audit.record({
        actorId: actor!.userId,
        action: previous ? 'admin_role.changed' : 'admin_role.granted',
        targetType: 'admin_membership',
        targetId: targetUserId,
        metadata: { role: targetRole.key, ...(previous ? { previousRole: previous.role.key } : {}) },
      }, tx);
      return row;
    });
    return { granted: true, role: { key: membership.role.key, name: membership.role.name } };
  }

  async revokeRole(actor: Actor, targetUserId: string) {
    await this.access.requireAdminPermission(actor!, 'admin.users.manage');
    const target = await this.prisma.adminMembership.findUnique({ where: { userId: targetUserId }, include: { role: { include: { permissions: { include: { permission: true } } } } } });
    if (!target) throw new NotFoundException('User does not have a platform role');
    if (targetUserId === actor!.userId) throw new ForbiddenException('You cannot change your own platform role');
    const actorMembership = await this.access.requireAdminPermission(actor!, 'admin.users.manage');
    if (target.role.key === 'super-admin' && actorMembership.role.key !== 'super-admin') {
      throw new ForbiddenException('Only Super Admins can modify Super Admin roles');
    }
    const held = new Set(actorMembership.role.permissions.map((grant) => grant.permission.key));
    if (target.role.permissions.some((grant) => !held.has(grant.permission.key))) {
      throw new ForbiddenException('Cannot modify a role with permissions you do not have');
    }
    await this.prisma.$transaction(async (tx) => {
      await tx.adminMembership.delete({ where: { userId: targetUserId } });
      await this.audit.record({ actorId: actor!.userId, action: 'admin_role.revoked', targetType: 'admin_membership', targetId: targetUserId, metadata: { role: target.role.key } }, tx);
    });
    return { revoked: true };
  }

  // ---- Users ----------------------------------------------------------------------

  async listUsers(query: ListUsersDto) {
    const where: Prisma.UserWhereInput = {
      deletedAt: null,
      ...(query.q
        ? { OR: [{ email: { contains: query.q, mode: 'insensitive' } }, { profile: { displayName: { contains: query.q, mode: 'insensitive' } } }] }
        : {}),
      ...(query.status ? { status: query.status } : {}),
    };
    const skip = (query.page - 1) * query.limit;
    const [rows, total] = await Promise.all([
      this.prisma.user.findMany({
        where,
        include: { profile: true, adminMembership: { include: { role: true } }, _count: { select: { memberships: { where: { status: 'ACTIVE' } } } } },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.user.count({ where }),
    ]);
    return {
      items: rows.map((user) => ({
        id: user.id,
        email: user.email,
        name: user.profile?.displayName ?? null,
        status: user.status,
        emailVerified: Boolean(user.emailVerifiedAt),
        lastLoginAt: user.lastLoginAt,
        createdAt: user.createdAt,
        workspaces: user._count.memberships,
        platformRole: user.adminMembership?.role.key ?? null,
        platformRoleName: user.adminMembership?.role.name ?? null,
      })),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async getUser(userId: string) {
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      include: {
        profile: true,
        adminMembership: { include: { role: true } },
        memberships: { where: { status: { in: ['ACTIVE', 'SUSPENDED'] } }, include: { workspace: { select: { id: true, name: true, slug: true } }, roles: { include: { role: true } } }, orderBy: { joinedAt: 'asc' } },
      },
    });
    if (!user) throw new NotFoundException('User not found');
    const activity = await this.prisma.auditLog.findMany({
      where: { OR: [{ actorId: userId }, { targetType: 'user', targetId: userId }] },
      orderBy: { createdAt: 'desc' },
      take: 20,
      select: { id: true, action: true, targetType: true, targetId: true, workspaceId: true, createdAt: true },
    });
    return {
      id: user.id,
      email: user.email,
      name: user.profile?.displayName ?? null,
      status: user.status,
      emailVerified: Boolean(user.emailVerifiedAt),
      lastLoginAt: user.lastLoginAt,
      createdAt: user.createdAt,
      platformRole: user.adminMembership ? { key: user.adminMembership.role.key, name: user.adminMembership.role.name } : null,
      workspaces: user.memberships.map((membership) => ({ id: membership.workspace.id, name: membership.workspace.name, status: membership.status, joinedAt: membership.joinedAt, roles: membership.roles.map((grant) => grant.role.name) })),
      activity,
    };
  }

  async updateUser(actor: Actor, userId: string, input: UpdateUserDto) {
    await this.access.requireAdminPermission(actor!, 'admin.users.manage');
    // Disabling an account is a suspension and carries its own permission; editing an
    // account must never be a back door around `admin.users.suspend`.
    if (input.status === UserStatus.DISABLED) {
      await this.access.requireAdminPermission(actor!, 'admin.users.suspend');
    }
    const user = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null }, select: { id: true, status: true } });
    if (!user) throw new NotFoundException('User not found');
    if (input.status === UserStatus.DISABLED && userId === actor!.userId) throw new ForbiddenException('You cannot disable your own account');
    const data: Prisma.UserUpdateInput = {};
    if (input.status !== undefined) data.status = input.status;
    if (input.emailVerified !== undefined) data.emailVerifiedAt = input.emailVerified ? new Date() : null;
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.user.update({ where: { id: userId }, data, select: { id: true, status: true, emailVerifiedAt: true } });
      await this.audit.record({ actorId: actor!.userId, action: 'user.updated', targetType: 'user', targetId: userId, metadata: { fields: Object.keys(input), previousStatus: user.status, status: row.status } }, tx);
      return row;
    });
    return { id: updated.id, status: updated.status, emailVerified: Boolean(updated.emailVerifiedAt) };
  }

  async suspendUser(actor: Actor, userId: string) {
    await this.access.requireAdminPermission(actor!, 'admin.users.suspend');
    if (userId === actor!.userId) throw new ForbiddenException('You cannot suspend your own account');
    const user = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null }, select: { id: true, status: true } });
    if (!user) throw new NotFoundException('User not found');
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { status: UserStatus.DISABLED } });
      await tx.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
      await this.audit.record({ actorId: actor!.userId, action: 'user.suspended', targetType: 'user', targetId: userId, metadata: { previousStatus: user.status } }, tx);
    });
    return { suspended: true };
  }

  async reactivateUser(actor: Actor, userId: string) {
    await this.access.requireAdminPermission(actor!, 'admin.users.manage');
    const user = await this.prisma.user.findFirst({ where: { id: userId, deletedAt: null }, select: { id: true, status: true } });
    if (!user) throw new NotFoundException('User not found');
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({ where: { id: userId }, data: { status: UserStatus.ACTIVE } });
      await this.audit.record({ actorId: actor!.userId, action: 'user.reactivated', targetType: 'user', targetId: userId, metadata: { previousStatus: user.status } }, tx);
    });
    return { reactivated: true };
  }

  /**
   * Retention-policy deletion. Financial and audit records referencing the user must be
   * preserved, so the account row is anonymized in place: login credentials are made
   * unusable, personal profile fields are cleared, every session and outstanding token is
   * revoked, and the row is soft-deleted. Platform roles must be revoked first, and an
   * administrator can never delete their own account.
   */
  async anonymizeUser(actor: Actor, userId: string, reason?: string) {
    await this.access.requireAdminPermission(actor!, 'admin.users.delete');
    if (userId === actor!.userId) throw new ForbiddenException('You cannot delete your own account');
    const user = await this.prisma.user.findFirst({
      where: { id: userId, deletedAt: null },
      select: {
        id: true,
        deletionRequestedAt: true,
        adminMembership: { select: { role: { select: { key: true } } } },
        _count: { select: { ownedWorkspaces: true, memberships: true } },
      },
    });
    if (!user) throw new NotFoundException('User not found');
    if (user.adminMembership) throw new ForbiddenException('Revoke the platform role before deleting this user');
    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.user.update({
        where: { id: userId },
        data: {
          email: `deleted-${userId}@anonymized.invalid`,
          passwordHash: '!anonymized',
          status: UserStatus.DISABLED,
          emailVerifiedAt: null,
          lastLoginAt: null,
          deletedAt: now,
          deletionRequestedAt: user.deletionRequestedAt ?? now,
          deletionScheduledFor: null,
        },
      });
      await tx.userProfile.updateMany({
        where: { userId },
        data: { displayName: null, avatarUrl: null, timezone: 'UTC', locale: 'en', preferences: Prisma.DbNull },
      });
      await tx.userSession.updateMany({ where: { userId, revokedAt: null }, data: { revokedAt: now } });
      await tx.authToken.updateMany({ where: { userId, consumedAt: null }, data: { consumedAt: now } });
      await tx.adminMembership.deleteMany({ where: { userId } });
      await this.audit.record({
        actorId: actor!.userId,
        action: 'user.deleted',
        targetType: 'user',
        targetId: userId,
        metadata: { mode: 'anonymized', reason: reason?.trim() || null, retainedWorkspaces: user._count.ownedWorkspaces, retainedMemberships: user._count.memberships },
      }, tx);
    });
    return { deleted: true, mode: 'anonymized' as const, userId };
  }

  // ---- Subscribers (workspaces) ----------------------------------------------------

  async listSubscribers(query: ListSubscribersDto) {
    const subscriptionFilters: Prisma.SubscriptionWhereInput[] = [];
    if (query.planKey) subscriptionFilters.push({ plan: { key: query.planKey } });
    if (query.status) subscriptionFilters.push({ status: query.status });
    const where: Prisma.WorkspaceWhereInput = {
      deletedAt: null,
      ...(query.workspaceStatus ? { status: query.workspaceStatus } : {}),
      ...(query.q
        ? { OR: [{ name: { contains: query.q, mode: 'insensitive' } }, { slug: { contains: query.q, mode: 'insensitive' } }, { owner: { email: { contains: query.q, mode: 'insensitive' } } }] }
        : {}),
      ...(subscriptionFilters.length ? { subscriptions: { some: { AND: subscriptionFilters } } } : {}),
    };
    const skip = (query.page - 1) * query.limit;
    const [rows, total] = await Promise.all([
      this.prisma.workspace.findMany({
        where,
        include: {
          owner: { include: { profile: true } },
          _count: { select: { memberships: { where: { status: 'ACTIVE' } }, connectedAccounts: { where: { deletedAt: null } } } },
          subscriptions: { include: { plan: true }, orderBy: { createdAt: 'desc' }, take: 1 },
        },
        orderBy: { createdAt: 'desc' },
        skip,
        take: query.limit,
      }),
      this.prisma.workspace.count({ where }),
    ]);
    return {
      items: rows.map((workspace) => {
        const subscription = workspace.subscriptions[0];
        return {
          id: workspace.id,
          name: workspace.name,
          slug: workspace.slug,
          status: workspace.status,
          ownerEmail: workspace.owner.email,
          ownerName: workspace.owner.profile?.displayName ?? workspace.owner.email,
          createdAt: workspace.createdAt,
          members: workspace._count.memberships,
          connectedAccounts: workspace._count.connectedAccounts,
          plan: subscription?.plan.name ?? 'Free',
          planKey: subscription?.plan.key ?? 'free',
          cycle: subscription?.interval ?? null,
          subscriptionStatus: subscription ? effectiveStatus(subscription) : 'NONE',
        };
      }),
      total,
      page: query.page,
      limit: query.limit,
    };
  }

  async getSubscriber(actor: Actor, workspaceId: string) {
    await this.access.requireAdminPermission(actor!, 'admin.subscribers.view');
    // Payment rows are financial data: support agents can see the subscriber without
    // them; only holders of `admin.payments.view` get the payment history.
    const canViewPayments = await this.access.requireAdminPermission(actor!, 'admin.payments.view').then(() => true, () => false);
    const workspace = await this.prisma.workspace.findFirst({
      where: { id: workspaceId, deletedAt: null },
      include: {
        owner: { include: { profile: true } },
        memberships: { where: { status: { in: ['ACTIVE', 'SUSPENDED'] } }, include: { user: { include: { profile: true } }, roles: { include: { role: true } } }, orderBy: { joinedAt: 'asc' } },
        subscriptions: { include: { plan: { include: { features: true } } }, orderBy: { createdAt: 'desc' }, take: 1 },
      },
    });
    if (!workspace) throw new NotFoundException('Subscriber not found');
    const [usage, activity, connectedAccounts] = await Promise.all([
      this.entitlements.usage(workspaceId),
      this.prisma.auditLog.findMany({ where: { workspaceId }, orderBy: { createdAt: 'desc' }, take: 20, select: { id: true, actorId: true, action: true, targetType: true, targetId: true, createdAt: true } }),
      this.prisma.connectedAccount.findMany({
        where: { workspaceId, deletedAt: null },
        select: { id: true, displayName: true, username: true, accountType: true, status: true, lastSyncedAt: true, provider: { select: { key: true, name: true } } },
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const payments = canViewPayments
      ? await this.prisma.payment.findMany({
          where: { workspaceId },
          include: { subscription: { select: { plan: { select: { key: true, name: true } } } } },
          orderBy: { createdAt: 'desc' },
          take: 10,
        })
      : [];
    const subscription = workspace.subscriptions[0];
    return {
      id: workspace.id,
      name: workspace.name,
      slug: workspace.slug,
      status: workspace.status,
      createdAt: workspace.createdAt,
      owner: { id: workspace.owner.id, email: workspace.owner.email, name: workspace.owner.profile?.displayName ?? null },
      subscription: subscription ? serializeSubscription(subscription) : null,
      usage,
      members: workspace.memberships.map((membership) => ({ id: membership.id, userId: membership.userId, email: membership.user.email, name: membership.user.profile?.displayName ?? membership.user.email, status: membership.status, roles: membership.roles.map((grant) => grant.role.name) })),
      payments: canViewPayments ? payments.map((payment) => ({ ...serializePayment(payment), planKey: payment.subscription.plan.key, planName: payment.subscription.plan.name })) : null,
      paymentsRestricted: !canViewPayments,
      connectedAccounts,
      activity,
    };
  }

  async updateSubscriberStatus(actor: Actor, workspaceId: string, input: UpdateSubscriberStatusDto) {
    await this.access.requireAdminPermission(actor!, 'admin.subscribers.manage');
    const workspace = await this.prisma.workspace.findFirst({ where: { id: workspaceId, deletedAt: null }, select: { id: true, name: true, status: true } });
    if (!workspace) throw new NotFoundException('Subscriber not found');
    if (workspace.status === input.status) return { id: workspace.id, status: workspace.status, changed: false };
    await this.prisma.$transaction(async (tx) => {
      await tx.workspace.update({ where: { id: workspaceId }, data: { status: input.status } });
      await this.audit.record({
        workspaceId,
        actorId: actor!.userId,
        action: input.status === WorkspaceStatus.SUSPENDED ? 'workspace.suspended' : 'workspace.reactivated',
        targetType: 'workspace',
        targetId: workspaceId,
        metadata: { previousStatus: workspace.status, reason: input.reason?.trim() || null },
      }, tx);
    });
    return { id: workspace.id, status: input.status, changed: true };
  }

  async updateSubscriber(actor: Actor, workspaceId: string, input: UpdateSubscriberDto) {
    await this.access.requireAdminPermission(actor!, 'admin.subscribers.manage');
    const workspace = await this.prisma.workspace.findFirst({ where: { id: workspaceId, deletedAt: null }, select: { id: true, name: true } });
    if (!workspace) throw new NotFoundException('Subscriber not found');
    const updated = await this.prisma.$transaction(async (tx) => {
      const row = await tx.workspace.update({ where: { id: workspaceId }, data: { name: input.name.trim() }, select: { id: true, name: true } });
      await this.audit.record({ workspaceId, actorId: actor!.userId, action: 'workspace.updated', targetType: 'workspace', targetId: workspaceId, metadata: { scope: 'admin', name: row.name } }, tx);
      return row;
    });
    return updated;
  }

  async deleteSubscriber(actor: Actor, workspaceId: string) {
    await this.access.requireAdminPermission(actor!, 'admin.subscribers.manage');
    const workspace = await this.prisma.workspace.findFirst({ where: { id: workspaceId, deletedAt: null }, select: { id: true, name: true } });
    if (!workspace) throw new NotFoundException('Subscriber not found');
    await this.prisma.$transaction(async (tx) => {
      await tx.workspace.update({ where: { id: workspaceId }, data: { deletedAt: new Date() } });
      await this.audit.record({ workspaceId, actorId: actor!.userId, action: 'workspace.deleted', targetType: 'workspace', targetId: workspaceId, metadata: { name: workspace.name } }, tx);
    });
    return { deleted: true };
  }

  // ---- Platform integrations -------------------------------------------------------

  async listProviders() {
    const providers = await this.prisma.integrationProvider.findMany({
      include: { _count: { select: { accounts: { where: { deletedAt: null } } } } },
      orderBy: { name: 'asc' },
    });
    return providers.map((provider) => ({ id: provider.id, key: provider.key, name: provider.name, category: provider.category, platform: platformForProviderKey(provider.key), isEnabled: provider.isEnabled, config: provider.config, accounts: provider._count.accounts, updatedAt: provider.updatedAt }));
  }

  async getProvider(providerId: string) {
    const provider = await this.prisma.integrationProvider.findUnique({
      where: { id: providerId },
      include: { _count: { select: { accounts: { where: { deletedAt: null } } } } },
    });
    if (!provider) throw new NotFoundException('Provider not found');
    const platform = platformForProviderKey(provider.key);
    const config = (provider.config as Record<string, unknown> | null) ?? {};
    const supportedAccountTypes = platform ? accountTypesForPlatform(platform) : [];
    const availableMetrics = platform ? metricIdsForPlatform(platform) : [];
    const selectedAccountTypes = Array.isArray(config.supportedAccountTypes) ? config.supportedAccountTypes.filter((value): value is string => typeof value === 'string') : [];
    const enabledMetrics = Array.isArray(config.enabledMetrics) ? config.enabledMetrics.filter((value): value is string => typeof value === 'string') : [];
    const runtimeConfigured = Array.isArray(config.scopes) ? config.scopes.length > 0 : Object.keys(config).length > 0;
    return {
      id: provider.id,
      key: provider.key,
      name: provider.name,
      category: provider.category,
      platform,
      platformLabel: platform ? METRIC_PLATFORM_LABELS[platform] : provider.name,
      isEnabled: provider.isEnabled,
      config: provider.config,
      accounts: provider._count.accounts,
      updatedAt: provider.updatedAt,
      supportedAccountTypes,
      selectedAccountTypes,
      availableMetrics,
      enabledMetrics,
      configuration: {
        enabled: provider.isEnabled,
        runtimeConfigured,
        accountTypesConfigured: selectedAccountTypes.length > 0,
        metricsConfigured: enabledMetrics.length > 0,
      },
    };
  }

  async setProviderEnabled(actor: Actor, providerId: string, isEnabled: boolean) {
    await this.access.requireAdminPermission(actor!, 'admin.integrations.manage');
    const provider = await this.prisma.integrationProvider.findUnique({ where: { id: providerId }, select: { id: true, key: true } });
    if (!provider) throw new NotFoundException('Provider not found');
    await this.prisma.$transaction(async (tx) => {
      await tx.integrationProvider.update({ where: { id: providerId }, data: { isEnabled } });
      await this.audit.record({ actorId: actor!.userId, action: isEnabled ? 'integration.enabled' : 'integration.disabled', targetType: 'integration_provider', targetId: providerId, metadata: { key: provider.key } }, tx);
    });
    return this.getProvider(providerId);
  }

  /** Supported account types are stored in the provider config, validated against the metric registry. */
  async setProviderAccountTypes(actor: Actor, providerId: string, accountTypes: string[]) {
    await this.access.requireAdminPermission(actor!, 'admin.integrations.manage');
    const provider = await this.requireProviderRow(providerId);
    const platform = platformForProviderKey(provider.key);
    if (!platform) throw new BadRequestException({ code: 'UNSUPPORTED_PLATFORM', message: 'This integration has no registered account types', details: [] });
    const allowed = new Set(accountTypesForPlatform(platform));
    const requested = [...new Set(accountTypes.map((value) => value.trim().toLowerCase()).filter(Boolean))];
    const unknown = requested.filter((value) => !allowed.has(value));
    if (unknown.length) throw new BadRequestException({ code: 'UNKNOWN_ACCOUNT_TYPE', message: 'One or more account types are not supported by this platform', details: unknown.map((field) => ({ field, message: 'unsupported account type' })) });
    const config = { ...((provider.config as Record<string, unknown> | null) ?? {}), supportedAccountTypes: requested };
    await this.prisma.$transaction(async (tx) => {
      await tx.integrationProvider.update({ where: { id: providerId }, data: { config: config as Prisma.InputJsonValue } });
      await this.audit.record({ actorId: actor!.userId, action: 'integration.account_types_updated', targetType: 'integration_provider', targetId: providerId, metadata: { key: provider.key, accountTypes: requested } }, tx);
    });
    return this.getProvider(providerId);
  }

  /** Enabled metrics are stored in the provider config; every id must exist for the platform. */
  async setProviderMetrics(actor: Actor, providerId: string, metrics: string[]) {
    await this.access.requireAdminPermission(actor!, 'admin.integrations.manage');
    const provider = await this.requireProviderRow(providerId);
    const platform = platformForProviderKey(provider.key);
    if (!platform) throw new BadRequestException({ code: 'UNSUPPORTED_PLATFORM', message: 'This integration has no registered metrics', details: [] });
    const available = new Set(metricIdsForPlatform(platform));
    const requested = [...new Set(metrics.map((value) => value.trim()).filter(Boolean))];
    const unknown = requested.filter((value) => !isRegisteredMetric(value) || !available.has(value));
    if (unknown.length) throw new BadRequestException({ code: 'UNKNOWN_METRIC', message: 'One or more metrics are not available for this platform', details: unknown.map((field) => ({ field, message: 'unsupported metric' })) });
    const config = { ...((provider.config as Record<string, unknown> | null) ?? {}), enabledMetrics: requested };
    await this.prisma.$transaction(async (tx) => {
      await tx.integrationProvider.update({ where: { id: providerId }, data: { config: config as Prisma.InputJsonValue } });
      await this.audit.record({ actorId: actor!.userId, action: 'integration.metrics_updated', targetType: 'integration_provider', targetId: providerId, metadata: { key: provider.key, metrics: requested } }, tx);
    });
    return this.getProvider(providerId);
  }

  /** Observed capability availability across every connected account using this provider. */
  async providerCapabilities(providerId: string) {
    const provider = await this.requireProviderRow(providerId);
    const platform = platformForProviderKey(provider.key);
    const [availability, observed, accounts] = await Promise.all([
      this.prisma.accountMetricCapability.groupBy({ by: ['availability'], where: { providerId }, _count: { _all: true } }),
      this.prisma.accountMetricCapability.findMany({ where: { providerId }, distinct: ['metricId'], select: { metricId: true } }),
      this.prisma.connectedAccount.groupBy({ by: ['status'], where: { providerId, deletedAt: null }, _count: { _all: true } }),
    ]);
    const config = (provider.config as Record<string, unknown> | null) ?? {};
    return {
      providerId,
      key: provider.key,
      platform,
      availability: Object.fromEntries(availability.map((row) => [row.availability, row._count._all])),
      observedMetrics: observed.map((row) => row.metricId).sort(),
      availableMetrics: platform ? metricIdsForPlatform(platform) : [],
      enabledMetrics: Array.isArray(config.enabledMetrics) ? config.enabledMetrics : [],
      accountsByStatus: Object.fromEntries(accounts.map((row) => [row.status, row._count._all])),
    };
  }

  private async requireProviderRow(providerId: string) {
    const provider = await this.prisma.integrationProvider.findUnique({ where: { id: providerId }, select: { id: true, key: true, config: true } });
    if (!provider) throw new NotFoundException('Provider not found');
    return provider;
  }

  async createProvider(actor: Actor, input: CreateProviderDto) {
    await this.access.requireAdminPermission(actor!, 'admin.integrations.manage');
    const key = input.key.toLowerCase();
    const existing = await this.prisma.integrationProvider.findUnique({ where: { key }, select: { id: true } });
    if (existing) throw new ConflictException('A provider with this key already exists');
    const provider = await this.prisma.$transaction(async (tx) => {
      const row = await tx.integrationProvider.create({ data: { key, name: input.name.trim(), category: input.category.trim(), isEnabled: input.isEnabled ?? false, config: input.config as Prisma.InputJsonValue } });
      await this.audit.record({ actorId: actor!.userId, action: 'integration.created', targetType: 'integration_provider', targetId: row.id, metadata: { key } }, tx);
      return row;
    });
    return { id: provider.id, key: provider.key, name: provider.name, category: provider.category, isEnabled: provider.isEnabled };
  }

  async updateProvider(actor: Actor, providerId: string, input: UpdateProviderDto) {
    await this.access.requireAdminPermission(actor!, 'admin.integrations.manage');
    const existing = await this.prisma.integrationProvider.findUnique({ where: { id: providerId }, select: { id: true, config: true } });
    if (!existing) throw new NotFoundException('Provider not found');
    const data: Prisma.IntegrationProviderUpdateInput = {};
    if (input.name !== undefined) data.name = input.name.trim();
    if (input.category !== undefined) data.category = input.category.trim();
    if (input.isEnabled !== undefined) data.isEnabled = input.isEnabled;
    // Merge (rather than replace) config so the account-type and metric selections set
    // through the dedicated routes survive an edit of unrelated keys.
    if (input.config !== undefined) data.config = { ...((existing.config as Record<string, unknown> | null) ?? {}), ...input.config } as Prisma.InputJsonValue;
    const provider = await this.prisma.$transaction(async (tx) => {
      const row = await tx.integrationProvider.update({ where: { id: providerId }, data });
      await this.audit.record({ actorId: actor!.userId, action: 'integration.updated', targetType: 'integration_provider', targetId: providerId, metadata: { fields: Object.keys(input) } }, tx);
      return row;
    });
    return { id: provider.id, key: provider.key, name: provider.name, category: provider.category, isEnabled: provider.isEnabled, config: provider.config };
  }

  // ---- Platform settings -----------------------------------------------------------

  async listSettings() {
    const settings = await this.prisma.systemSetting.findMany({ orderBy: { key: 'asc' } });
    return settings.map((setting) => ({ key: setting.key, value: setting.value, updatedAt: setting.updatedAt }));
  }

  async saveSettings(actor: Actor, input: SaveSettingsDto) {
    await this.access.requireAdminPermission(actor!, 'admin.settings.manage');
    const keys = [...new Set(input.settings.map((setting) => setting.key))];
    if (!keys.length) return this.listSettings();
    await this.prisma.$transaction(async (tx) => {
      for (const setting of input.settings) {
        await tx.systemSetting.upsert({ where: { key: setting.key }, update: { value: setting.value as Prisma.InputJsonValue }, create: { key: setting.key, value: setting.value as Prisma.InputJsonValue } });
      }
      await this.audit.record({ actorId: actor!.userId, action: 'settings.updated', targetType: 'system_setting', targetId: keys.join(',').slice(0, 180), metadata: { keys } }, tx);
    });
    return this.listSettings();
  }

}
