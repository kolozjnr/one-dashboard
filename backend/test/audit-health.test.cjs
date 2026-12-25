'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { readFile } = require('node:fs/promises');
const { join } = require('node:path');
const { ForbiddenException, UnauthorizedException } = require('@nestjs/common');

const { RequestContextService } = require('../dist/common/request-context.service.js');
const { RequestLoggingMiddleware } = require('../dist/common/middleware/request-logging.middleware.js');
const { AuditService } = require('../dist/modules/audit/audit.service.js');
const { sanitizeAuditMetadata } = require('../dist/modules/audit/audit-metadata.js');
const { HealthService } = require('../dist/health/health.service.js');
const { AdminHealthController } = require('../dist/health/admin-health.controller.js');
const { AdminService } = require('../dist/modules/admin/admin.service.js');
const { AuthService } = require('../dist/modules/auth/auth.service.js');

const actor = { userId: '33333333-3333-4333-8333-333333333333' };
const workspaceId = '22222222-2222-4222-8222-222222222222';

function buildHealth(overrides = {}) {
  const calls = { permissions: [], syncFinds: [] };
  const now = new Date();
  const prisma = {
    $queryRaw: async () => [{ ok: 1 }],
    integrationProvider: {
      findMany: async () => [
        { id: 'provider-instagram', key: 'instagram' },
        { id: 'provider-youtube', key: 'youtube' },
      ],
    },
    connectedAccount: {
      groupBy: async () => [
        { providerId: 'provider-instagram', status: 'CONNECTED', _count: { _all: 3 } },
        { providerId: 'provider-instagram', status: 'NEEDS_REAUTH', _count: { _all: 1 } },
        { providerId: 'provider-youtube', status: 'ERROR', _count: { _all: 1 } },
      ],
      aggregate: async () => ({ _max: { lastSyncedAt: now } }),
      count: async () => 1,
    },
    syncJob: {
      groupBy: async () => [
        { status: 'QUEUED', _count: { _all: 1 } },
        { status: 'RUNNING', _count: { _all: 1 } },
        { status: 'SUCCEEDED', _count: { _all: 5 } },
        { status: 'FAILED', _count: { _all: 2 } },
      ],
      findFirst: async ({ where }) => {
        calls.syncFinds.push(where.status);
        if (where.status === 'QUEUED') return { scheduledAt: new Date(Date.now() - 1_000) };
        if (where.status === 'RUNNING') return { startedAt: new Date(Date.now() - 1_000) };
        return { completedAt: now };
      },
    },
    ...(overrides.prisma ?? {}),
  };
  const config = { getOrThrow: () => '1.4.0' };
  const redis = { ping: async () => 'PONG', ...(overrides.redis ?? {}) };
  const emails = {
    activeStatus: async () => ({
      key: 'smtp',
      name: 'SMTP',
      configured: true,
      implemented: true,
      missing: [],
    }),
    statuses: () => [
      { key: 'smtp', name: 'SMTP', configured: true, implemented: true, missing: [] },
      { key: 'resend', name: 'Resend', configured: false, implemented: true, missing: ['RESEND_API_KEY'] },
    ],
    ...(overrides.emails ?? {}),
  };
  const paymentGateways = {
    list: async () => [
      {
        provider: 'paystack',
        displayName: 'Paystack',
        status: 'ACTIVE',
        statusReason: null,
        supportsRefunds: true,
        environment: 'test',
        currency: 'NGN',
        requiredCredentials: ['secretKey'],
        requiredConfig: [],
        configuredCredentials: ['secretKey'],
        configuredConfig: [],
        missing: [],
        activatedAt: now,
        lastTestedAt: now,
        lastTestResult: 'ok',
      },
    ],
    ...(overrides.paymentGateways ?? {}),
  };
  const integrations = {
    availableProducts: () => [
      {
        product: 'instagram',
        label: 'Instagram',
        configured: true,
        scopes: ['instagram_business_basic'],
        redirectUri: 'https://api.example.test/secret-redirect',
      },
      {
        product: 'youtube',
        label: 'YouTube',
        configured: false,
        scopes: [],
        redirectUri: 'https://api.example.test/secret-redirect',
      },
    ],
    ...(overrides.integrations ?? {}),
  };
  const access = {
    requireAdminPermission: async (_actor, key) => {
      calls.permissions.push(key);
      if (overrides.forbidden) throw new ForbiddenException('Not allowed');
      return {};
    },
  };
  const queueCounts = overrides.queueCounts ?? {
    waiting: 2,
    active: 1,
    delayed: 0,
    failed: 0,
    completed: 10,
  };
  const queue = () => ({
    getJobCounts: async () => {
      if (overrides.queueError) throw new Error('redis://admin:queue-password@redis.internal:6379');
      return queueCounts;
    },
  });
  const service = new HealthService(
    config,
    prisma,
    redis,
    emails,
    paymentGateways,
    integrations,
    access,
    queue(),
    queue(),
    queue(),
  );
  return { service, calls };
}

