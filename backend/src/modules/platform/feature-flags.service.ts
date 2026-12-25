import { BadRequestException, Injectable, NotFoundException } from '@nestjs/common';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { FREE_PLAN_KEY } from '../billing/entitlements.constants';
import {
  PLATFORM_FEATURES,
  PLATFORM_FEATURE_BY_KEY,
  globalFeatureScope,
  isPlatformFeatureKey,
  workspaceFeatureScope,
  type PlatformFeatureKey,
} from './platform.constants';
import { PlatformSettingsService } from './platform-settings.service';

export interface UpdateFeatureFlagInput {
  enabled?: boolean;
  planKeys?: string[];
}

export interface WorkspaceOverrideInput {
  enabled: boolean;
  reason: string;
}

function configObject(config: Prisma.JsonValue | null): Record<string, unknown> {
  return config && typeof config === 'object' && !Array.isArray(config) ? (config as Record<string, unknown>) : {};
}

function planKeysFromConfig(config: Prisma.JsonValue | null): string[] {
  const plans = configObject(config).plans;
  return Array.isArray(plans) ? plans.filter((value): value is string => typeof value === 'string') : [];
}

function reasonFromConfig(config: Prisma.JsonValue | null): string | null {
  const reason = configObject(config).reason;
  return typeof reason === 'string' ? reason : null;
}

/**
 * Product feature flags: global kill-switch + plan availability stored on the global
 * FeatureFlag row, plus justified per-workspace overrides. Deliberately independent
 * from `IntegrationProvider` — this service never reads or writes the integration
 * catalogue.
 */
