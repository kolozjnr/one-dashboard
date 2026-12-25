// Platform-wide settings, feature flags and branding defaults shared by the public
// site, subscriber app and admin console.

export const PLATFORM_BRAND_SCOPE = 'platform';

export const SYSTEM_SETTING_PREFIX = 'system.';

export type DefaultTheme = 'system' | 'light' | 'dark';
export const DEFAULT_THEMES: readonly DefaultTheme[] = ['system', 'light', 'dark'];

export interface SystemSettings {
  defaultCurrency: string;
  defaultTimezone: string;
  defaultLanguage: string;
  registrationEnabled: boolean;
  maintenanceMode: boolean;
  freePlanEnabled: boolean;
  defaultPlanKey: string;
  defaultTheme: DefaultTheme;
}

export const DEFAULT_SYSTEM_SETTINGS: SystemSettings = {
  defaultCurrency: 'USD',
  defaultTimezone: 'UTC',
  defaultLanguage: 'en',
  registrationEnabled: true,
  maintenanceMode: false,
  freePlanEnabled: true,
  defaultPlanKey: 'free',
  defaultTheme: 'system',
};

export const SYSTEM_SETTING_KEYS: Record<keyof SystemSettings, string> = {
  defaultCurrency: `${SYSTEM_SETTING_PREFIX}defaultCurrency`,
  defaultTimezone: `${SYSTEM_SETTING_PREFIX}defaultTimezone`,
  defaultLanguage: `${SYSTEM_SETTING_PREFIX}defaultLanguage`,
  registrationEnabled: `${SYSTEM_SETTING_PREFIX}registrationEnabled`,
  maintenanceMode: `${SYSTEM_SETTING_PREFIX}maintenanceMode`,
  freePlanEnabled: `${SYSTEM_SETTING_PREFIX}freePlanEnabled`,
  defaultPlanKey: `${SYSTEM_SETTING_PREFIX}defaultPlanKey`,
  defaultTheme: `${SYSTEM_SETTING_PREFIX}defaultTheme`,
};

export const SYSTEM_SETTING_KEY_BY_DB = Object.fromEntries(
  Object.entries(SYSTEM_SETTING_KEYS).map(([field, key]) => [key, field as keyof SystemSettings]),
) as Record<string, keyof SystemSettings>;

export interface BrandingDefaults {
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
}

export const DEFAULT_BRANDING: BrandingDefaults = {
  brandName: 'Metrispot',
  logoUrl: null,
  lightLogoUrl: null,
  darkLogoUrl: null,
  faviconUrl: null,
  description: 'Clear insights for every channel.',
  primaryColor: '#ff5c39',
  secondaryColor: '#161c2d',
  accentColor: '#7556cf',
  supportEmail: 'support@metrispot.com',
  publicUrl: 'https://metrispot.com',
};

export const BRAND_ASSET_KINDS = ['logo', 'lightLogo', 'darkLogo', 'favicon'] as const;
export type BrandAssetKind = (typeof BRAND_ASSET_KINDS)[number];

export const BRAND_ASSET_FIELD_BY_KIND: Record<BrandAssetKind, 'logoUrl' | 'lightLogoUrl' | 'darkLogoUrl' | 'faviconUrl'> = {
  logo: 'logoUrl',
  lightLogo: 'lightLogoUrl',
  darkLogo: 'darkLogoUrl',
  favicon: 'faviconUrl',
};

// ---- Feature flags -----------------------------------------------------------------
// Product feature flags are intentionally independent from the integration provider
// catalogue (IntegrationProvider): a social platform can be connected without granting
// a product feature, and a feature flag never enables an integration.

export interface PlatformFeatureDefinition {
  key: PlatformFeatureKey;
  name: string;
  description: string;
  defaultEnabled: boolean;
  defaultPlans: readonly string[];
}

export const PLATFORM_FEATURE_KEYS = [
  'ai_insights',
  'advanced_reports',
  'website_analytics',
  'team_collaboration',
  'custom_dashboard_widgets',
  'scheduled_reports',
  'cross_platform_comparisons',
] as const;

export type PlatformFeatureKey = (typeof PLATFORM_FEATURE_KEYS)[number];

export const PLATFORM_FEATURES: readonly PlatformFeatureDefinition[] = [
  {
    key: 'ai_insights',
    name: 'AI Insights',
    description: 'Generate AI-assisted summaries and recommendations.',
    defaultEnabled: true,
    defaultPlans: ['professional', 'business', 'enterprise'],
  },
  {
    key: 'advanced_reports',
    name: 'Advanced Reports',
    description: 'Unlock detailed and customizable reports.',
    defaultEnabled: true,
    defaultPlans: ['professional', 'business', 'enterprise'],
  },
  {
    key: 'website_analytics',
    name: 'Website Analytics',
    description: 'Track traffic and engagement on connected websites.',
    defaultEnabled: true,
    defaultPlans: ['starter', 'professional', 'business', 'enterprise'],
  },
  {
    key: 'team_collaboration',
    name: 'Team Collaboration',
    description: 'Invite teammates to shared workspaces.',
    defaultEnabled: true,
    defaultPlans: ['professional', 'business', 'enterprise'],
  },
  {
    key: 'custom_dashboard_widgets',
    name: 'Custom Dashboard Widgets',
    description: 'Personalize analytics dashboards.',
    defaultEnabled: true,
    defaultPlans: ['business', 'enterprise'],
  },
  {
    key: 'scheduled_reports',
    name: 'Scheduled Reports',
    description: 'Deliver reports on a recurring schedule.',
    defaultEnabled: true,
    defaultPlans: ['business', 'enterprise'],
  },
  {
    key: 'cross_platform_comparisons',
    name: 'Cross-Platform Comparisons',
    description: 'Compare performance across connected platforms.',
    defaultEnabled: true,
    defaultPlans: ['professional', 'business', 'enterprise'],
  },
];

export const PLATFORM_FEATURE_BY_KEY: Record<PlatformFeatureKey, PlatformFeatureDefinition> = Object.fromEntries(
  PLATFORM_FEATURES.map((feature) => [feature.key, feature]),
) as Record<PlatformFeatureKey, PlatformFeatureDefinition>;

export function isPlatformFeatureKey(value: string): value is PlatformFeatureKey {
  return (PLATFORM_FEATURE_KEYS as readonly string[]).includes(value);
}

export function globalFeatureScope(key: string): string {
  return `feature:${key}`;
}

export function workspaceFeatureScope(workspaceId: string, key: string): string {
  return `feature:workspace:${workspaceId}:${key}`;
}

// ---- Brand assets ------------------------------------------------------------------

export const BRAND_ASSET_URL_PREFIX = '/api/v1/platform/assets/';
export const BRAND_ASSET_MAX_BYTES = 2 * 1024 * 1024;
export const BRAND_ASSET_FILE_PATTERN = /^[a-z0-9][a-z0-9-]*\.[a-z0-9]+$/;
export const BRAND_ASSET_URL_PATTERN = /^\/api\/v1\/platform\/assets\/[a-z0-9][a-z0-9-]*\.[a-z0-9]+$/;
export const BRAND_ASSET_CONTENT_TYPES: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  webp: 'image/webp',
  svg: 'image/svg+xml',
  ico: 'image/x-icon',
};