// ---- Request context & audit ---------------------------------------------------------

test('request logging middleware binds request id and normalized IP to async context', () => {
  const context = new RequestContextService();
  const middleware = new RequestLoggingMiddleware(context);
  const headers = {};
  let seen;
  const request = {
    ip: '::ffff:203.0.113.9',
    socket: { remoteAddress: '::ffff:203.0.113.9' },
    method: 'POST',
    path: '/api/v1/login',
    headers: {},
  };
  const response = {
    statusCode: 200,
    setHeader: (name, value) => {
      headers[name] = value;
    },
    once: () => {},
  };
  middleware.use(request, response, () => {
    seen = context.get();
  });
  assert.ok(seen);
  assert.match(seen.requestId, /^[0-9a-f-]{36}$/i);
  assert.equal(headers['x-request-id'], seen.requestId);
  assert.equal(seen.ipAddress, '203.0.113.9');
});

test('audit metadata sanitizer removes secrets, card data, credential URLs and preserves key-name lists', () => {
  const circular = { ok: true };
  circular.self = circular;
  const result = sanitizeAuditMetadata({
    provider: 'paystack',
    credentialKeys: ['publicKey', 'secretKey'],
    configKeys: ['environment'],
    apiKey: 'pk_live_supersecret',
    nested: {
      password: 'hunter2',
      note: 'Authorization: Bearer abc.def.ghi and postgres://admin:dbpass@db.example/app',
      long: 'x'.repeat(2500),
    },
    cardNumber: '4111111111111111',
    freeText: 'token=super-secret-token',
    circular,
  });
  const serialized = JSON.stringify(result);
  assert.equal(result.provider, 'paystack');
  assert.deepEqual(result.credentialKeys, ['publicKey', 'secretKey']);
  assert.deepEqual(result.configKeys, ['environment']);
  assert.equal(result.apiKey, '[REDACTED]');
  assert.equal(result.cardNumber, '[REDACTED]');
  assert.equal(result.nested.password, '[REDACTED]');
  assert.ok(!serialized.includes('pk_live_supersecret'));
  assert.ok(!serialized.includes('hunter2'));
  assert.ok(!serialized.includes('abc.def.ghi'));
  assert.ok(!serialized.includes('dbpass'));
  assert.ok(!serialized.includes('4111111111111111'));
  assert.ok(!serialized.includes('super-secret-token'));
  assert.ok(result.nested.long.length <= 2001);
  assert.equal(result.circular.self, '[REDACTED]');
});

