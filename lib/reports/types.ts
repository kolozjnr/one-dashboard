/**
 * Reports API types shared by the Reports page. Shapes mirror the backend
 * contract in `backend/src/modules/reports/`.
 */

export type ReportTypeId = "overall" | "social" | "website" | "audience" | "content";
export type ReportFormatId = "PDF" | "CSV" | "XLSX";
export type ReportStatus = "QUEUED" | "PROCESSING" | "COMPLETED" | "FAILED" | "EXPIRED";

export interface ReportTypeOption {
  id: ReportTypeId;
  label: string;
  description: string;
  defaultMetrics: string[];
  usesAccounts: boolean;
  usesPlatforms: boolean;
  usesWebsites: boolean;
}

export const REPORT_TYPE_OPTIONS: ReportTypeOption[] = [
  {
    id: "overall",
    label: "Overall analytics report",
    description: "Headline numbers across every connected source in one document.",
    defaultMetrics: [
      "followers",
      "followerGrowth",
      "impressions",
      "reach",
      "engagement",
      "engagementRate",
      "visitors",
      "conversions",
    ],
    usesAccounts: true,
    usesPlatforms: true,
    usesWebsites: false,
  },
  {
    id: "social",
    label: "Social media performance",
    description: "Reach, engagement and growth per network for the period.",
    defaultMetrics: ["followers", "followerGrowth", "impressions", "reach", "engagement", "engagementRate", "postsPublished"],
    usesAccounts: true,
    usesPlatforms: true,
    usesWebsites: false,
  },
  {
    id: "website",
    label: "Website analytics",
    description: "Traffic, top pages, visitors and conversions for your sites.",
    defaultMetrics: ["sessions", "visitors", "pageViews", "conversions"],
    usesAccounts: false,
    usesPlatforms: false,
    usesWebsites: true,
  },
  {
    id: "audience",
    label: "Audience report",
    description: "Audience size, growth and demographic highlights per source.",
    defaultMetrics: ["followers", "followerGrowth", "reach", "audienceDemographics"],
    usesAccounts: true,
    usesPlatforms: true,
    usesWebsites: false,
  },
  {
    id: "content",
    label: "Content performance",
    description: "Top-performing content ranked by reach and engagement.",
    defaultMetrics: ["postsPublished", "impressions", "reach", "engagement", "engagementRate"],
    usesAccounts: true,
    usesPlatforms: true,
    usesWebsites: false,
  },
];

export const REPORT_FORMAT_OPTIONS: Array<{ value: ReportFormatId; label: string; description: string }> = [
  { value: "PDF", label: "PDF", description: "A formatted document for sharing and printing." },
  { value: "CSV", label: "CSV", description: "Raw comma-separated values for any spreadsheet tool." },
  { value: "XLSX", label: "XLSX", description: "An Excel workbook with the summary, series and table." },
];

export interface ReportAccount {
  id: string;
  displayName: string;
  platform: string;
  platformLabel: string;
  status: string;
  capabilities: Array<{
    metricId: string;
    displayName: string;
    category: string;
    availability: string;
    unit?: string | null;
  }>;
}

export interface ReportCatalog {
  catalog: {
    common: Array<{ id: string; displayName: string; category: string; unit?: string | null }>;
    platformSpecific: Array<{ id: string; displayName: string; category: string; unit?: string | null }>;
    platforms: Array<{ platform: string; label: string; metrics: string[] }>;
  };
  accounts: ReportAccount[];
}

export interface ReportWebsite {
  id: string;
  name: string;
  domain: string;
  trackingEnabled: boolean;
}

export interface ReportScope {
  period: string;
  accounts: string[];
  platforms: string[];
  websites: string[];
  metrics: string[];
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

export interface ReportDocument {
  title: string;
  type: ReportTypeId;
  typeLabel: string;
  generatedAt: string;
  range: { from: string; to: string };
  scope: ReportScope;
  summary: string[];
  metrics: ReportMetric[];
  series: {
    title: string;
    metric: string;
    points: Array<{ label: string; value: number | null; available: boolean }>;
  } | null;
  table: {
    title: string;
    columns: Array<{ key: string; label: string; align?: "left" | "right" }>;
    rows: Array<Record<string, string | number | null>>;
  };
  notes: string[];
}

export interface ReportSummary {
  id: string;
  name: string;
  type: ReportTypeId;
  typeLabel: string;
  format: ReportFormatId;
  status: ReportStatus;
  dateFrom: string;
  dateTo: string;
  period: string;
  workspace: { id: string; name: string };
  requestedBy: { id: string | null; email: string; name: string } | null;
  createdAt: string;
  queuedAt: string;
  startedAt: string | null;
  completedAt: string | null;
  generationMs: number | null;
  expiresAt: string;
  sizeBytes: number | null;
  downloadCount: number;
  downloadedAt: string | null;
  downloadPath: string;
  fileName: string | null;
  contentType: string | null;
  errorCode: string | null;
  error: string | null;
}

export interface ReportDetail extends ReportSummary {
  document: ReportDocument | null;
  scope: ReportScope | null;
}

export interface ReportListResponse {
  reports: ReportSummary[];
  permissions: string[];
  usage: {
    reportsThisMonth: number;
    reportsRemaining: number | null;
    limit: number;
  };
  serverTime: string;
}
