'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { AdminService } = require('../dist/modules/admin/admin.service.js');
const { CouponsService, assertCouponShape } = require('../dist/modules/billing/coupons.service.js');
const { PlansService } = require('../dist/modules/billing/plans.service.js');
const { SubscriptionsService } = require('../dist/modules/billing/subscriptions.service.js');
const { PaymentsService } = require('../dist/modules/payments/payments.service.js');
const { TenantAccessService } = require('../dist/modules/permissions/tenant-access.service.js');

const actor = { userId: '33333333-3333-4333-8333-333333333333' };
const otherUserId = '44444444-4444-4444-8444-444444444444';
const couponId = '55555555-5555-4555-8555-555555555555';
const workspaceId = '22222222-2222-4222-8222-222222222222';
const paymentId = '66666666-6666-4666-8666-666666666666';
const now = new Date('2026-01-01T10:00:00.000Z');

function couponRow(overrides = {}) {
  return {
    id: couponId,
    code: 'WELCOME20',
    type: 'PERCENTAGE',
    percentOff: 20,
    amountOff: null,
    currency: null,
    maxRedemptions: 100,
    redemptionCount: 0,
    startsAt: null,
    expiresAt: null,
    isActive: true,
    createdAt: now,
    updatedAt: now,
    ...overrides,
  };
}

function buildAdmin(overrides = {}) {
  const calls = { audits: [], updates: [] };
  const prisma = {
    user: { count: async () => 12, update: async (args) => { calls.updates.push(['user.update', args]); return { id: otherUserId }; } },
    userProfile: { updateMany: async (args) => { calls.updates.push(['userProfile.updateMany', args]); return { count: 1 }; } },
    userSession: { updateMany: async (args) => { calls.updates.push(['userSession.updateMany', args]); return { count: 1 }; } },
    authToken: { updateMany: async (args) => { calls.updates.push(['authToken.updateMany', args]); return { count: 0 }; } },
    adminMembership: { deleteMany: async (args) => { calls.updates.push(['adminMembership.deleteMany', args]); return { count: 0 }; } },
    workspace: {
      count: async () => 5,
      findFirst: async () => ({ id: workspaceId, name: 'Acme', status: 'ACTIVE' }),
      update: async (args) => { calls.updates.push(['workspace.update', args]); return { id: workspaceId, status: args.data.status }; },
    },
    subscription: {
      count: async ({ where }) => (where.status === 'ACTIVE' ? 3 : where.status === 'PENDING' ? 2 : 1),
      findMany: async () => [
        { interval: 'MONTHLY', plan: { amount: 19, annualAmount: null } },
        { interval: 'YEARLY', plan: { amount: 120, annualAmount: 1200 } },
      ],
    },
    payment: {
      count: async () => 4,
      aggregate: async () => ({ _sum: { amount: 1000, refundedAmount: 100 } }),
    },
    connectedAccount: { count: async () => 7 },
    auditLog: {
      create: async (args) => { calls.audits.push(args); return {}; },
      findMany: async () => [
        { id: 'log-1', actorId: actor.userId, action: 'user.updated', targetType: 'user', targetId: otherUserId, workspaceId: null, createdAt: now, actor: { email: 'admin@example.com' }, workspace: null },
      ],
    },
    integrationProvider: {
      findUnique: async () => ({ id: 'provider-1', key: 'instagram', name: 'Instagram', category: 'social', isEnabled: true, config: { scopes: ['instagram_basic'] }, _count: { accounts: 2 } }),
      update: async (args) => { calls.updates.push(['integrationProvider.update', args]); return { id: 'provider-1' }; },
    },
    coupon: { create: async (args) => { calls.couponCreated = args; return couponRow(args.data); } },
    ...overrides.prisma,
  };
  prisma.$transaction = async (fn) => fn(prisma);
  const access = {
    requireAdminPermission: async (_actor, key) => { calls.permission = key; return {}; },
    ...overrides.access,
  };
  const audit = { record: async (entry) => { calls.audits.push(entry); } };
  const service = new AdminService(prisma, access, audit, { emit: async () => ({}) }, { usage: async () => ({}) });
  return { service, calls, prisma };
}

