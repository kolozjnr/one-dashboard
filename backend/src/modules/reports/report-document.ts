import type { ReportTypeId } from './reports.constants';

/**
 * Serialized report document. It doubles as the stored preview JSON, so the
 * Reports page can render a previous report without re-running analytics
 * queries, and as the input for every file serializer.
 */
export interface ReportDocument {
  title: string;
  type: ReportTypeId;
  typeLabel: string;
  generatedAt: string;
  range: { from: string; to: string };
  scope: {
    period: string;
    accounts: string[];
    platforms: string[];
    websites: string[];
    metrics: string[];
  };
  summary: string[];
  metrics: ReportMetric[];
  series: { title: string; metric: string; points: ReportSeriesPoint[] } | null;
  table: ReportTable;
  notes: string[];
}

export interface ReportMetric {
  id: string;
  label: string;
  value: number | null;
  displayValue: string | null;
  unit: string | null;
  available: boolean;
  complete: boolean;
  previousValue: number | null;
  previousDisplayValue: string | null;
  changePct: number | null;
}

export interface ReportSeriesPoint {
  label: string;
  value: number | null;
  available: boolean;
}

export interface ReportTableColumn {
  key: string;
  label: string;
  align?: 'left' | 'right';
}

export interface ReportTable {
  title: string;
  columns: ReportTableColumn[];
  rows: Array<Record<string, string | number | null>>;
}

export function formatDocValue(value: string | number | null | undefined): string {
  return value === null || value === undefined ? '' : String(value);
}