test('AuditService stores request correlation, source IP and redacted metadata', async () => {
  const writes = [];
  const prisma = {
    auditLog: {
      create: async (args) => {
        writes.push(args);
        return {};
      },
    },
  };
  const context = new RequestContextService();
  const audit = new AuditService(prisma, context);
  await context.run({ requestId: 'req-abc-123', ipAddress: '198.51.100.7' }, async () => {
    await audit.record({
      actorId: actor.userId,
      workspaceId,
      action: 'payment.gateway.activated',
      targetType: 'payment_gateway',
      targetId: 'paystack',
      metadata: {
        provider: 'paystack',
        credentialKeys: ['publicKey', 'secretKey'],
        credentials: { secretKey: 'sk_test_should_not_be_logged' },
        note: 'Bearer eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.signature',
      },
    });
  });
  assert.equal(writes.length, 1);
  const data = writes[0].data;
  assert.equal(data.requestId, 'req-abc-123');
  assert.equal(data.ipAddress, '198.51.100.7');
  assert.equal(data.actorId, actor.userId);
  assert.deepEqual(data.metadata.credentialKeys, ['publicKey', 'secretKey']);
  assert.equal(data.metadata.credentials, '[REDACTED]');
  const serialized = JSON.stringify(data);
  assert.ok(!serialized.includes('sk_test_should_not_be_logged'));
  assert.ok(!serialized.includes('eyJhbGciOiJIUzI1NiJ9'));

  await audit.record({
    action: 'plan.created',
    targetType: 'plan',
    targetId: 'plan-1',
    requestId: 'explicit-request-id',
    ipAddress: '2001:db8::1',
    metadata: { key: 'pro' },
  });
  assert.equal(writes[1].data.requestId, 'explicit-request-id');
  assert.equal(writes[1].data.ipAddress, '2001:db8::1');
});

test('AuditLog migration enforces append-only storage and adds correlation columns', async () => {
  const sql = await readFile(
    join(__dirname, '..', 'prisma', 'migrations', '20261219000000_audit_append_only_health', 'migration.sql'),
    'utf8',
  );
  assert.match(sql, /ADD COLUMN "requestId"/);
  assert.match(sql, /ADD COLUMN "ipAddress"/);
  assert.match(sql, /BEFORE UPDATE OR DELETE ON "AuditLog"/);
  assert.match(sql, /BEFORE TRUNCATE ON "AuditLog"/);
  assert.match(sql, /AuditLog is append-only/);
});

test('failed login writes a security audit event without storing the password', async () => {
  const audits = [];
  const service = new AuthService(
    { user: { findUnique: async () => null } },
    {},
    { get: () => true },
    {},
    { record: async (entry) => audits.push(entry) },
    {},
    {},
  );
  await assert.rejects(
    () => service.login({ email: 'unknown@example.com', password: 'never-store-this' }, { headers: {} }),
    UnauthorizedException,
  );
  assert.equal(audits.length, 1);
  assert.equal(audits[0].action, 'auth.login_failed');
  assert.equal(audits[0].metadata.reason, 'invalid_credentials');
  assert.ok(!JSON.stringify(audits[0]).includes('never-store-this'));
  assert.ok(!JSON.stringify(audits[0]).includes('unknown@example.com'));
});

// ---- Comprehensive admin health ------------------------------------------------------

test('public health remains minimal and reports dependency availability', async () => {
  const { service } = buildHealth();
  const result = await service.getStatus();
  assert.deepEqual(result, {
    status: 'ok',
    version: '1.4.0',
    dependencies: { database: 'ok', redis: 'ok' },
  });
});

test('admin health checks all platform components with admin permission and returns no secrets', async () => {
  const { service, calls } = buildHealth();
  const result = await service.getAdminStatus(actor);
  assert.deepEqual(calls.permissions, ['admin.dashboard.view']);
  assert.equal(result.status, 'ok');
  assert.equal(result.api.status, 'ok');
  assert.equal(result.dependencies.database.status, 'ok');
  assert.equal(result.dependencies.redis.status, 'ok');
  assert.equal(result.queues.status, 'ok');
  assert.equal(result.queues.items.notifications.counts.waiting, 2);
  assert.equal(result.queues.items.reports.counts.completed, 10);
  assert.equal(result.queues.items.websiteEvents.status, 'ok');
  assert.equal(result.email.status, 'ok');
  assert.equal(result.email.provider, 'smtp');
  assert.equal(result.email.providers.length, 2);
  assert.equal(result.payments.status, 'ok');
  assert.equal(result.payments.activeCount, 1);
  assert.equal(result.payments.gateways[0].provider, 'paystack');
  assert.equal(result.integrations.status, 'ok');
  assert.equal(result.integrations.configuredProducts, 1);
  assert.equal(result.integrations.totals.connected, 3);
  assert.equal(result.integrations.totals.needsReauth, 1);
  assert.equal(result.integrations.totals.error, 1);
  assert.equal(result.backgroundSync.status, 'ok');
  assert.equal(result.backgroundSync.counts.queued, 1);
  assert.equal(result.backgroundSync.counts.succeeded, 5);
  assert.equal(result.backgroundSync.stale, false);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes('secret-redirect'));
  assert.ok(!serialized.includes('configuredCredentials'));
  assert.ok(!serialized.includes('credentialsCiphertext'));
  assert.ok(!serialized.includes('lastTestResult'));
});