@Injectable()
export class FeatureFlagsService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
    private readonly settings: PlatformSettingsService,
  ) {}

  private requireFeature(key: string): PlatformFeatureKey {
    if (!isPlatformFeatureKey(key)) throw new BadRequestException('Unknown feature flag');
    return key;
  }

  private async knownPlanKeys(keys: string[]): Promise<string[]> {
    const normalized = [...new Set(keys.map((key) => key.trim().toLowerCase()).filter(Boolean))];
    if (!normalized.length) return normalized;
    const plans = await this.prisma.subscriptionPlan.findMany({ where: { key: { in: normalized } }, select: { key: true } });
    const found = new Set(plans.map((plan) => plan.key));
    const unknown = normalized.filter((key) => !found.has(key));
    if (unknown.length) throw new BadRequestException(`Unknown plan keys: ${unknown.join(', ')}`);
    return normalized;
  }

  async listAdmin() {
    const [rows, plans, workspaces] = await Promise.all([
      this.prisma.featureFlag.findMany({
        where: { key: { in: [...PLATFORM_FEATURES.map((feature) => feature.key)] } },
        orderBy: { updatedAt: 'desc' },
      }),
      this.prisma.subscriptionPlan.findMany({
        select: { key: true, name: true, isActive: true },
        orderBy: { displayOrder: 'asc' },
      }),
      this.prisma.workspace.findMany({
        where: { deletedAt: null },
        select: { id: true, name: true, slug: true },
        orderBy: { name: 'asc' },
        take: 200,
      }),
    ]);
    const workspaceNames = new Map(workspaces.map((workspace) => [workspace.id, workspace.name]));
    const features = PLATFORM_FEATURES.map((definition) => {
      const globalRow = rows.find((row) => row.workspaceId === null && row.key === definition.key && row.scopeKey === globalFeatureScope(definition.key));
      const overrides = rows
        .filter((row) => row.workspaceId !== null && row.key === definition.key)
        .map((row) => ({
          workspaceId: row.workspaceId as string,
          workspaceName: workspaceNames.get(row.workspaceId as string) ?? 'Unknown workspace',
          enabled: row.enabled,
          reason: reasonFromConfig(row.config),
          updatedAt: row.updatedAt,
        }))
        .sort((a, b) => a.workspaceName.localeCompare(b.workspaceName));
      return {
        key: definition.key,
        name: definition.name,
        description: definition.description,
        enabled: globalRow?.enabled ?? definition.defaultEnabled,
        planKeys: globalRow ? planKeysFromConfig(globalRow.config) : [...definition.defaultPlans],
        defaultEnabled: definition.defaultEnabled,
        defaultPlans: [...definition.defaultPlans],
        updatedAt: globalRow?.updatedAt ?? null,
        overrides,
      };
    });
    return {
      features,
      plans: plans.map((plan) => ({ key: plan.key, name: plan.name, isActive: plan.isActive })),
      workspaces,
    };
  }

  async updateGlobal(actorId: string | null, rawKey: string, input: UpdateFeatureFlagInput) {
    const key = this.requireFeature(rawKey);
    const definition = PLATFORM_FEATURE_BY_KEY[key];
    if (input.enabled === undefined && input.planKeys === undefined) throw new BadRequestException('No feature flag changes supplied');
    const existing = await this.prisma.featureFlag.findUnique({ where: { scopeKey: globalFeatureScope(key) } });
    const currentPlans = existing ? planKeysFromConfig(existing.config) : [...definition.defaultPlans];
    const planKeys = input.planKeys !== undefined ? await this.knownPlanKeys(input.planKeys) : currentPlans;
    const enabled = input.enabled ?? existing?.enabled ?? definition.defaultEnabled;
    const config = { ...configObject(existing?.config ?? null), plans: planKeys };
    await this.prisma.$transaction(async (tx) => {
      await tx.featureFlag.upsert({
        where: { scopeKey: globalFeatureScope(key) },
        update: { enabled, config: config as Prisma.InputJsonValue, workspaceId: null },
        create: {
          scopeKey: globalFeatureScope(key),
          key,
          workspaceId: null,
          enabled,
          config: config as Prisma.InputJsonValue,
        },
      });
      await this.audit.record(
        {
          actorId,
          action: 'feature_flag.updated',
          targetType: 'feature_flag',
          targetId: key,
          metadata: { enabled, planKeys },
        },
        tx,
      );
    });
    return { key, enabled, planKeys };
  }

  async setWorkspaceOverride(actorId: string | null, rawKey: string, workspaceId: string, input: WorkspaceOverrideInput) {
    const key = this.requireFeature(rawKey);
    const reason = input.reason.trim();
    if (reason.length < 4 || reason.length > 500) throw new BadRequestException('A justification of 4 to 500 characters is required for a workspace feature override');
    const workspace = await this.prisma.workspace.findFirst({ where: { id: workspaceId, deletedAt: null }, select: { id: true, name: true } });
    if (!workspace) throw new NotFoundException('Workspace not found');
    const config = { reason };
    const scopeKey = workspaceFeatureScope(workspaceId, key);
    await this.prisma.$transaction(async (tx) => {
      await tx.featureFlag.upsert({
        where: { scopeKey },
        update: { enabled: input.enabled, config: config as Prisma.InputJsonValue },
        create: { scopeKey, workspaceId, key, enabled: input.enabled, config: config as Prisma.InputJsonValue },
      });
      await this.audit.record(
        {
          actorId,
          workspaceId,
          action: 'feature_flag.workspace_override_set',
          targetType: 'feature_flag',
          targetId: `${key}:${workspaceId}`,
          metadata: { feature: key, enabled: input.enabled, reason },
        },
        tx,
      );
    });
    return { featureKey: key, workspaceId, workspaceName: workspace.name, enabled: input.enabled, reason };
  }

  async removeWorkspaceOverride(actorId: string | null, rawKey: string, workspaceId: string) {
    const key = this.requireFeature(rawKey);
    const result = await this.prisma.$transaction(async (tx) => {
      const removed = await tx.featureFlag.deleteMany({ where: { scopeKey: workspaceFeatureScope(workspaceId, key) } });
      if (!removed.count) throw new NotFoundException('Workspace feature override not found');
      await this.audit.record(
        {
          actorId,
          workspaceId,
          action: 'feature_flag.workspace_override_removed',
          targetType: 'feature_flag',
          targetId: `${key}:${workspaceId}`,
          metadata: { feature: key },
        },
        tx,
      );
      return removed;
    });
    return { removed: result.count > 0 };
  }

  /** Effective flags for a workspace: workspace override wins, otherwise global + plan. */
  async resolveForWorkspace(workspaceId: string) {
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
    let planKey: string | null = subscription?.plan.key ?? null;
    if (!planKey) {
      const settings = await this.settings.getSystemSettings();
      if (settings.freePlanEnabled) planKey = FREE_PLAN_KEY;
    }
    const rows = await this.prisma.featureFlag.findMany({
      where: {
        key: { in: [...PLATFORM_FEATURES.map((feature) => feature.key)] },
        OR: [{ workspaceId: null }, { workspaceId }],
      },
    });
    const features = PLATFORM_FEATURES.map((definition) => {
      const override = rows.find((row) => row.workspaceId === workspaceId && row.key === definition.key);
      if (override) {
        return { key: definition.key, name: definition.name, enabled: override.enabled, source: 'workspace_override' as const };
      }
      const globalRow = rows.find((row) => row.workspaceId === null && row.key === definition.key && row.scopeKey === globalFeatureScope(definition.key));
      const globalEnabled = globalRow?.enabled ?? definition.defaultEnabled;
      const plans = globalRow ? planKeysFromConfig(globalRow.config) : [...definition.defaultPlans];
      return {
        key: definition.key,
        name: definition.name,
        enabled: globalEnabled && planKey !== null && plans.includes(planKey),
        source: 'plan' as const,
      };
    });
    return { workspaceId, planKey, features };
  }

  async isEnabledForWorkspace(workspaceId: string, key: PlatformFeatureKey): Promise<boolean> {
    const resolved = await this.resolveForWorkspace(workspaceId);
    return resolved.features.find((feature) => feature.key === key)?.enabled ?? false;
  }
}
