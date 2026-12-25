import { BadRequestException, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma } from '@prisma/client';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { BrandAssetsService } from './brand-assets.service';
import {
  BRAND_ASSET_FIELD_BY_KIND,
  DEFAULT_BRANDING,
  DEFAULT_SYSTEM_SETTINGS,
  DEFAULT_THEMES,
  PLATFORM_BRAND_SCOPE,
  SYSTEM_SETTING_KEY_BY_DB,
  SYSTEM_SETTING_KEYS,
  type BrandAssetKind,
  type BrandingDefaults,
  type DefaultTheme,
  type SystemSettings,
} from './platform.constants';

export interface BrandingView {
  brandName: string;
  logoUrl: string | null;
  lightLogoUrl: string | null;
  darkLogoUrl: string | null;
  faviconUrl: string | null;
  description: string;
  primaryColor: string;
  secondaryColor: string;
  accentColor: string;
  supportEmail: string;
  publicUrl: string;
  updatedAt: Date | null;
}

export interface UpdateSystemSettingsInput {
  defaultCurrency?: string;
  defaultTimezone?: string;
  defaultLanguage?: string;
  registrationEnabled?: boolean;
  maintenanceMode?: boolean;
  freePlanEnabled?: boolean;
  defaultPlanKey?: string;
  defaultTheme?: string;
}

export interface UpdateBrandingInput {
  brandName?: string;
  logoUrl?: string | null;
  lightLogoUrl?: string | null;
  darkLogoUrl?: string | null;
  faviconUrl?: string | null;
  description?: string;
  primaryColor?: string;
  secondaryColor?: string;
  accentColor?: string;
  supportEmail?: string;
  publicUrl?: string;
}

const CACHE_TTL_MS = 5_000;
const HEX_COLOR = /^#[0-9a-fA-F]{6}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function normalizeCurrency(value: string): string {
  const currency = value.trim().toUpperCase();
  if (!/^[A-Z]{3}$/.test(currency)) throw new BadRequestException('Default currency must be a three-letter ISO 4217 code');
  const supported = (Intl as unknown as { supportedValuesOf?: (key: string) => string[] }).supportedValuesOf;
  if (typeof supported === 'function' && !supported('currency').includes(currency)) {
    throw new BadRequestException('Default currency is not a supported ISO 4217 code');
  }
  return currency;
}

export function normalizeTimezone(value: string): string {
  const timezone = value.trim();
  if (!timezone || timezone.length > 100) throw new BadRequestException('Default timezone is required');
  try {
    new Intl.DateTimeFormat('en-US', { timeZone: timezone }).format(new Date());
  } catch {
    throw new BadRequestException('Default timezone must be a valid IANA timezone name');
  }
  return timezone;
}

export function normalizeLanguage(value: string): string {
  const language = value.trim();
  if (!language || language.length > 35 || !/^[A-Za-z]{2,3}(-[A-Za-z0-9]{2,8})*$/.test(language)) {
    throw new BadRequestException('Default language must be a valid language tag such as en or en-US');
  }
  try {
    Intl.getCanonicalLocales(language);
  } catch {
    throw new BadRequestException('Default language must be a valid language tag such as en or en-US');
  }
  return language;
}

export function normalizeTheme(value: string): DefaultTheme {
  const theme = value.trim().toLowerCase();
  if (!(DEFAULT_THEMES as readonly string[]).includes(theme)) {
    throw new BadRequestException('Default theme must be system, light or dark');
  }
  return theme as DefaultTheme;
}

export function normalizeHexColor(value: string, label: string): string {
  const color = value.trim();
  if (!HEX_COLOR.test(color)) throw new BadRequestException(`${label} must be a six-digit hex color such as #ff5c39`);
  return color.toLowerCase();
}

export function normalizeHttpUrl(value: string, label: string): string {
  const trimmed = value.trim();
  if (trimmed.length > 2048) throw new BadRequestException(`${label} is too long`);
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new BadRequestException(`${label} must be a valid URL`);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new BadRequestException(`${label} must use http or https`);
  }
  return trimmed;
}

function coerceStoredBoolean(value: unknown, fallback: boolean): boolean {
  return typeof value === 'boolean' ? value : fallback;
}

function coerceStoredString(value: unknown, fallback: string): string {
  return typeof value === 'string' && value.trim() ? value : fallback;
}

@Injectable()
export class PlatformSettingsService {
  private cache: { value: SystemSettings; expiresAt: number } | null = null;

