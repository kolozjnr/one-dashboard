import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Prisma, type Report } from '@prisma/client';
import { createHash } from 'node:crypto';
import { mkdir, unlink, writeFile } from 'node:fs/promises';
import { dirname, join, resolve, sep } from 'node:path';
import { PrismaService } from '../../database/prisma.service';
import { AnalyticsService, resolveAnalyticsRange } from '../analytics/analytics.service';
import { isRegisteredMetric, metricLabel } from '../analytics/metric-registry';
import { reportToFormat } from './report-formats';
import type { ReportDocument, ReportMetric } from './report-document';
import {
  DEFAULT_REPORT_RETENTION_DAYS,
  platformLabel,
  reportType,
  type ReportFormatId,
  type ReportTypeId,
} from './reports.constants';

const CONTENT_TYPES: Record<ReportFormatId, string> = {
  PDF: 'application/pdf',
  CSV: 'text/csv; charset=utf-8',
  XLSX: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
};

const EXTENSIONS: Record<ReportFormatId, string> = { PDF: 'pdf', CSV: 'csv', XLSX: 'xlsx' };

export interface GeneratedReportArtifact {
  storageKey: string;
  fileName: string;
  contentType: string;
  sizeBytes: number;
  checksum: string;
  document: ReportDocument;
}

