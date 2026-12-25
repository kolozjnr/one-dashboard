'use strict';

const { test } = require('node:test');
const assert = require('node:assert/strict');
const { mkdtemp, readFile, rm } = require('node:fs/promises');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { BadRequestException, ForbiddenException, ServiceUnavailableException } = require('@nestjs/common');

const { BrandAssetsService, sanitizeSvg } = require('../dist/modules/platform/brand-assets.service.js');
const { PlatformSettingsService } = require('../dist/modules/platform/platform-settings.service.js');
const { FeatureFlagsService } = require('../dist/modules/platform/feature-flags.service.js');
const { AnnouncementsService } = require('../dist/modules/platform/announcements.service.js');
const { PermissionsGuard } = require('../dist/modules/permissions/permissions.guard.js');
const { EntitlementsService } = require('../dist/modules/billing/entitlements.service.js');
const { AuthService } = require('../dist/modules/auth/auth.service.js');

const actor = { userId: '33333333-3333-4333-8333-333333333333' };
const workspaceId = '22222222-2222-4222-8222-222222222222';
const announcementId = '77777777-7777-4777-8777-777777777777';
const now = new Date();
const future = new Date(Date.now() + 86_400_000).toISOString();
const past = new Date(Date.now() - 86_400_000).toISOString();

function png(width, height) {
  const buffer = Buffer.alloc(32);
  Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).copy(buffer, 0);
  buffer.writeUInt32BE(13, 8);
  buffer.write('IHDR', 12, 'ascii');
  buffer.writeUInt32BE(width, 16);
  buffer.writeUInt32BE(height, 20);
  return buffer;
}