function buildCoupons(overrides = {}) {
  const calls = { audits: [], created: [], updates: [], deletes: [] };
  const prisma = {
    coupon: {
      findUnique: async () => null,
      create: async (args) => { calls.created.push(args); return couponRow(args.data); },
      update: async (args) => { calls.updates.push(args); return couponRow({ ...args.data, id: couponId }); },
      delete: async (args) => { calls.deletes.push(args); return {}; },
    },
    couponRedemption: {
      findMany: async () => [],
      count: async () => 0,
    },
    ...overrides.prisma,
  };
  prisma.$transaction = async (fn) => fn(prisma);
  const access = { requireAdminPermission: async (_actor, key) => { calls.permission = key; return {}; } };
  const audit = { record: async (entry) => { calls.audits.push(entry); } };
  return { service: new CouponsService(prisma, access, audit), calls, prisma };
}

// ---- Overview ---------------------------------------------------------------------

test('overview reports live subscriptions, net revenue and annual-normalized MRR', async () => {
  const { service } = buildAdmin();
  const result = await service.overview();
  assert.equal(result.registeredUsers, 12);
  assert.equal(result.subscribers, 5);
  assert.equal(result.activeSubscriptions, 3);
  assert.equal(result.pendingSubscriptions, 2);
  assert.equal(result.cancelledSubscriptions, 1);
  assert.equal(result.failedPayments, 4);
  assert.equal(result.connectedAccounts, 7);
  assert.equal(result.grossRevenue, 1000);
  assert.equal(result.refundedRevenue, 100);
  assert.equal(result.revenue, 900);
  assert.equal(result.mrr, 119);
  assert.equal(result.arr, 1428);
  assert.equal(result.recentActivities[0].actorEmail, 'admin@example.com');
});

test('overview counts only subscriptions whose period has not run out', async () => {
  const wheres = [];
  const base = buildAdmin();
  base.prisma.subscription.count = async ({ where }) => { wheres.push(where); return 1; };
  base.prisma.subscription.findMany = async () => [];
  await base.service.overview();
  const active = wheres.find((where) => where.status === 'ACTIVE');
  assert.ok(active);
  assert.deepEqual(active.OR[0], { currentPeriodEnd: null });
  assert.ok(active.OR[1].currentPeriodEnd.gt instanceof Date);
});

// ---- User retention ---------------------------------------------------------------

test('anonymizeUser refuses to delete the acting administrator', async () => {
  const { service, calls } = buildAdmin();
  await assert.rejects(() => service.anonymizeUser(actor, actor.userId), /cannot delete your own account/i);
  assert.equal(calls.updates.length, 0);
});

test('anonymizeUser refuses users that still hold a platform role', async () => {
  const base = buildAdmin();
  base.prisma.user.findFirst = async () => ({ id: otherUserId, deletionRequestedAt: null, adminMembership: { role: { key: 'administrator' } }, _count: { ownedWorkspaces: 0, memberships: 1 } });
  await assert.rejects(() => base.service.anonymizeUser(actor, otherUserId), /Revoke the platform role/i);
  assert.equal(base.calls.updates.length, 0);
});

