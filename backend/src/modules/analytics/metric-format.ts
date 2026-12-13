import type { MetricDefinition, MetricVisualization } from './metric-registry';

/**
 * Server-side equivalent of the dashboard formatter. Values are stored in a
 * canonical unit (`percent` metrics are 0-100, durations are seconds); this
 * function is presentation only and never changes the stored value.
 */

export interface FormatOptions {
  locale?: string;
  /** Currency override for `currency` metrics. */
  currency?: string;
  /** Maximum fraction digits for compact/number/decimal output. */
  maximumFractionDigits?: number;
}

function formatDuration(seconds: number): string {
  const total = Math.max(0, Math.round(seconds));
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const remainingSeconds = total % 60;
  if (hours > 0) return `${hours}h ${minutes}m`;
  if (minutes > 0) return `${minutes}m ${remainingSeconds}s`;
  return `${remainingSeconds}s`;
}

export function formatMetricValue(
  value: number | null | undefined,
  definition: Pick<MetricDefinition, 'visualization' | 'currencyCode'> | { visualization: MetricVisualization; currencyCode?: string },
  options: FormatOptions = {},
): string | null {
  if (value === null || value === undefined || !Number.isFinite(value)) return null;
  const locale = options.locale ?? 'en-US';

  switch (definition.visualization) {
    case 'compact':
      return new Intl.NumberFormat(locale, {
        notation: 'compact',
        maximumFractionDigits: options.maximumFractionDigits ?? 1,
      }).format(value);
    case 'percent':
      return `${new Intl.NumberFormat(locale, { maximumFractionDigits: options.maximumFractionDigits ?? 1 }).format(value)}%`;
    case 'decimal':
      return new Intl.NumberFormat(locale, { maximumFractionDigits: options.maximumFractionDigits ?? 1 }).format(value);
    case 'duration':
      return formatDuration(value);
    case 'currency':
      return new Intl.NumberFormat(locale, {
        style: 'currency',
        currency: options.currency ?? definition.currencyCode ?? 'USD',
        maximumFractionDigits: options.maximumFractionDigits ?? 2,
      }).format(value);
    case 'text':
      return String(value);
    case 'number':
    default:
      return new Intl.NumberFormat(locale, { maximumFractionDigits: options.maximumFractionDigits ?? 0 }).format(value);
  }
}