function dayLabel(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function sanitizeFileName(name: string): string {
  const cleaned = name
    .normalize('NFKD')
    .replace(/[^a-zA-Z0-9._-]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 120);
  return cleaned || 'report';
}

export function reportStorageRoot(config: ConfigService): string {
  const configured = config.get<string>('REPORT_STORAGE_DIR')?.trim();
  return resolve(configured || join(process.cwd(), 'storage', 'reports'));
}

/** Resolve a stored key under the report root; reject traversal attempts. */
export function reportStoragePath(root: string, storageKey: string): string {
  const target = resolve(root, storageKey);
  if (target !== root && !target.startsWith(`${root}${sep}`)) {
    throw new Error('Invalid report storage key');
  }
  return target;
}

@Injectable()
export class ReportGenerationService {
  private readonly logger = new Logger(ReportGenerationService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
    private readonly config: ConfigService,
  ) {}

  retentionDays(): number {
    const configured = Number(this.config.get<string>('REPORT_RETENTION_DAYS') ?? DEFAULT_REPORT_RETENTION_DAYS);
    return Number.isFinite(configured) && configured > 0 ? Math.floor(configured) : DEFAULT_REPORT_RETENTION_DAYS;
  }

  async generate(report: Report): Promise<GeneratedReportArtifact> {
    const document = await this.buildDocument(report);
    const format = report.format as ReportFormatId;
    const bytes = reportToFormat(document, format);
    const extension = EXTENSIONS[format];
    const storageKey = `${report.workspaceId}/${report.id}.${extension}`;
    const root = reportStorageRoot(this.config);
    const target = reportStoragePath(root, storageKey);

    await mkdir(dirname(target), { recursive: true });
    await writeFile(target, bytes, { mode: 0o600 });

    return {
      storageKey,
      fileName: `${sanitizeFileName(report.name)}.${extension}`,
      contentType: CONTENT_TYPES[format],
      sizeBytes: bytes.byteLength,
      checksum: createHash('sha256').update(bytes).digest('hex'),
      document,
    };
  }

  async remove(storageKey: string | null | undefined): Promise<void> {
    if (!storageKey) return;
    try {
      await unlink(reportStoragePath(reportStorageRoot(this.config), storageKey));
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== 'ENOENT') {
        this.logger.warn(`Could not remove report file ${storageKey}: ${(error as Error).message}`);
      }
    }
  }

  private async buildDocument(report: Report): Promise<ReportDocument> {
    const type = reportType(report.type);
    const range = resolveAnalyticsRange(report.dateFrom.toISOString(), report.dateTo.toISOString());
    const metricIds = report.metricIds.length ? report.metricIds : type.defaultMetrics;
    const period = `${dayLabel(range.from)} – ${dayLabel(range.to)}`;
    const generatedAt = new Date().toISOString();

    const scope = {
      period,
      accounts: [] as string[],
      platforms: report.platforms.map(platformLabel),
      websites: [] as string[],
      metrics: metricIds.map((id) => metricLabel(id)),
    };

    if (report.type === 'website' || (report.type === 'overall' && report.websiteIds.length)) {
      return this.buildWebsiteDocument(report, metricIds, scope, period, generatedAt, range);
    }
    return this.buildAnalyticsDocument(report, metricIds, scope, period, generatedAt, range);
  }

  private async buildAnalyticsDocument(
    report: Report,
    metricIds: string[],
    scope: ReportDocument['scope'],
    period: string,
    generatedAt: string,
    range: { from: Date; to: Date },
  ): Promise<ReportDocument> {
    const type = reportType(report.type);
    const accountIds = report.accountIds.length ? report.accountIds.join(',') : undefined;
    const platforms = report.platforms.length ? report.platforms.join(',') : undefined;
    const duration = range.to.getTime() - range.from.getTime();
    const previousRange = {
      since: new Date(range.from.getTime() - duration).toISOString(),
      until: new Date(range.from.getTime() - 1).toISOString(),
    };

    const [current, previous] = await Promise.all([
      this.analytics.summary(report.workspaceId, {
        since: range.from.toISOString(),
        until: range.to.toISOString(),
        metrics: metricIds.join(','),
        accountIds,
        platforms,
      }),
      this.analytics.summary(report.workspaceId, {
        ...previousRange,
        metrics: metricIds.join(','),
        accountIds,
        platforms,
      }),
    ]);

    if (report.accountIds.length) {
      const accounts = await this.prisma.connectedAccount.findMany({
        where: { workspaceId: report.workspaceId, id: { in: report.accountIds }, deletedAt: null },
        select: { id: true, displayName: true },
        orderBy: { displayName: 'asc' },
      });
      const labels = new Map(accounts.map((account) => [account.id, account.displayName]));
      scope.accounts = report.accountIds.map((id) => labels.get(id) ?? 'Connected account');
    }

    const metrics: ReportMetric[] = metricIds.map((id) => {
      const metric = current.metrics[id];
      const prior = previous.metrics[id];
      const value = metric?.value ?? null;
      const priorValue = prior?.value ?? null;
      const changePct =
        value === null || priorValue === null || priorValue === 0
          ? null
          : ((value - priorValue) / Math.abs(priorValue)) * 100;
      return {
        id,
        label: metric?.displayName ?? metricLabel(id),
        value,
        displayValue: metric?.displayValue ?? null,
        unit: metric?.unit ?? null,
        available: metric?.available ?? false,
        complete: metric?.complete ?? false,
        previousValue: priorValue,
        previousDisplayValue: prior?.displayValue ?? null,
        changePct,
      };
    });

    const available = metrics.filter((metric) => metric.available);
    const summary = [
      `${available.length} of ${metrics.length} selected metric${metrics.length === 1 ? '' : 's'} have data for ${period}.`,
      ...available.slice(0, 4).map((metric) => `${metric.label}: ${metric.displayValue ?? '—'}.`),
      ...(available.length < metrics.length
        ? ['Metrics without a supporting connected account or stored observation are marked as unavailable, never as zero.']
        : []),
    ];

    const notes: string[] = [];
    let series: ReportDocument['series'] = null;
    const seriesMetric = metricIds.find((id) => isRegisteredMetric(id));
    if (seriesMetric) {
      try {
        const seriesResult = await this.analytics.timeSeries(report.workspaceId, {
          metric: seriesMetric,
          since: range.from.toISOString(),
          until: range.to.toISOString(),
          interval: 'daily',
          accountIds,
          platforms,
        });
        if (seriesResult.points.length) {
          series = {
            title: `${metricLabel(seriesMetric)} over time`,
            metric: seriesMetric,
            points: seriesResult.points.map((point) => ({
              label: point.bucketStart.slice(0, 10),
              value: point.value,
              available: point.available,
            })),
          };
        }
      } catch {
        notes.push(`A daily series could not be built for ${metricLabel(seriesMetric)}; the summary totals are unaffected.`);
      }
    }

    let table: ReportDocument['table'] = {
      title: 'Selected metrics',
      columns: [
        { key: 'metric', label: 'Metric' },
        { key: 'value', label: 'Value', align: 'right' },
        { key: 'previous', label: 'Previous', align: 'right' },
        { key: 'change', label: 'Change %', align: 'right' },
        { key: 'availability', label: 'Availability' },
      ],
      rows: metrics.map((metric) => ({
        metric: metric.label,
        value: metric.displayValue,
        previous: metric.previousDisplayValue,
        change: metric.changePct === null ? null : Number(metric.changePct.toFixed(1)),
        availability: metric.available ? (metric.complete ? 'Available' : 'Partial') : 'Not available',
      })),
    };

    if (report.type === 'content') {
      try {
        const content = await this.analytics.topContent(report.workspaceId, {
          since: range.from.toISOString(),
          until: range.to.toISOString(),
          accountIds,
          platforms,
        });
        if (content.items.length) {
          table = {
            title: 'Top content',
            columns: [
              { key: 'content', label: 'Content' },
              { key: 'account', label: 'Account' },
              { key: 'published', label: 'Published' },
              { key: 'score', label: 'Engagement score', align: 'right' },
            ],
            rows: content.items.slice(0, 25).map((item) => ({
              content: (item.text ?? 'Untitled post').slice(0, 140),
              account: item.account?.displayName ?? 'Connected account',
              published: item.publishedAt ? new Date(item.publishedAt).toISOString().slice(0, 10) : '—',
              score: item.score,
            })),
          };
          notes.push('Top content is ranked by provider-reported engagement stored with each post.');
        }
      } catch {
        notes.push('Stored content could not be ranked for this range; the metric summary is complete.');
      }
    }

    if (current.order.length !== metricIds.length) {
      notes.push('Some metric ids were normalized before aggregation.');
    }

    return {
      title: report.name,
      type: report.type as ReportTypeId,
      typeLabel: type.label,
      generatedAt,
      range: { from: range.from.toISOString(), to: range.to.toISOString() },
      scope,
      summary,
      metrics,
      series,
      table,
      notes,
    };
  }

  private websiteMetricDefinitions(value: Record<string, number | null>): ReportMetric[] {
    return [
      { id: 'sessions', label: 'Sessions', value: value.sessions, displayValue: value.sessions === null ? null : value.sessions.toLocaleString('en-US') },
      { id: 'visitors', label: 'Website Visitors', value: value.visitors, displayValue: value.visitors === null ? null : value.visitors.toLocaleString('en-US') },
      { id: 'pageViews', label: 'Page Views', value: value.pageViews, displayValue: value.pageViews === null ? null : value.pageViews.toLocaleString('en-US') },
      { id: 'conversions', label: 'Conversions', value: value.conversions, displayValue: value.conversions === null ? null : value.conversions.toLocaleString('en-US') },
    ].map((metric) => ({
      ...metric,
      unit: 'count',
      available: metric.value !== null,
      complete: true,
      previousValue: null,
      previousDisplayValue: null,
      changePct: null,
    }));
  }

  private async buildWebsiteDocument(
    report: Report,
    metricIds: string[],
    scope: ReportDocument['scope'],
    period: string,
    generatedAt: string,
    range: { from: Date; to: Date },
  ): Promise<ReportDocument> {
    const type = reportType(report.type);
    const sites = await this.prisma.website.findMany({
      where: {
        workspaceId: report.workspaceId,
        deletedAt: null,
        ...(report.websiteIds.length ? { id: { in: report.websiteIds } } : {}),
      },
      select: { id: true, name: true, domain: true },
      orderBy: { name: 'asc' },
      take: 50,
    });
    scope.websites = sites.map((site) => site.name);

    if (!sites.length) {
      const metrics = this.websiteMetricDefinitions({ sessions: null, visitors: null, pageViews: null, conversions: null });
      return {
        title: report.name,
        type: report.type as ReportTypeId,
        typeLabel: type.label,
        generatedAt,
        range: { from: range.from.toISOString(), to: range.to.toISOString() },
        scope,
        summary: ['No website is connected to this workspace, so the report has no website data.'],
        metrics,
        series: null,
        table: { title: 'Top pages', columns: [{ key: 'path', label: 'Path' }, { key: 'views', label: 'Views', align: 'right' }], rows: [] },
        notes: ['Add and verify a website before generating a website analytics report.'],
      };
    }

    const siteIds = sites.map((site) => site.id);
    const totals = await this.websiteTotals(report.workspaceId, siteIds, range.from, range.to);
    const definitions = this.websiteMetricDefinitions(totals);
    const allowed = metricIds.length ? new Set(metricIds) : null;
    const metrics = definitions
      .filter((metric) => !allowed || allowed.has(metric.id))
      .map((metric) => ({ ...metric, available: metric.value !== null }));

    const topPages = await this.prisma.websiteEvent.groupBy({
      by: ['pagePath'],
      where: {
        workspaceId: report.workspaceId,
        websiteId: { in: siteIds },
        eventType: 'page_view',
        occurredAt: { gte: range.from, lte: range.to },
      },
      _count: { _all: true },
      orderBy: { _count: { pagePath: 'desc' } },
      take: 25,
    });

    const daily = await this.prisma.$queryRaw<Array<{ label: string; value: bigint }>>(Prisma.sql`
      SELECT to_char(date_trunc('day', "occurredAt"), 'YYYY-MM-DD') AS label, COUNT(*)::bigint AS value
      FROM "WebsiteEvent"
      WHERE "workspaceId" = ${report.workspaceId}::uuid
        AND "websiteId" = ANY(${siteIds}::uuid[])
        AND "eventType" = 'page_view'
        AND "occurredAt" >= ${range.from}
        AND "occurredAt" <= ${range.to}
      GROUP BY 1
      ORDER BY 1
    `);

    const summary = [
      `${totals.visitors.toLocaleString('en-US')} visitors and ${totals.sessions.toLocaleString('en-US')} sessions across ${sites.length} website${sites.length === 1 ? '' : 's'}.`,
      `${totals.pageViews.toLocaleString('en-US')} page views and ${totals.conversions.toLocaleString('en-US')} conversions were recorded for ${period}.`,
      ...(topPages[0] ? [`The most visited page was ${topPages[0].pagePath} with ${topPages[0]._count._all.toLocaleString('en-US')} views.`] : []),
    ];

    return {
      title: report.name,
      type: report.type as ReportTypeId,
      typeLabel: type.label,
      generatedAt,
      range: { from: range.from.toISOString(), to: range.to.toISOString() },
      scope,
      summary,
      metrics,
      series: daily.length
        ? {
            title: 'Daily page views',
            metric: 'pageViews',
            points: daily.map((point) => ({ label: point.label, value: Number(point.value), available: true })),
          }
        : null,
      table: {
        title: 'Top pages',
        columns: [
          { key: 'path', label: 'Path' },
          { key: 'views', label: 'Views', align: 'right' },
        ],
        rows: topPages.map((row) => ({ path: row.pagePath, views: row._count._all })),
      },
      notes: ['Website metrics are computed from first-party tracking events stored for the selected websites.'],
    };
  }

  private async websiteTotals(workspaceId: string, siteIds: string[], from: Date, to: Date) {
    const [sessions, visitors, pageViews, conversions] = await Promise.all([
      this.prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
        SELECT COUNT(DISTINCT "sessionId")::bigint AS count FROM "WebsiteEvent"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "websiteId" = ANY(${siteIds}::uuid[])
          AND "occurredAt" >= ${from} AND "occurredAt" <= ${to}
      `),
      this.prisma.$queryRaw<Array<{ count: bigint }>>(Prisma.sql`
        SELECT COUNT(DISTINCT COALESCE("visitorId", "sessionId"))::bigint AS count FROM "WebsiteEvent"
        WHERE "workspaceId" = ${workspaceId}::uuid AND "websiteId" = ANY(${siteIds}::uuid[])
          AND "occurredAt" >= ${from} AND "occurredAt" <= ${to}
      `),
      this.prisma.websiteEvent.count({
        where: { workspaceId, websiteId: { in: siteIds }, eventType: 'page_view', occurredAt: { gte: from, lte: to } },
      }),
      this.prisma.websiteEvent.count({
        where: { workspaceId, websiteId: { in: siteIds }, eventType: 'conversion', occurredAt: { gte: from, lte: to } },
      }),
    ]);
    return {
      sessions: Number(sessions[0]?.count ?? 0),
      visitors: Number(visitors[0]?.count ?? 0),
      pageViews,
      conversions,
    };
  }

  /** Delete files for completed reports that passed their expiry. */
  async purgeExpired(workspaceId: string): Promise<void> {
    const expired = await this.prisma.report.findMany({
      where: {
        workspaceId,
        status: 'COMPLETED',
        expiresAt: { lte: new Date() },
        deletedAt: null,
      },
      select: { id: true, storageKey: true },
      take: 50,
    });
    if (!expired.length) return;
    await this.prisma.report.updateMany({
      where: { id: { in: expired.map((report) => report.id) }, workspaceId },
      data: { status: 'EXPIRED' },
    });
    await Promise.all(expired.map((report) => this.remove(report.storageKey)));
  }
}