test('anonymizeUser scrubs PII, revokes sessions and records the retention action', async () => {
  const base = buildAdmin();
  base.prisma.user.findFirst = async () => ({ id: otherUserId, deletionRequestedAt: null, adminMembership: null, _count: { ownedWorkspaces: 1, memberships: 2 } });
  const result = await base.service.anonymizeUser(actor, otherUserId, 'customer request');
  assert.deepEqual(result, { deleted: true, mode: 'anonymized', userId: otherUserId });
  const update = base.calls.updates.find(([name]) => name === 'user.update')[1];
  assert.equal(update.data.email, `deleted-${otherUserId}@anonymized.invalid`);
  assert.equal(update.data.passwordHash, '!anonymized');
  assert.equal(update.data.status, 'DISABLED');
  assert.ok(update.data.deletedAt instanceof Date);
  assert.ok(base.calls.updates.some(([name]) => name === 'userProfile.updateMany'));
  assert.ok(base.calls.updates.some(([name]) => name === 'userSession.updateMany'));
  const audit = base.calls.audits.find((entry) => entry.action === 'user.deleted');
  assert.equal(audit.metadata.mode, 'anonymized');
  assert.equal(audit.metadata.reason, 'customer request');
  assert.equal(base.calls.permission, 'admin.users.delete');
});

// ---- Subscriber status ------------------------------------------------------------

test('updateSubscriberStatus suspends the workspace and audits the change', async () => {
  const { service, calls } = buildAdmin();
  const result = await service.updateSubscriberStatus(actor, workspaceId, { status: 'SUSPENDED', reason: 'non-payment' });
  assert.deepEqual(result, { id: workspaceId, status: 'SUSPENDED', changed: true });
  const audit = calls.audits.find((entry) => entry.action === 'workspace.suspended');
  assert.equal(audit.workspaceId, workspaceId);
  assert.equal(audit.metadata.reason, 'non-payment');
});

test('updateSubscriberStatus is a no-op when the status already matches', async () => {
  const { service, calls } = buildAdmin();
  const result = await service.updateSubscriberStatus(actor, workspaceId, { status: 'ACTIVE' });
  assert.equal(result.changed, false);
  assert.equal(calls.updates.length, 0);
});

test('a suspended workspace blocks subscriber access even for active members', async () => {
  const access = new TenantAccessService({
    workspaceMembership: {
      findUnique: async () => ({ status: 'ACTIVE', workspace: { ownerId: otherUserId, status: 'SUSPENDED' }, roles: [] }),
    },
  });
  await assert.rejects(() => access.requireWorkspacePermissions(actor, workspaceId, ['workspace.view']), /suspended/i);
});

// ---- Coupons ----------------------------------------------------------------------

function couponDetail(fn) {
  try {
    fn();
    return null;
  } catch (error) {
    const response = typeof error.getResponse === 'function' ? error.getResponse() : null;
    return response?.details?.[0]?.message ?? error.message;
  }
}

test('coupon rules reject percentages over 100 and fixed amounts without currency', () => {
  assert.match(couponDetail(() => assertCouponShape({ type: 'PERCENTAGE', percentOff: 120 })), /at most 100/);
  assert.match(couponDetail(() => assertCouponShape({ type: 'FIXED_AMOUNT', amountOff: 10 })), /3-letter currency/);
  assert.match(couponDetail(() => assertCouponShape({ type: 'PERCENTAGE', percentOff: 10, amountOff: 5 })), /cannot carry a fixed amount/);
  assert.match(couponDetail(() => assertCouponShape({ type: 'FIXED_AMOUNT', amountOff: 10, currency: 'USD', startsAt: now, expiresAt: new Date(now.getTime() - 1000) })), /after startsAt/);
  assert.equal(couponDetail(() => assertCouponShape({ type: 'FIXED_AMOUNT', amountOff: 10, currency: 'USD', maxRedemptions: 5 })), null);
});

test('create stores normalized codes, rejects duplicates and audits the change', async () => {
  const { service, calls } = buildCoupons();
  const created = await service.create(actor, { code: ' welcome20 ', type: 'PERCENTAGE', percentOff: 20, maxRedemptions: 100 });
  assert.equal(calls.created[0].data.code, 'WELCOME20');
  assert.equal(created.code, 'WELCOME20');
  assert.equal(created.remainingRedemptions, 100);
  assert.equal(calls.audits[0].action, 'coupon.created');

  const duplicate = buildCoupons({ prisma: { coupon: { ...buildCoupons().prisma.coupon, findUnique: async () => ({ id: couponId }) } } });
  await assert.rejects(() => duplicate.service.create(actor, { code: 'WELCOME20', type: 'PERCENTAGE', percentOff: 20 }), /already exists/);
});

