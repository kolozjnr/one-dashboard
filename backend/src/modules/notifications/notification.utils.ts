import type { ConfigService } from '@nestjs/config';

/** Absolute URL under the public app origin. Rejects absolute URLs to other hosts. */
export function appUrl(config: ConfigService, path: string, query?: Record<string, string>): string {
  const base = new URL(config.getOrThrow<string>('APP_BASE_URL'));
  const url = new URL(path.startsWith('/') ? path : `/${path}`, base);
  if (url.origin !== base.origin) return base.toString();
  for (const [key, value] of Object.entries(query ?? {})) url.searchParams.set(key, value);
  return url.toString();
}

export function formatMoney(amount: number, currency: string): string {
  try {
    return new Intl.NumberFormat('en-US', {
      style: 'currency',
      currency: currency.toUpperCase(),
      minimumFractionDigits: 2,
    }).format(amount);
  } catch {
    return `${currency.toUpperCase()} ${amount.toFixed(2)}`;
  }
}

export function formatDate(value: Date | string | null | undefined): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeZone: 'UTC' }).format(date);
}

export function formatDateTime(value: Date | string | null | undefined): string {
  if (!value) return '';
  const date = value instanceof Date ? value : new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-US', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'UTC' }).format(date);
}

/** Human-readable label for a provider/account pair without exposing ids or tokens. */
export function accountLabel(displayName: string | null | undefined, provider: string): string {
  return displayName?.trim() || provider;
}

export function localPart(email: string): string {
  return email.split('@')[0] || 'there';
}

export function truncate(value: string, max: number): string {
  return value.length <= max ? value : `${value.slice(0, max - 1)}…`;
}