  constructor(
    private readonly prisma: PrismaService,
    private readonly config: ConfigService,
    private readonly assets: BrandAssetsService,
    private readonly audit: AuditService,
  ) {}

  private async loadSystemSettings(): Promise<SystemSettings> {
    const rows = await this.prisma.systemSetting.findMany({
      where: { key: { in: Object.values(SYSTEM_SETTING_KEYS) } },
    });
    const result: SystemSettings = { ...DEFAULT_SYSTEM_SETTINGS };
    for (const row of rows) {
      const field = SYSTEM_SETTING_KEY_BY_DB[row.key];
      if (!field) continue;
      const value = row.value;
      try {
        if (field === 'defaultCurrency') result.defaultCurrency = normalizeCurrency(coerceStoredString(value, DEFAULT_SYSTEM_SETTINGS.defaultCurrency));
        else if (field === 'defaultTimezone') result.defaultTimezone = normalizeTimezone(coerceStoredString(value, DEFAULT_SYSTEM_SETTINGS.defaultTimezone));
        else if (field === 'defaultLanguage') result.defaultLanguage = normalizeLanguage(coerceStoredString(value, DEFAULT_SYSTEM_SETTINGS.defaultLanguage));
        else if (field === 'registrationEnabled') result.registrationEnabled = coerceStoredBoolean(value, DEFAULT_SYSTEM_SETTINGS.registrationEnabled);
        else if (field === 'maintenanceMode') result.maintenanceMode = coerceStoredBoolean(value, DEFAULT_SYSTEM_SETTINGS.maintenanceMode);
        else if (field === 'freePlanEnabled') result.freePlanEnabled = coerceStoredBoolean(value, DEFAULT_SYSTEM_SETTINGS.freePlanEnabled);
        else if (field === 'defaultPlanKey') result.defaultPlanKey = coerceStoredString(value, DEFAULT_SYSTEM_SETTINGS.defaultPlanKey);
        else if (field === 'defaultTheme') result.defaultTheme = normalizeTheme(coerceStoredString(value, DEFAULT_SYSTEM_SETTINGS.defaultTheme));
      } catch {
        // Invalid legacy values fall back to the built-in default rather than
        // breaking every request that needs settings.
      }
    }
    return result;
  }

  async getSystemSettings(options: { fresh?: boolean } = {}): Promise<SystemSettings> {
    if (!options.fresh && this.cache && Date.now() < this.cache.expiresAt) return this.cache.value;
    const value = await this.loadSystemSettings();
    this.cache = { value, expiresAt: Date.now() + CACHE_TTL_MS };
    return value;
  }

  invalidateSystemSettingsCache(): void {
    this.cache = null;
  }

  async isMaintenanceMode(): Promise<boolean> {
    try {
      return (await this.getSystemSettings()).maintenanceMode;
    } catch {
      return false;
    }
  }