test('delete archives a redeemed coupon instead of removing financial history', async () => {
  const base = buildCoupons();
  base.prisma.coupon.findUnique = async () => ({ ...couponRow(), _count: { redemptions: 3 } });
  const result = await base.service.remove(actor, couponId);
  assert.equal(result.archived, true);
  assert.equal(result.deleted, false);
  assert.equal(base.calls.deletes.length, 0);
  assert.equal(base.calls.updates[0].data.isActive, false);
  assert.equal(base.calls.audits[0].action, 'coupon.archived');
});

test('delete removes a coupon that was never redeemed', async () => {
  const base = buildCoupons();
  base.prisma.coupon.findUnique = async () => ({ ...couponRow(), _count: { redemptions: 0 } });
  const result = await base.service.remove(actor, couponId);
  assert.deepEqual(result, { archived: false, deleted: true });
  assert.equal(base.calls.deletes.length, 1);
  assert.equal(base.calls.audits[0].action, 'coupon.deleted');
});

test('redemption history joins the workspace and payment without leaking internals', async () => {
  const { service } = buildCoupons({
    prisma: {
      coupon: { ...buildCoupons().prisma.coupon, findUnique: async () => ({ id: couponId, code: 'WELCOME20' }) },
      couponRedemption: {
        findMany: async () => [{
          id: 'redemption-1',
          workspaceId,
          paymentId,
          redeemedAt: now,
          workspace: { id: workspaceId, name: 'Acme', owner: { email: 'owner@example.com' } },
          payment: { id: paymentId, reference: 'mp_1', amount: 80, currency: 'USD', status: 'SUCCEEDED' },
        }],
        count: async () => 1,
      },
    },
  });
  const result = await service.redemptions(actor, couponId, { page: 1, limit: 20 });
  assert.equal(result.coupon.code, 'WELCOME20');
  assert.equal(result.items[0].workspaceName, 'Acme');
  assert.equal(result.items[0].payment.amount, 80);
  assert.equal(result.total, 1);
});

// ---- Payments ---------------------------------------------------------------------

test('admin payment search matches reference, provider reference, email and workspace', async () => {
  let captured;
  const prisma = {
    payment: {
      findMany: async (args) => { captured = args.where; return []; },
      count: async () => 0,
    },
    $transaction: async (fn) => fn(prisma),
  };
  const access = { requireAdminPermission: async (_actor, key) => { assert.equal(key, 'admin.payments.view'); return {}; } };
  const service = new SubscriptionsService(prisma, access, { record: async () => {} }, { usage: async () => ({}) }, { emit: async () => ({}) });
  await service.adminListPayments(actor, { page: 1, limit: 20, q: 'mp_123', provider: 'stripe', status: 'SUCCEEDED' });
  assert.equal(captured.provider, 'stripe');
  assert.equal(captured.status, 'SUCCEEDED');
  assert.equal(captured.OR.length, 4);
  assert.ok(captured.OR.some((entry) => entry.reference?.contains === 'mp_123'));
  assert.ok(captured.OR.some((entry) => entry.workspace?.name?.contains === 'mp_123'));
});

// ---- Integrations -----------------------------------------------------------------

test('provider metric selection rejects ids the platform cannot report', async () => {
  const { service, calls } = buildAdmin();
  await assert.rejects(() => service.setProviderMetrics(actor, 'provider-1', ['followers', 'made_up_metric']), /not available for this platform/);
  assert.equal(calls.updates.length, 0);
});