function svgBuffer(inner = '<rect width="10" height="10" fill="url(#grad)"/>') {
  return Buffer.from(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10">${inner}</svg>`, 'utf8');
}

function configWith(overrides = {}) {
  return {
    get: (key) => overrides[key],
  };
}

function buildSettings(overrides = {}) {
  const calls = { upserts: [], audits: [], brandUpserts: [] };
  const settingsRows = new Map(overrides.settingsRows ?? []);
  let brandRow = overrides.brandRow ?? null;
  const prisma = {
    systemSetting: {
      findMany: async () => [...settingsRows.entries()].map(([key, value]) => ({ key, value })),
      upsert: async (args) => {
        calls.upserts.push(args);
        settingsRows.set(args.where.key, args.create.value);
        return args.create;
      },
    },
    brandSettings: {
      findUnique: async () => brandRow,
      upsert: async (args) => {
        calls.brandUpserts.push(args);
        brandRow = { createdAt: now, updatedAt: now, ...(brandRow ?? {}), ...args.update };
        return brandRow;
      },
    },
    subscriptionPlan: {
      findUnique: async ({ where }) => overrides.plans?.find((plan) => plan.key === where.key) ?? (where.key === 'free' || where.key === 'starter' ? { key: where.key, isActive: true } : null),
      findMany: async () => (overrides.planList ?? []).filter((plan) => plan.isActive),
    },
    workspace: { findMany: async () => [] },
    ...overrides.prisma,
  };
  prisma.$transaction = async (fn) => fn(prisma);
  const audit = { record: async (entry) => { calls.audits.push(entry); } };
  const assets = overrides.assets ?? {
    isManagedUrl: (url) => typeof url === 'string' && url.startsWith('/api/v1/platform/assets/'),
    exists: async () => true,
    removeByUrl: async () => {},
  };
  const service = new PlatformSettingsService(prisma, configWith({ APP_BASE_URL: 'https://app.example.com', SUPPORT_EMAIL: 'help@example.com' }), assets, audit);
  return { service, calls, prisma };
}

test('system settings fall back to defaults and normalize stored values', async () => {
  const { service } = buildSettings({ settingsRows: [['system.defaultCurrency', 'eur'], ['system.defaultTheme', 'invalid']] });
  const settings = await service.getSystemSettings({ fresh: true });
  assert.equal(settings.defaultCurrency, 'EUR');
  assert.equal(settings.defaultTheme, 'system');
  assert.equal(settings.registrationEnabled, true);
  assert.equal(settings.maintenanceMode, false);
  assert.equal(settings.defaultPlanKey, 'free');
});

test('system settings validation rejects bad currency, timezone, language, theme and plan', async () => {
  const { service } = buildSettings();
  await assert.rejects(() => service.updateSystemSettings(actor.userId, { defaultCurrency: 'ZZZ9' }), BadRequestException);
  await assert.rejects(() => service.updateSystemSettings(actor.userId, { defaultTimezone: 'Mars/Olympus' }), BadRequestException);
  await assert.rejects(() => service.updateSystemSettings(actor.userId, { defaultLanguage: 'not a locale!' }), BadRequestException);
  await assert.rejects(() => service.updateSystemSettings(actor.userId, { defaultTheme: 'neon' }), BadRequestException);
  await assert.rejects(() => service.updateSystemSettings(actor.userId, { defaultPlanKey: 'missing-plan' }), BadRequestException);
});

test('disabling the free plan without picking another default plan is rejected', async () => {
  const { service } = buildSettings();
  await assert.rejects(() => service.updateSystemSettings(actor.userId, { freePlanEnabled: false }), BadRequestException);
  const updated = await service.updateSystemSettings(actor.userId, { freePlanEnabled: false, defaultPlanKey: 'starter' });
  assert.equal(updated.freePlanEnabled, false);
  assert.equal(updated.defaultPlanKey, 'starter');
});

test('updating system settings persists changed keys and records an audit entry', async () => {
  const { service, calls } = buildSettings();
  const updated = await service.updateSystemSettings(actor.userId, {
    defaultCurrency: 'gbp',
    defaultTimezone: 'Africa/Lagos',
    defaultLanguage: 'en-GB',
    maintenanceMode: true,
    defaultTheme: 'dark',
  });
  assert.equal(updated.defaultCurrency, 'GBP');
  assert.equal(updated.defaultTheme, 'dark');
  assert.equal(calls.upserts.length, 5);
  assert.ok(calls.upserts.some((call) => call.where.key === 'system.maintenanceMode' && call.create.value === true));
  assert.equal(calls.audits.at(-1).action, 'settings.updated');
  assert.deepEqual(calls.audits.at(-1).metadata.fields.includes('maintenanceMode'), true);
});

test('branding rejects malformed colors, emails, URLs and unmanaged asset URLs', async () => {
  const { service } = buildSettings();
  await assert.rejects(() => service.updateBranding(actor.userId, { primaryColor: 'red' }), BadRequestException);
  await assert.rejects(() => service.updateBranding(actor.userId, { accentColor: '#12345' }), BadRequestException);
  await assert.rejects(() => service.updateBranding(actor.userId, { supportEmail: 'not-an-email' }), BadRequestException);
  await assert.rejects(() => service.updateBranding(actor.userId, { publicUrl: 'ftp://example.com' }), BadRequestException);
  await assert.rejects(() => service.updateBranding(actor.userId, { logoUrl: 'https://evil.example/logo.png' }), BadRequestException);
});

test('branding update stores managed asset URLs and clears removed ones', async () => {
  const removed = [];
  const assetUrl = '/api/v1/platform/assets/logo-abc123.png';
  const { service, calls } = buildSettings({
    brandRow: { scopeKey: 'platform', name: 'Metrispot', logoUrl: assetUrl, primaryColor: '#ff5c39', createdAt: now, updatedAt: now },
    assets: { isManagedUrl: (url) => url === assetUrl, exists: async () => true, removeByUrl: async (url) => removed.push(url) },
  });
  const updated = await service.updateBranding(actor.userId, { brandName: 'Acme Analytics', primaryColor: '#AABBCC', logoUrl: null, description: 'Insights for teams' });
  assert.equal(updated.brandName, 'Acme Analytics');
  assert.equal(updated.primaryColor, '#aabbcc');
  assert.equal(updated.logoUrl, null);
  const upsert = calls.brandUpserts[0];
  assert.equal(upsert.where.scopeKey, 'platform');
  assert.equal(upsert.update.name, 'Acme Analytics');
  assert.equal(upsert.update.logoUrl, null);
  assert.ok(removed.includes(assetUrl));
  assert.equal(calls.audits.at(-1).action, 'branding.updated');
});

test('brand asset storage accepts PNG logos, stores them privately and reads them back', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brand-assets-'));
  try {
    const assets = new BrandAssetsService(configWith({ PLATFORM_ASSET_STORAGE_DIR: dir }));
    const stored = await assets.store('logo', { buffer: png(512, 256), mimetype: 'image/png' });
    assert.match(stored.fileName, /^logo-[0-9a-f]{32}\.png$/);
    assert.equal(stored.url, `/api/v1/platform/assets/${stored.fileName}`);
    assert.equal(stored.width, 512);
    assert.equal(stored.height, 256);
    const onDisk = await readFile(join(dir, stored.fileName));
    assert.equal(onDisk.length, 32);
    const read = await assets.read(stored.fileName);
    assert.equal(read.contentType, 'image/png');
    assert.equal(read.data.equals(onDisk), true);
    assert.equal(await assets.exists(stored.url), true);
    await assert.rejects(() => assets.read('../secret.txt'), BadRequestException);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('brand asset validation rejects spoofed types, huge dimensions, bad mime and non-square favicons', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'brand-assets-'));
  try {
    const assets = new BrandAssetsService(configWith({ PLATFORM_ASSET_STORAGE_DIR: dir }));
    await assert.rejects(() => assets.store('logo', { buffer: Buffer.from('not an image'), mimetype: 'image/png' }), BadRequestException);
    await assert.rejects(() => assets.store('logo', { buffer: png(5000, 500), mimetype: 'image/png' }), BadRequestException);
    await assert.rejects(() => assets.store('logo', { buffer: png(512, 256), mimetype: 'image/jpeg' }), BadRequestException);
    await assert.rejects(() => assets.store('favicon', { buffer: png(512, 256), mimetype: 'image/png' }), BadRequestException);
    const icon = await assets.store('favicon', { buffer: png(64, 64), mimetype: 'image/png' });
    assert.match(icon.fileName, /^favicon-/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('SVG sanitization rejects scripts, handlers, external references and entities', () => {
  assert.throws(() => sanitizeSvg(svgBuffer('<script>alert(1)</script>')), BadRequestException);
  assert.throws(() => sanitizeSvg(svgBuffer('<rect onclick="alert(1)"/>')), BadRequestException);
  assert.throws(() => sanitizeSvg(svgBuffer('<image href="https://evil.example/x.png"/>')), BadRequestException);
  assert.throws(() => sanitizeSvg(svgBuffer('<use href="https://evil.example/sprite.svg#x"/>')), BadRequestException);
  assert.throws(() => sanitizeSvg(Buffer.from('<!DOCTYPE svg><svg></svg>')), BadRequestException);
  assert.throws(() => sanitizeSvg(svgBuffer('<rect style="fill:url(https://evil.example/x)"/>')), BadRequestException);
  const clean = sanitizeSvg(svgBuffer('<defs><linearGradient id="grad"/></defs><rect fill="url(#grad)" width="10" height="10"/>'));
  assert.match(clean, /^<svg/);
  assert.match(clean, /url\(#grad\)/);
});

test('feature flags list all seven product features with default plan availability', async () => {
  const prisma = {
    featureFlag: { findMany: async () => [] },
    subscriptionPlan: { findMany: async () => [{ key: 'free', name: 'Free', isActive: true }] },
    workspace: { findMany: async () => [] },
  };
  const service = new FeatureFlagsService(prisma, { record: async () => {} }, { getSystemSettings: async () => ({ freePlanEnabled: true }) });
  const result = await service.listAdmin();
  assert.equal(result.features.length, 7);
  const ai = result.features.find((feature) => feature.key === 'ai_insights');
  assert.equal(ai.name, 'AI Insights');
  assert.equal(ai.enabled, true);
  assert.deepEqual(ai.planKeys, ['professional', 'business', 'enterprise']);
  assert.deepEqual(result.features.map((feature) => feature.key).sort(), [
    'advanced_reports',
    'ai_insights',
    'cross_platform_comparisons',
    'custom_dashboard_widgets',
    'scheduled_reports',
    'team_collaboration',
    'website_analytics',
  ]);
});

test('updating a global feature flag validates plan keys and audits the change', async () => {
  const audits = [];
  const upserts = [];
  const prisma = {
    featureFlag: {
      findUnique: async () => null,
      upsert: async (args) => { upserts.push(args); return args.create; },
      findMany: async () => [],
    },
    subscriptionPlan: {
      findMany: async ({ where }) => (where.key.in.includes('starter') ? [{ key: 'starter' }] : []),
      findUnique: async () => null,
    },
    workspace: { findMany: async () => [] },
  };
  prisma.$transaction = async (fn) => fn(prisma);
  const service = new FeatureFlagsService(prisma, { record: async (entry) => audits.push(entry) }, { getSystemSettings: async () => ({ freePlanEnabled: true }) });
  await assert.rejects(() => service.updateGlobal(actor.userId, 'not_a_feature', { enabled: true }), BadRequestException);
  await assert.rejects(() => service.updateGlobal(actor.userId, 'ai_insights', { planKeys: ['nonexistent'] }), BadRequestException);
  const updated = await service.updateGlobal(actor.userId, 'ai_insights', { enabled: false, planKeys: ['starter'] });
  assert.deepEqual(updated, { key: 'ai_insights', enabled: false, planKeys: ['starter'] });
  assert.equal(upserts[0].where.scopeKey, 'feature:ai_insights');
  assert.equal(upserts[0].create.workspaceId, null);
  assert.equal(audits.at(-1).action, 'feature_flag.updated');
  assert.equal(audits.at(-1).targetType, 'feature_flag');
});

test('workspace overrides require a justification and an existing workspace', async () => {
  const audits = [];
  const prisma = {
    featureFlag: {
      upsert: async (args) => args.create,
      deleteMany: async () => ({ count: 1 }),
    },
    workspace: {
      findFirst: async ({ where }) => (where.id === workspaceId ? { id: workspaceId, name: 'Acme' } : null),
    },
  };
  prisma.$transaction = async (fn) => fn(prisma);
  const service = new FeatureFlagsService(prisma, { record: async (entry) => audits.push(entry) }, { getSystemSettings: async () => ({ freePlanEnabled: true }) });
  await assert.rejects(() => service.setWorkspaceOverride(actor.userId, 'ai_insights', workspaceId, { enabled: true, reason: 'x' }), BadRequestException);
  await assert.rejects(() => service.setWorkspaceOverride(actor.userId, 'ai_insights', '99999999-9999-4999-8999-999999999999', { enabled: true, reason: 'Pilot program' }), Error);
  const override = await service.setWorkspaceOverride(actor.userId, 'ai_insights', workspaceId, { enabled: true, reason: 'Enterprise pilot' });
  assert.equal(override.enabled, true);
  assert.equal(override.featureKey, 'ai_insights');
  assert.equal(audits.at(-1).action, 'feature_flag.workspace_override_set');
  assert.equal(audits.at(-1).workspaceId, workspaceId);
  const removed = await service.removeWorkspaceOverride(actor.userId, 'ai_insights', workspaceId);
  assert.equal(removed.removed, true);
  assert.equal(audits.at(-1).action, 'feature_flag.workspace_override_removed');
});

test('feature resolution applies workspace override, then global flag plus plan availability', async () => {
  const globalScopes = { ai_insights: false, website_analytics: true };
  const rows = [
    { workspaceId: null, key: 'ai_insights', scopeKey: 'feature:ai_insights', enabled: false, config: { plans: ['professional', 'business', 'enterprise'] } },
    { workspaceId: null, key: 'website_analytics', scopeKey: 'feature:website_analytics', enabled: true, config: { plans: ['starter', 'professional', 'business', 'enterprise'] } },
    { workspaceId, key: 'ai_insights', scopeKey: `feature:workspace:${workspaceId}:ai_insights`, enabled: true, config: { reason: 'Pilot' } },
  ];
  const prisma = {
    subscription: { findFirst: async () => ({ plan: { key: 'starter' } }) },
    featureFlag: {
      findMany: async ({ where }) => rows.filter((row) => row.workspaceId === null || row.workspaceId === where.OR[1].workspaceId),
    },
  };
  void globalScopes;
  const service = new FeatureFlagsService(prisma, { record: async () => {} }, { getSystemSettings: async () => ({ freePlanEnabled: true }) });
  const resolved = await service.resolveForWorkspace(workspaceId);
  assert.equal(resolved.planKey, 'starter');
  assert.equal(resolved.features.find((feature) => feature.key === 'website_analytics').enabled, true);
  // Workspace override opts the workspace into ai_insights even though both the plan and global flag exclude it.
  assert.equal(resolved.features.find((feature) => feature.key === 'ai_insights').enabled, true);
  assert.equal(resolved.features.find((feature) => feature.key === 'ai_insights').source, 'workspace_override');
  // Features not available on the starter plan and without an override stay disabled.
  assert.equal(resolved.features.find((feature) => feature.key === 'advanced_reports').enabled, false);
  assert.equal(resolved.features.find((feature) => feature.key === 'advanced_reports').source, 'plan');
});

test('feature resolution falls back to the free plan only while the free plan is enabled', async () => {
  const rows = [{ workspaceId: null, key: 'website_analytics', scopeKey: 'feature:website_analytics', enabled: true, config: { plans: ['starter', 'professional', 'business', 'enterprise'] } }];
  const prisma = {
    subscription: { findFirst: async () => null },
    featureFlag: { findMany: async () => rows },
  };
  const enabledService = new FeatureFlagsService(prisma, { record: async () => {} }, { getSystemSettings: async () => ({ freePlanEnabled: true }) });
  assert.equal((await enabledService.resolveForWorkspace(workspaceId)).planKey, 'free');
  const disabledService = new FeatureFlagsService(prisma, { record: async () => {} }, { getSystemSettings: async () => ({ freePlanEnabled: false }) });
  const resolved = await disabledService.resolveForWorkspace(workspaceId);
  assert.equal(resolved.planKey, null);
  assert.equal(resolved.features.every((feature) => feature.enabled === false), true);
});

function buildAnnouncements(overrides = {}) {
  const calls = { creates: [], updates: [], audits: [], createMany: [], upserts: [] };
  const existingRow = overrides.existing ?? {
    id: announcementId,
    title: 'Scheduled update',
    body: 'Maintenance window',
    type: 'INFORMATION',
    audience: 'ALL_USERS',
    planKey: null,
    workspaceId: null,
    status: 'DRAFT',
    isEnabled: true,
    startsAt: null,
    endsAt: null,
    createdById: actor.userId,
    updatedById: actor.userId,
    createdAt: now,
    updatedAt: now,
    ...(overrides.existing ?? {}),
  };
  let currentRow = { ...existingRow };
  const prisma = {
    announcement: {
      findUnique: async () => overrides.existing === null ? null : currentRow,
      findFirst: async () => overrides.visible ?? { id: announcementId, workspaceId: null },
      findMany: async (args) => { calls.findManyArgs = args; return overrides.listItems ?? [currentRow]; },
      create: async (args) => { calls.creates.push(args); return { ...currentRow, ...args.data, _count: { deliveries: 0 } }; },
      update: async (args) => { calls.updates.push(args); currentRow = { ...currentRow, ...args.data }; return currentRow; },
    },
    announcementDelivery: {
      groupBy: async () => [],
      count: async () => 0,
      findMany: async () => overrides.deliveries ?? [],
      findUnique: async () => overrides.delivery ?? null,
      createMany: async (args) => { calls.createMany.push(args); return { count: args.data.length }; },
      upsert: async (args) => { calls.upserts.push(args); return args.create; },
    },
    subscriptionPlan: {
      findUnique: async ({ where }) => (where.key === 'professional' ? { key: 'professional' } : null),
      findMany: async () => [{ key: 'free', name: 'Free' }],
    },
    workspace: {
      findFirst: async ({ where }) => (where.id === workspaceId ? { id: workspaceId } : null),
      findMany: async () => [{ id: workspaceId, name: 'Acme', slug: 'acme' }],
    },
    subscription: { findFirst: async () => ({ plan: { key: 'professional' } }) },
    ...overrides.prisma,
  };
  prisma.$transaction = async (fn) => fn(prisma);
  const audit = { record: async (entry) => calls.audits.push(entry) };
  const access = {
    requireAdminPermission: async () => ({}),
    requireWorkspacePermission: async () => ({}),
  };
  const settings = { getSystemSettings: async () => ({ freePlanEnabled: true }) };
  const service = new AnnouncementsService(prisma, access, audit, settings);
  return { service, calls, prisma };
}

test('announcement audience targeting requires a valid plan or workspace and clears unused targets', async () => {
  const { service } = buildAnnouncements();
  await assert.rejects(() => service.create(actor, { title: 'Plan note', body: 'Body text', audience: 'PLAN' }), BadRequestException);
  await assert.rejects(() => service.create(actor, { title: 'Plan note', body: 'Body text', audience: 'PLAN', planKey: 'ghost' }), BadRequestException);
  await assert.rejects(() => service.create(actor, { title: 'Workspace note', body: 'Body text', audience: 'WORKSPACE' }), BadRequestException);
  const created = await service.create(actor, { title: 'Plan note', body: 'Body text', audience: 'PLAN', planKey: 'professional' });
  assert.equal(created.audience, 'PLAN');
  assert.equal(created.planKey, 'professional');
  assert.equal(created.workspaceId, null);
  assert.equal(created.status, 'DRAFT');
});

test('scheduling and publishing validate the time window', async () => {
  const { service } = buildAnnouncements();
  await assert.rejects(() => service.create(actor, { title: 'Scheduled', body: 'Body text', status: 'SCHEDULED' }), BadRequestException);
  await assert.rejects(() => service.create(actor, { title: 'Scheduled', body: 'Body text', status: 'SCHEDULED', startsAt: past }), BadRequestException);
  await assert.rejects(() => service.create(actor, { title: 'Scheduled', body: 'Body text', startsAt: future, endsAt: past }), BadRequestException);
  await assert.rejects(() => service.schedule(actor, announcementId, { startsAt: past }), BadRequestException);
  const scheduled = await service.schedule(actor, announcementId, { startsAt: future });
  assert.equal(scheduled.status, 'SCHEDULED');
  assert.equal(scheduled.isEnabled, true);
  const expired = buildAnnouncements({
    existing: {
      id: announcementId, title: 'Expired', body: 'Body text', type: 'INFORMATION', audience: 'ALL_USERS',
      planKey: null, workspaceId: null, status: 'DRAFT', isEnabled: true, startsAt: null, endsAt: new Date(Date.now() - 1000),
      createdById: actor.userId, updatedById: actor.userId, createdAt: now, updatedAt: now,
    },
  });
  await assert.rejects(() => expired.service.publish(actor, announcementId), BadRequestException);
});

test('announcement lifecycle publishes, toggles and archives with audit entries', async () => {
  const { service, calls } = buildAnnouncements({
    existing: {
      id: announcementId, title: 'Live update', body: 'Body text', type: 'INFORMATION', audience: 'ALL_USERS',
      planKey: null, workspaceId: null, status: 'DRAFT', isEnabled: true, startsAt: null, endsAt: null,
      createdById: actor.userId, updatedById: actor.userId, createdAt: now, updatedAt: now,
    },
  });
  const published = await service.publish(actor, announcementId);
  assert.equal(published.status, 'PUBLISHED');
  assert.equal(published.isEnabled, true);
  assert.ok(published.startsAt <= new Date());
  const disabled = await service.setEnabled(actor, announcementId, false);
  assert.equal(disabled.isEnabled, false);
  const archived = await service.archive(actor, announcementId);
  assert.equal(archived.status, 'ARCHIVED');
  assert.equal(archived.isEnabled, false);
  assert.deepEqual(calls.audits.map((entry) => entry.action), ['announcement.published', 'announcement.disabled', 'announcement.archived']);
});

test('expired announcements cannot be published', async () => {
  const { service } = buildAnnouncements({
    existing: {
      id: announcementId, title: 'Old update', body: 'Body text', type: 'INFORMATION', audience: 'ALL_USERS',
      planKey: null, workspaceId: null, status: 'DRAFT', isEnabled: true, startsAt: null, endsAt: new Date(Date.now() - 1000),
      createdById: actor.userId, updatedById: actor.userId, createdAt: now, updatedAt: now,
    },
  });
  await assert.rejects(() => service.publish(actor, announcementId), BadRequestException);
});

test('subscriber announcements record delivery and hide dismissed items', async () => {
  const row = {
    id: announcementId, title: 'Hello', body: 'World', type: 'INFORMATION', audience: 'ALL_USERS',
    planKey: null, workspaceId: null, status: 'PUBLISHED', isEnabled: true, startsAt: null, endsAt: null,
    createdById: actor.userId, updatedById: actor.userId, createdAt: now, updatedAt: now,
  };
  const { service, calls } = buildAnnouncements({
    listItems: [row],
    deliveries: [{ id: 'd1', announcementId, userId: actor.userId, deliveredAt: now, seenAt: null, dismissedAt: null }],
  });
  const result = await service.listForWorkspace(actor, workspaceId);
  assert.equal(result.items.length, 1);
  assert.equal(calls.createMany[0].skipDuplicates, true);
  assert.equal(calls.createMany[0].data[0].announcementId, announcementId);
  const hidden = buildAnnouncements({
    listItems: [row],
    deliveries: [{ id: 'd1', announcementId, userId: actor.userId, deliveredAt: now, seenAt: now, dismissedAt: now }],
  });
  assert.equal((await hidden.service.listForWorkspace(actor, workspaceId)).items.length, 0);
});

test('marking seen and dismissing upsert the delivery row', async () => {
  const { service, calls } = buildAnnouncements();
  const seen = await service.markSeen(actor, workspaceId, announcementId);
  assert.equal(seen.seen, true);
  assert.ok(calls.upserts[0].update.seenAt instanceof Date);
  const dismissed = await service.dismiss(actor, workspaceId, announcementId);
  assert.equal(dismissed.dismissed, true);
  assert.ok(calls.upserts[1].create.dismissedAt instanceof Date);
});

test('updating an announcement to a plan audience validates and clears workspace targets', async () => {
  const existing = {
    id: announcementId, title: 'Hello', body: 'World', type: 'INFORMATION', audience: 'WORKSPACE',
    planKey: null, workspaceId, status: 'DRAFT', isEnabled: true, startsAt: null, endsAt: null,
    createdById: actor.userId, updatedById: actor.userId, createdAt: now, updatedAt: now,
  };
  const { service, calls } = buildAnnouncements({ existing });
  await assert.rejects(() => service.update(actor, announcementId, { audience: 'PLAN' }), BadRequestException);
  await service.update(actor, announcementId, { audience: 'PLAN', planKey: 'professional' });
  const update = calls.updates[0].data;
  assert.equal(update.audience, 'PLAN');
  assert.equal(update.planKey, 'professional');
  assert.equal(update.workspaceId, null);
});

test('maintenance mode blocks subscriber routes while exempting auth, admin, platform and health', async () => {
  const reflector = { getAllAndOverride: () => undefined };
  const access = { requireWorkspacePermissions: async () => ({}), requireAdminPermissions: async () => ({}) };
  const guard = new PermissionsGuard(reflector, access, { isMaintenanceMode: async () => true });
  const contextFor = (url) => ({
    switchToHttp: () => ({ getRequest: () => ({ originalUrl: url }) }),
    getHandler: () => ({}),
    getClass: () => ({}),
  });
  await assert.rejects(() => guard.canActivate(contextFor('/api/v1/workspaces/1/reports')), ServiceUnavailableException);
  assert.equal(await guard.canActivate(contextFor('/api/v1/admin/platform-settings')), true);
  assert.equal(await guard.canActivate(contextFor('/api/v1/auth/login')), true);
  assert.equal(await guard.canActivate(contextFor('/api/v1/platform/branding')), true);
  assert.equal(await guard.canActivate(contextFor('/api/v1/health')), true);
});

test('disabling the free plan prevents workspaces without a subscription from receiving its features', async () => {
  let freeLookups = 0;
  const prisma = {
    subscription: { findFirst: async () => null },
    subscriptionPlan: {
      findUnique: async () => {
        freeLookups += 1;
        return { id: 'free', key: 'free', name: 'Free', currency: 'USD', amount: 0, annualAmount: null, trialDays: 0, seatLimit: 1, maxConnectedAccounts: 1, maxWebsites: 1, analyticsHistoryDays: 7, maxReportsPerMonth: 5, maxAiRequestsPerMonth: 2, features: [{ key: 'ai_insights', label: 'AI' }] };
      },
    },
  };
  const disabled = new EntitlementsService(prisma, { getSystemSettings: async () => ({ freePlanEnabled: false }) });
  const snapshot = await disabled.snapshot(workspaceId);
  assert.equal(snapshot.plan, null);
  assert.deepEqual(snapshot.features, []);
  assert.equal(freeLookups, 0);
  const enabled = new EntitlementsService(prisma, { getSystemSettings: async () => ({ freePlanEnabled: true }) });
  const freeSnapshot = await enabled.snapshot(workspaceId);
  assert.equal(freeSnapshot.plan.key, 'free');
  assert.deepEqual(freeSnapshot.features, ['ai_insights']);
});

test('registration is refused when platform registration is disabled', async () => {
  const service = new AuthService(
    {},
    {},
    {},
    {},
    {},
    {},
    { getSystemSettings: async () => ({ registrationEnabled: false, defaultPlanKey: 'free' }) },
  );
  await assert.rejects(() => service.register({ email: 'new@example.com', password: 'StrongPassword!1', name: 'New User' }), (error) => {
    assert.ok(error instanceof ForbiddenException);
    assert.equal(error.getResponse().code, 'REGISTRATION_DISABLED');
    return true;
  });
});