  async updateSystemSettings(actorId: string | null, input: UpdateSystemSettingsInput): Promise<SystemSettings> {
    const current = await this.getSystemSettings({ fresh: true });
    const next: SystemSettings = { ...current };
    const changed: Array<keyof SystemSettings> = [];

    if (input.defaultCurrency !== undefined) {
      next.defaultCurrency = normalizeCurrency(input.defaultCurrency);
      if (next.defaultCurrency !== current.defaultCurrency) changed.push('defaultCurrency');
    }
    if (input.defaultTimezone !== undefined) {
      next.defaultTimezone = normalizeTimezone(input.defaultTimezone);
      if (next.defaultTimezone !== current.defaultTimezone) changed.push('defaultTimezone');
    }
    if (input.defaultLanguage !== undefined) {
      next.defaultLanguage = normalizeLanguage(input.defaultLanguage);
      if (next.defaultLanguage !== current.defaultLanguage) changed.push('defaultLanguage');
    }
    if (input.registrationEnabled !== undefined) {
      next.registrationEnabled = input.registrationEnabled;
      if (next.registrationEnabled !== current.registrationEnabled) changed.push('registrationEnabled');
    }
    if (input.maintenanceMode !== undefined) {
      next.maintenanceMode = input.maintenanceMode;
      if (next.maintenanceMode !== current.maintenanceMode) changed.push('maintenanceMode');
    }
    if (input.freePlanEnabled !== undefined) {
      next.freePlanEnabled = input.freePlanEnabled;
      if (next.freePlanEnabled !== current.freePlanEnabled) changed.push('freePlanEnabled');
    }
    if (input.defaultTheme !== undefined) {
      next.defaultTheme = normalizeTheme(input.defaultTheme);
      if (next.defaultTheme !== current.defaultTheme) changed.push('defaultTheme');
    }
    if (input.defaultPlanKey !== undefined) {
      const key = input.defaultPlanKey.trim().toLowerCase();
      if (!/^[a-z][a-z0-9-]{1,79}$/.test(key)) throw new BadRequestException('Default plan key is invalid');
      next.defaultPlanKey = key;
      if (next.defaultPlanKey !== current.defaultPlanKey) changed.push('defaultPlanKey');
    }

    if (!next.freePlanEnabled && next.defaultPlanKey === 'free') {
      throw new BadRequestException('Choose another default subscription plan before disabling the free plan');
    }

    if (changed.includes('defaultPlanKey') || changed.includes('freePlanEnabled')) {
      const plan = await this.prisma.subscriptionPlan.findUnique({ where: { key: next.defaultPlanKey } });
      if (!plan || !plan.isActive) throw new BadRequestException('Default subscription plan must be an active plan');
    }

    if (!changed.length) return current;

    await this.prisma.$transaction(async (tx) => {
      for (const field of changed) {
        const key = SYSTEM_SETTING_KEYS[field];
        const value = next[field] as Prisma.InputJsonValue;
        await tx.systemSetting.upsert({
          where: { key },
          update: { value },
          create: { key, value },
        });
      }
      await this.audit.record(
        {
          actorId,
          action: 'settings.updated',
          targetType: 'platform_settings',
          targetId: 'system',
          metadata: { fields: changed },
        },
        tx,
      );
    });
    this.cache = { value: next, expiresAt: Date.now() + CACHE_TTL_MS };
    return next;
  }

  // ---- Branding ---------------------------------------------------------------------

  private brandingDefaults(): BrandingDefaults {
    return {
      ...DEFAULT_BRANDING,
      supportEmail: this.config.get<string>('SUPPORT_EMAIL')?.trim() || DEFAULT_BRANDING.supportEmail,
      publicUrl: this.config.get<string>('APP_BASE_URL')?.trim() || DEFAULT_BRANDING.publicUrl,
    };
  }

  async getBranding(): Promise<BrandingView> {
    const defaults = this.brandingDefaults();
    const row = await this.prisma.brandSettings.findUnique({ where: { scopeKey: PLATFORM_BRAND_SCOPE } });
    return {
      brandName: row?.name ?? defaults.brandName,
      logoUrl: row?.logoUrl ?? null,
      lightLogoUrl: row?.lightLogoUrl ?? null,
      darkLogoUrl: row?.darkLogoUrl ?? null,
      faviconUrl: row?.faviconUrl ?? null,
      description: row?.description ?? defaults.description,
      primaryColor: row?.primaryColor ?? defaults.primaryColor,
      secondaryColor: row?.secondaryColor ?? defaults.secondaryColor,
      accentColor: row?.accentColor ?? defaults.accentColor,
      supportEmail: row?.supportEmail ?? defaults.supportEmail,
      publicUrl: row?.publicUrl ?? defaults.publicUrl,
      updatedAt: row?.updatedAt ?? null,
    };
  }