test('provider metric selection stores the enabled set in config and audits it', async () => {
  const { service, calls } = buildAdmin();
  const result = await service.setProviderMetrics(actor, 'provider-1', ['followers', 'impressions']);
  const update = calls.updates.find(([name]) => name === 'integrationProvider.update')[1];
  assert.deepEqual(update.data.config.enabledMetrics, ['followers', 'impressions']);
  assert.equal(calls.audits[0].action, 'integration.metrics_updated');
  assert.equal(result.key, 'instagram');
});

test('provider account types are validated against the metric registry', async () => {
  const { service } = buildAdmin();
  await assert.rejects(() => service.setProviderAccountTypes(actor, 'provider-1', ['made_up_type']), /not supported by this platform/);
  await assert.rejects(() => service.setProviderAccountTypes(actor, 'provider-1', ['instagram_business', 'not_real']), /not supported by this platform/);
});

// ---- Activity logs, admin members and subscription search -------------------------

test('listActivityLogs applies validated filters and returns distinct facet options', async () => {
  const base = buildAdmin();
  let capturedWhere;
  const auditLog = {
    count: async (args) => { capturedWhere = args.where; return 4; },
    findMany: async (args) => {
      if (args.distinct?.includes('action')) return [{ action: 'coupon.created' }, { action: 'user.updated' }];
      if (args.distinct?.includes('actorId')) {
        return [{ actorId: actor.userId, actor: { email: 'admin@example.com', profile: { displayName: 'Admin' } } }];
      }
      return [{
        id: 'log-1',
        action: 'user.updated',
        targetType: 'user',
        targetId: otherUserId,
        workspaceId,
        actorId: actor.userId,
        actor: { email: 'admin@example.com', profile: { displayName: 'Admin' } },
        workspace: { id: workspaceId, name: 'Acme' },
        metadata: { reason: 'verified' },
        createdAt: now,
      }];
    },
  };
  base.prisma.auditLog = auditLog;
  const result = await base.service.listActivityLogs(actor, {
    page: 2,
    limit: 10,
    q: ' acme ',
    action: 'user.updated',
    actorId: otherUserId,
  });
  assert.equal(base.calls.permission, 'admin.dashboard.view');
  assert.equal(capturedWhere.action, 'user.updated');
  assert.equal(capturedWhere.actorId, otherUserId);
  assert.ok(capturedWhere.OR.some((entry) => entry.workspace?.name?.contains === 'acme'));
  assert.equal(result.total, 4);
  assert.equal(result.items[0].actorName, 'Admin');
  assert.equal(result.items[0].workspaceName, 'Acme');
  assert.deepEqual(result.actions, ['coupon.created', 'user.updated']);
  assert.deepEqual(result.actors, [{ id: actor.userId, email: 'admin@example.com', name: 'Admin' }]);
});

test('listAdmins requires users view and excludes soft-deleted accounts', async () => {
  const base = buildAdmin();
  base.prisma.adminMembership = {
    findMany: async () => [
      {
        userId: actor.userId,
        role: { key: 'super-admin', name: 'Super Admin' },
        grantedAt: now,
        user: { email: 'admin@example.com', status: 'ACTIVE', lastLoginAt: now, deletedAt: null, profile: { displayName: 'Admin' } },
      },
      {
        userId: otherUserId,
        role: { key: 'support-agent', name: 'Support Agent' },
        grantedAt: now,
        user: { email: 'deleted@example.com', status: 'DISABLED', lastLoginAt: null, deletedAt: now, profile: null },
      },
    ],
  };
  const result = await base.service.listAdmins(actor);
  assert.equal(base.calls.permission, 'admin.users.view');
  assert.deepEqual(result, [{
    userId: actor.userId,
    email: 'admin@example.com',
    name: 'Admin',
    status: 'ACTIVE',
    lastLoginAt: now,
    role: { key: 'super-admin', name: 'Super Admin' },
    grantedAt: now,
  }]);
});