test('admin health denies callers without the platform health permission', async () => {
  const { service } = buildHealth({ forbidden: true });
  await assert.rejects(() => service.getAdminStatus(actor), ForbiddenException);
});

test('admin health degrades safely when dependencies, queues or synchronous jobs are unhealthy', async () => {
  const { service } = buildHealth({
    redis: { ping: async () => { throw new Error('redis://user:super-private-password@redis:6379'); } },
    queueError: true,
    prisma: {
      syncJob: {
        groupBy: async () => [{ status: 'QUEUED', _count: { _all: 2 } }],
        findFirst: async ({ where }) => {
          if (where.status === 'QUEUED') return { scheduledAt: new Date(Date.now() - 60 * 60_000) };
          if (where.status === 'RUNNING') return null;
          return null;
        },
      },
    },
  });
  const result = await service.getAdminStatus(actor);
  assert.equal(result.status, 'degraded');
  assert.equal(result.dependencies.redis.status, 'unavailable');
  assert.equal(result.queues.status, 'unavailable');
  assert.equal(result.backgroundSync.status, 'degraded');
  assert.equal(result.backgroundSync.stale, true);
  const serialized = JSON.stringify(result);
  assert.ok(!serialized.includes('super-private-password'));
  assert.ok(!serialized.includes('redis://'));
});

test('admin health controller is guarded by the dashboard permission metadata', () => {
  const controller = new AdminHealthController({ getAdminStatus: async () => ({ status: 'ok' }) });
  assert.equal(typeof controller.getSystemHealth, 'function');
  const metadataKey = 'admin_permission';
  const metadata = Reflect.getMetadata(metadataKey, AdminHealthController.prototype.getSystemHealth);
  assert.equal(metadata, 'admin.dashboard.view');
});

// ---- Admin activity log fields -------------------------------------------------------

test('platform activity log exposes correlation ID and IP and can filter by them', async () => {
  const now = new Date();
  let capturedWhere;
  let capturedSearchOr;
  const prisma = {
    auditLog: {
      findMany: async (args) => {
        if (args.distinct?.includes('action')) return [{ action: 'user.updated' }];
        if (args.distinct?.includes('actorId')) return [];
        if (args.where) {
          capturedWhere = args.where;
          capturedSearchOr = args.where.OR;
        }
        return [
          {
            id: 'log-1',
            action: 'auth.login_failed',
            targetType: 'user',
            targetId: actor.userId,
            workspaceId: null,
            actorId: null,
            metadata: { reason: 'invalid_credentials' },
            requestId: 'req-1',
            ipAddress: '203.0.113.9',
            actor: null,
            workspace: null,
            createdAt: now,
          },
        ];
      },
      count: async () => 1,
    },
  };
  const access = { requireAdminPermission: async () => ({}) };
  const service = new AdminService(prisma, access, { record: async () => {} }, { emit: async () => ({}) }, { usage: async () => ({}) });

  const filtered = await service.listActivityLogs(actor, {
    page: 1,
    limit: 10,
    q: 'req-1',
    requestId: 'req-1',
    ipAddress: '203.0.113.9',
  });
  assert.equal(capturedWhere.requestId, 'req-1');
  assert.equal(capturedWhere.ipAddress, '203.0.113.9');
  assert.ok(capturedSearchOr.some((entry) => entry.requestId?.contains === 'req-1'));
  assert.ok(capturedSearchOr.some((entry) => entry.ipAddress?.contains === 'req-1'));
  assert.equal(filtered.items[0].requestId, 'req-1');
  assert.equal(filtered.items[0].ipAddress, '203.0.113.9');
});