  async updateBranding(actorId: string | null, input: UpdateBrandingInput): Promise<BrandingView> {
    const current = await this.getBranding();
    const next = { ...current };

    if (input.brandName !== undefined) {
      const name = input.brandName.trim();
      if (!name || name.length > 160) throw new BadRequestException('Brand name must be between 1 and 160 characters');
      next.brandName = name;
    }
    if (input.description !== undefined) {
      const description = input.description.trim();
      if (description.length > 500) throw new BadRequestException('Brand description must be 500 characters or fewer');
      next.description = description;
    }
    if (input.primaryColor !== undefined) next.primaryColor = normalizeHexColor(input.primaryColor, 'Primary color');
    if (input.secondaryColor !== undefined) next.secondaryColor = normalizeHexColor(input.secondaryColor, 'Secondary color');
    if (input.accentColor !== undefined) next.accentColor = normalizeHexColor(input.accentColor, 'Accent color');
    if (input.supportEmail !== undefined) {
      const email = input.supportEmail.trim();
      if (!email || email.length > 320 || !EMAIL.test(email)) throw new BadRequestException('Support email must be a valid email address');
      next.supportEmail = email;
    }
    if (input.publicUrl !== undefined) {
      const url = input.publicUrl.trim();
      if (!url) throw new BadRequestException('Public URL is required');
      next.publicUrl = normalizeHttpUrl(url, 'Public URL');
    }

    const assetFields = ['logoUrl', 'lightLogoUrl', 'darkLogoUrl', 'faviconUrl'] as const;
    const removedAssets: string[] = [];
    const updatedKinds: string[] = [];
    for (const field of assetFields) {
      const value = input[field];
      if (value === undefined) continue;
      const normalized = value === null || value.trim() === '' ? null : value.trim();
      if (normalized !== null) {
        if (normalized !== current[field]) {
          if (!this.assets.isManagedUrl(normalized) || !(await this.assets.exists(normalized))) {
            throw new BadRequestException('Brand images must be uploaded through the branding asset upload endpoint');
          }
        }
      }
      if (normalized !== current[field]) {
        if (current[field]) removedAssets.push(current[field] as string);
        next[field] = normalized;
        updatedKinds.push(field);
      }
    }

    const changed = (Object.keys(next) as Array<keyof BrandingView>).filter(
      (key) => key !== 'updatedAt' && next[key] !== current[key],
    );
    if (!changed.length) return current;

    await this.prisma.$transaction(async (tx) => {
      const data = {
        name: next.brandName,
        logoUrl: next.logoUrl,
        lightLogoUrl: next.lightLogoUrl,
        darkLogoUrl: next.darkLogoUrl,
        faviconUrl: next.faviconUrl,
        description: next.description || null,
        primaryColor: next.primaryColor,
        secondaryColor: next.secondaryColor,
        accentColor: next.accentColor,
        supportEmail: next.supportEmail,
        publicUrl: next.publicUrl,
        updatedById: actorId,
      };
      await tx.brandSettings.upsert({
        where: { scopeKey: PLATFORM_BRAND_SCOPE },
        update: data,
        create: { scopeKey: PLATFORM_BRAND_SCOPE, workspaceId: null, ...data },
      });
      await this.audit.record(
        {
          actorId,
          action: updatedKinds.length && updatedKinds.length === changed.length ? 'branding.asset_updated' : 'branding.updated',
          targetType: 'platform_settings',
          targetId: 'branding',
          metadata: { fields: changed.map(String), assets: updatedKinds },
        },
        tx,
      );
    });
    for (const url of removedAssets) {
      // Never delete a file that is still referenced by another branding slot.
      const stillReferenced = assetFields.some((field) => next[field] === url);
      if (!stillReferenced) await this.assets.removeByUrl(url);
    }
    return this.getBranding();
  }

  async updateBrandingAsset(actorId: string | null, kind: BrandAssetKind, file: Parameters<BrandAssetsService['store']>[1]): Promise<{ asset: Awaited<ReturnType<BrandAssetsService['store']>>; branding: BrandingView }> {
    const stored = await this.assets.store(kind, file);
    const field = BRAND_ASSET_FIELD_BY_KIND[kind];
    try {
      const branding = await this.updateBranding(actorId, { [field]: stored.url });
      return { asset: stored, branding };
    } catch (error) {
      // The row was never updated; do not leave an unreferenced file behind.
      await this.assets.removeByUrl(stored.url);
      throw error;
    }
  }

  async getPublicBranding(): Promise<{ branding: BrandingView; maintenanceMode: boolean }> {
    const [branding, settings] = await Promise.all([this.getBranding(), this.getSystemSettings()]);
    return { branding, maintenanceMode: settings.maintenanceMode };
  }

  async getAdminSettings() {
    const [branding, system, plans, workspaces] = await Promise.all([
      this.getBranding(),
      this.getSystemSettings({ fresh: true }),
      this.prisma.subscriptionPlan.findMany({
        where: { isActive: true },
        select: { key: true, name: true, currency: true, amount: true },
        orderBy: { displayOrder: 'asc' },
      }),
      this.prisma.workspace.findMany({
        where: { deletedAt: null },
        select: { id: true, name: true, slug: true },
        orderBy: { name: 'asc' },
        take: 200,
      }),
    ]);
    return {
      branding,
      system,
      plans: plans.map((plan) => ({ key: plan.key, name: plan.name, currency: plan.currency, amount: Number(plan.amount) })),
      workspaces,
      themes: [...DEFAULT_THEMES],
      limits: {
        assetMaxBytes: 2 * 1024 * 1024,
        assetKinds: Object.keys(BRAND_ASSET_FIELD_BY_KIND),
      },
    };
  }
}