test('admin subscription list searches by workspace, owner and plan', async () => {
  let captured;
  const prisma = {
    subscription: {
      findMany: async (args) => { captured = args; return []; },
      count: async () => 0,
    },
    $transaction: async (fn) => fn(prisma),
  };
  const access = { requireAdminPermission: async () => ({}) };
  const service = new SubscriptionsService(prisma, access, { record: async () => {} }, { usage: async () => ({}) }, { emit: async () => ({}) });
  const result = await service.adminList({ page: 2, limit: 15, q: ' acme ', status: 'ACTIVE' });
  assert.equal(captured.where.status, 'ACTIVE');
  assert.equal(captured.skip, 15);
  assert.equal(captured.take, 15);
  assert.equal(captured.where.OR.length, 4);
  assert.ok(captured.where.OR.some((entry) => entry.workspace?.name?.contains === 'acme'));
  assert.ok(captured.where.OR.some((entry) => entry.workspace?.owner?.email?.contains === 'acme'));
  assert.ok(captured.where.OR.some((entry) => entry.plan?.key?.contains === 'acme'));
  assert.deepEqual(result, { items: [], total: 0, page: 2, limit: 15 });
});

// ---- Permission and validation regressions ---------------------------------------

async function rejectsMatching(fn, pattern) {
  await assert.rejects(fn, (error) => {
    const response = typeof error.getResponse === 'function' ? error.getResponse() : null;
    const detail = typeof response === 'object' && response ? `${response.code ?? ''} ${response.message ?? ''}` : '';
    const text = `${detail} ${error.message ?? ''}`;
    assert.match(text, pattern);
    return true;
  });
}

test('updateUser requires the suspend permission before disabling an account', async () => {
  const base = buildAdmin({
    access: {
      requireAdminPermission: async (_actor, key) => {
        if (key === 'admin.users.suspend') {
          const error = new Error('Missing admin.users.suspend permission');
          error.status = 403;
          throw error;
        }
        return {};
      },
    },
  });
  base.prisma.user.findFirst = async () => ({ id: otherUserId, status: 'ACTIVE' });
  await rejectsMatching(() => base.service.updateUser(actor, otherUserId, { status: 'DISABLED' }), /admin\.users\.suspend/);
  assert.equal(base.calls.updates.length, 0);
});

test('updateUser records the previous status in audit metadata', async () => {
  const base = buildAdmin();
  base.prisma.user = {
    count: async () => 1,
    findFirst: async () => ({ id: otherUserId, status: 'ACTIVE' }),
    update: async () => ({ id: otherUserId, status: 'DISABLED', emailVerifiedAt: null }),
  };
  await base.service.updateUser(actor, otherUserId, { status: 'DISABLED' });
  const audit = base.calls.audits.find((entry) => entry.action === 'user.updated');
  assert.equal(audit.metadata.previousStatus, 'ACTIVE');
  assert.equal(audit.metadata.status, 'DISABLED');
});

test('grantRole refuses to demote an existing Super Admin from a non-Super-Admin actor', async () => {
  const base = buildAdmin({
    access: {
      requireAdminPermission: async () => ({
        role: { key: 'administrator', permissions: [{ permission: { key: 'admin.users.manage' } }] },
      }),
    },
  });
  base.prisma.adminRole = {
    findUnique: async () => ({
      id: 'role-admin',
      key: 'administrator',
      name: 'Administrator',
      permissions: [{ permission: { key: 'admin.users.manage' } }],
    }),
  };
  base.prisma.user.findFirst = async () => ({ id: otherUserId });
  base.prisma.adminMembership = {
    findUnique: async () => ({ roleId: 'role-super', role: { key: 'super-admin', name: 'Super Admin' } }),
  };
  await rejectsMatching(() => base.service.grantRole(actor, otherUserId, { roleKey: 'administrator' }), /Only Super Admins can modify Super Admin roles/);
  assert.equal(base.calls.updates.length, 0);
});

test('activation validation rejects missing confirmation and short reasons at the service layer', async () => {
  const subscriptionId = '77777777-7777-4777-8777-777777777777';
  const prisma = {
    subscription: {
      findUnique: async () => ({ id: subscriptionId, status: 'PENDING', plan: { features: [] }, workspace: { id: workspaceId, name: 'Acme' } }),
    },
    $transaction: async (fn) => fn(prisma),
  };
  const access = { requireAdminPermission: async () => ({}) };
  const payments = new PaymentsService(prisma, {}, access, { record: async () => {} }, {}, {}, {}, {});

  await rejectsMatching(
    () => payments.activateSubscription(actor, subscriptionId, { confirm: false, reason: 'Verified bank transfer', evidence: {} }),
    /CONFIRMATION_REQUIRED/,
  );
  await rejectsMatching(
    () => payments.activateSubscription(actor, subscriptionId, { confirm: true, reason: '   short   ', evidence: {} }),
    /REASON_REQUIRED/,
  );
});

test('adminExtend rejects non-integer and out-of-range extension days before touching the database', async () => {
  const prisma = {
    subscription: {
      findUnique: async () => {
        throw new Error('should not be queried');
      },
    },
  };
  const service = new SubscriptionsService(prisma, { requireAdminPermission: async () => ({}) }, { record: async () => {} }, { usage: async () => ({}) }, { emit: async () => ({}) });
  for (const days of [0, 1.5, 366, -10]) {
    await rejectsMatching(() => service.adminExtend(actor, 'sub-1', days), /between 1 and 365/);
  }
});

test('plan feature validation rejects empty and duplicate keys before persisting', async () => {
  let writes = 0;
  const prisma = {
    subscriptionPlan: {
      findUnique: async () => null,
      create: async () => { writes += 1; return { id: 'plan-1' }; },
      update: async () => { writes += 1; return {}; },
    },
    $transaction: async (fn) => fn(prisma),
  };
  const service = new PlansService(prisma, { record: async () => {} });

  await rejectsMatching(
    () => service.create(actor, { key: 'pro', name: 'Pro', monthlyAmount: 10, currency: 'USD', interval: 'MONTHLY', features: [{ key: '  ', label: 'Empty', value: null }] }),
    /Feature keys cannot be empty/,
  );
  await rejectsMatching(
    () => service.create(actor, { key: 'pro', name: 'Pro', monthlyAmount: 10, currency: 'USD', interval: 'MONTHLY', features: [{ key: 'reports', label: 'A', value: null }, { key: 'reports', label: 'B', value: null }] }),
    /Duplicate feature key: reports/,
  );
  assert.equal(writes, 0);
});

test('plan updates audit feature changes alongside scalar fields', async () => {
  const audits = [];
  const planId = '88888888-8888-4888-8888-888888888888';
  const plan = {
    id: planId,
    key: 'pro',
    name: 'Pro',
    description: null,
    amount: 49,
    annualAmount: null,
    currency: 'USD',
    interval: 'MONTHLY',
    trialDays: 0,
    seatLimit: 3,
    maxConnectedAccounts: 5,
    maxWebsites: 2,
    analyticsHistoryDays: 90,
    maxReportsPerMonth: 10,
    maxAiRequestsPerMonth: 100,
    displayOrder: 1,
    isActive: true,
    features: [],
  };
  const prisma = {
    subscriptionPlan: {
      findUnique: async () => plan,
      update: async () => plan,
    },
    planFeature: {
      deleteMany: async () => ({ count: 0 }),
      createMany: async () => ({ count: 1 }),
    },
    $transaction: async (fn) => fn(prisma),
  };
  const service = new PlansService(prisma, { record: async (entry) => { audits.push(entry); } });
  await service.update(actor, planId, { name: 'Pro Plus', features: [{ key: 'reports', label: 'Reports', value: null }] });
  const audit = audits.find((entry) => entry.action === 'plan.updated');
  assert.deepEqual(audit.metadata.fields, ['name', 'features']);
});
