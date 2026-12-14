import {
  ConflictException,
  GoneException,
  Injectable,
  Logger,
  NotFoundException,
} from '@nestjs/common';
import { InjectQueue } from '@nestjs/bullmq';
import { ConfigService } from '@nestjs/config';
import { Prisma, type Report } from '@prisma/client';
import { Queue } from 'bullmq';
import { stat } from 'node:fs/promises';
import { PrismaService } from '../../database/prisma.service';
import { AuditService } from '../audit/audit.service';
import { EntitlementsService } from '../billing/entitlements.service';
import { USAGE_KEYS } from '../billing/entitlements.constants';
import { AnalyticsService, resolveAnalyticsRange } from '../analytics/analytics.service';
import { canonicalMetricId } from '../analytics/metric-registry';
import { TenantAccessService } from '../permissions/tenant-access.service';
import { NotificationsService } from '../notifications/notifications.service';
import type { CreateReportDto } from './reports.dto';
import {
  BACKGROUND_REPORT_ACCOUNTS,
  BACKGROUND_REPORT_DAYS,
  BACKGROUND_REPORT_METRICS,
  MAX_REPORT_ACCOUNTS,
  MAX_REPORT_METRICS,
  MAX_REPORT_WEBSITES,
  reportType,
  REPORT_TYPE_IDS,
  type ReportTypeId,
} from './reports.constants';
import {
  ReportGenerationService,
  reportStoragePath,
  reportStorageRoot,
  type GeneratedReportArtifact,
} from './report-generation.service';

const REPORT_QUEUE = 'reports';
const MAX_LIST = 100;

export interface ReportRequestContext {
  userId: string;
}

interface ReportWithRelations extends Report {
  requestedBy?: { email: string; profile: { displayName: string | null } | null } | null;
  workspace?: { name: string } | null;
}

function dayLabel(date: Date): string {
  return date.toISOString().slice(0, 10);
}

function defaultName(type: ReportTypeId, from: Date, to: Date): string {
  return `${reportType(type).label} — ${dayLabel(from)} to ${dayLabel(to)}`.slice(0, 200);
}

function unique<T>(values: T[] | undefined, limit: number): T[] {
  return [...new Set(values ?? [])].slice(0, limit);
}

@Injectable()
export class ReportsService {
  private readonly logger = new Logger(ReportsService.name);

  constructor(
    private readonly prisma: PrismaService,
    private readonly analytics: AnalyticsService,
    private readonly generation: ReportGenerationService,
    private readonly entitlements: EntitlementsService,
    private readonly access: TenantAccessService,
    private readonly audit: AuditService,
    private readonly config: ConfigService,
    @InjectQueue(REPORT_QUEUE) private readonly queue: Queue,
    private readonly notifications: NotificationsService,
  ) {}

  async list(workspaceId: string, actor: ReportRequestContext) {
    await this.generation.purgeExpired(workspaceId);
    const [rows, permissions, usage] = await Promise.all([
      this.prisma.report.findMany({
        where: { workspaceId, deletedAt: null },
        orderBy: { createdAt: 'desc' },
        take: MAX_LIST,
        include: {
          requestedBy: { select: { email: true, profile: { select: { displayName: true } } } },
          workspace: { select: { name: true } },
        },
      }),
      this.access.workspacePermissions(actor, workspaceId),
      this.entitlements.usage(workspaceId),
    ]);
    return {
      reports: rows.map((report) => this.toSummary(report)),
      permissions: [...permissions],
      usage: {
        reportsThisMonth: usage.used.reportsThisMonth,
        reportsRemaining: usage.remaining.reportsThisMonth,
        limit: usage.limits.reportsPerMonth,
      },
      serverTime: new Date().toISOString(),
    };
  }

  async detail(workspaceId: string, reportId: string) {
    await this.generation.purgeExpired(workspaceId);
    const report = await this.findOne(workspaceId, reportId);
    return {
      ...this.toSummary(report),
      document: (report.document as Prisma.JsonValue | null) ?? null,
      scope: report.scope ?? null,
    };
  }

  async create(workspaceId: string, actor: ReportRequestContext, dto: CreateReportDto) {
    const range = resolveAnalyticsRange(dto.since, dto.until);
    const type = reportType(dto.type);
    const accountIds = unique(dto.accountIds, MAX_REPORT_ACCOUNTS);
    const websiteIds = unique(dto.websiteIds, MAX_REPORT_WEBSITES);
    const platforms = unique(dto.platforms, 20);
    const selectedMetrics = unique(dto.metrics, MAX_REPORT_METRICS);
    const metricIds = unique(
      (selectedMetrics.length ? selectedMetrics : type.defaultMetrics).map((metric) => canonicalMetricId(metric)),
      MAX_REPORT_METRICS,
    );
    if (!metricIds.length) throw new ConflictException('Select at least one metric');

    const name = (dto.name?.trim() || defaultName(dto.type as ReportTypeId, range.from, range.to)).slice(0, 200);
    const expiresAt = new Date(Date.now() + this.generation.retentionDays() * 86_400_000);

    // Usage is consumed in the same transaction as the report row, so a failed
    // insert cannot leak a monthly report credit and a limit breach cannot leave
    // behind an uncharged report.
    const report = await this.prisma.$transaction(async (tx) => {
      await this.entitlements.consumeUsage(workspaceId, USAGE_KEYS.reports, tx);
      return tx.report.create({
        data: {
          workspaceId,
          requestedById: actor.userId,
          name,
          type: dto.type,
          format: dto.format,
          status: 'QUEUED',
          dateFrom: range.from,
          dateTo: range.to,
          accountIds,
          platforms,
          metricIds,
          websiteIds,
          scope: {
            period: `${dayLabel(range.from)} – ${dayLabel(range.to)}`,
            accounts: [],
            platforms,
            websites: [],
            metrics: metricIds,
          } as Prisma.InputJsonValue,
          expiresAt,
        },
        include: {
          requestedBy: { select: { email: true, profile: { select: { displayName: true } } } },
          workspace: { select: { name: true } },
        },
      });
    });

    await this.audit.record({
      action: 'report.created',
      targetType: 'Report',
      targetId: report.id,
      workspaceId,
      actorId: actor.userId,
      metadata: { type: report.type, format: report.format, from: dayLabel(range.from), to: dayLabel(range.to) },
    });

    const days = (range.to.getTime() - range.from.getTime()) / 86_400_000;
    const large =
      days > BACKGROUND_REPORT_DAYS ||
      metricIds.length > BACKGROUND_REPORT_METRICS ||
      accountIds.length > BACKGROUND_REPORT_ACCOUNTS;
    if (large) {
      try {
        await this.queue.add(
          'generate',
          { reportId: report.id, workspaceId },
          {
            jobId: report.id,
            attempts: 3,
            backoff: { type: 'exponential', delay: 2_000 },
            removeOnComplete: { age: 86_400 },
            removeOnFail: { age: 604_800 },
          },
        );
      } catch (error) {
        this.logger.warn(`Reports queue unavailable; generating inline: ${(error as Error).message}`);
        await this.process(report.id, workspaceId);
      }
    } else {
      await this.process(report.id, workspaceId);
    }

    const latest = await this.prisma.report.findUniqueOrThrow({
      where: { id: report.id },
      include: {
        requestedBy: { select: { email: true, profile: { select: { displayName: true } } } },
        workspace: { select: { name: true } },
      },
    });
    return this.toSummary(latest);
  }

  /** Claim and generate one report row. Safe to call from the queue or inline. */
  async process(reportId: string, workspaceId: string): Promise<void> {
    const claimed = await this.prisma.report.updateMany({
      where: { id: reportId, workspaceId, status: 'QUEUED', deletedAt: null },
      data: { status: 'PROCESSING', startedAt: new Date() },
    });
    if (!claimed.count) return;

    const report = await this.prisma.report.findFirst({ where: { id: reportId, workspaceId, deletedAt: null } });
    if (!report) return;

    const started = Date.now();
    try {
      const artifact = await this.generation.generate(report);
      await this.saveArtifact(report, artifact, Date.now() - started);
    } catch (error) {
      this.logger.error(`Report ${reportId} failed: ${(error as Error).message}`);
      const failed = await this.prisma.report.updateMany({
        where: { id: reportId, workspaceId, deletedAt: null },
        data: {
          status: 'FAILED',
          errorCode: 'REPORT_GENERATION_FAILED',
          safeError:
            'The report could not be generated. Try a shorter date range or fewer metrics, then generate it again.',
          completedAt: new Date(),
          generationMs: Date.now() - started,
        },
      });
      if (failed.count) await this.notifications.emitSafe({
        event: 'report.failed', workspaceId,
        recipients: [{ userId: report.requestedById ?? undefined }],
        variables: { report_name: report.name, reason: 'Try a shorter date range or fewer metrics.' },
        actionUrl: '/reports', dedupeKey: `report.failed:${reportId}`,
      });
    }
  }

  async download(workspaceId: string, reportId: string) {
    const report = await this.findOne(workspaceId, reportId);
    if (report.status === 'EXPIRED' || report.expiresAt.getTime() <= Date.now()) {
      if (report.status === 'COMPLETED') {
        await this.prisma.report.updateMany({ where: { id: report.id, workspaceId }, data: { status: 'EXPIRED' } });
        await this.generation.remove(report.storageKey);
      }
      throw new GoneException('This report has expired. Generate a new one to download it.');
    }
    if (report.status !== 'COMPLETED' || !report.storageKey) {
      throw new ConflictException('This report is not ready to download yet');
    }
    const path = reportStoragePath(reportStorageRoot(this.config), report.storageKey);
    try {
      const info = await stat(path);
      if (!info.isFile()) throw new Error('Not a file');
    } catch {
      throw new NotFoundException('The generated report file is no longer available. Generate it again.');
    }
    await this.prisma.report.update({
      where: { id: report.id },
      data: { downloadedAt: new Date(), downloadCount: { increment: 1 } },
    });
    return {
      path,
      fileName: report.fileName ?? `report.${report.format.toLowerCase()}`,
      contentType: report.contentType ?? 'application/octet-stream',
    };
  }

  async remove(workspaceId: string, reportId: string, actor: ReportRequestContext) {
    const report = await this.findOne(workspaceId, reportId);
    await this.prisma.report.update({
      where: { id: report.id },
      data: { deletedAt: new Date(), document: Prisma.DbNull },
    });
    await this.generation.remove(report.storageKey);
    await this.audit.record({
      action: 'report.deleted',
      targetType: 'Report',
      targetId: report.id,
      workspaceId,
      actorId: actor.userId,
      metadata: { type: report.type, format: report.format, storageKey: report.storageKey },
    });
    return { id: report.id, deleted: true };
  }

  private async saveArtifact(report: Report, artifact: GeneratedReportArtifact, generationMs: number): Promise<void> {
    const saved = await this.prisma.report.updateMany({
      where: { id: report.id, workspaceId: report.workspaceId, deletedAt: null },
      data: {
        status: 'COMPLETED',
        storageKey: artifact.storageKey,
        fileName: artifact.fileName,
        contentType: artifact.contentType,
        sizeBytes: artifact.sizeBytes,
        checksum: artifact.checksum,
        scope: artifact.document.scope as unknown as Prisma.InputJsonValue,
        document: artifact.document as unknown as Prisma.InputJsonValue,
        completedAt: new Date(),
        generationMs,
        errorCode: null,
        safeError: null,
      },
    });
    if (saved.count) await this.notifications.emitSafe({
      event: 'report.generated', workspaceId: report.workspaceId,
      recipients: [{ userId: report.requestedById ?? undefined }],
      variables: { report_name: report.name }, actionUrl: `/reports/${report.id}`,
      dedupeKey: `report.generated:${report.id}`,
    });
    // The report was deleted while the worker was writing; do not leave an
    // unreferenced file behind.
    if (!saved.count) await this.generation.remove(artifact.storageKey);
  }

  private async findOne(workspaceId: string, reportId: string): Promise<ReportWithRelations> {
    const report = await this.prisma.report.findFirst({
      where: { id: reportId, workspaceId, deletedAt: null },
      include: {
        requestedBy: { select: { email: true, profile: { select: { displayName: true } } } },
        workspace: { select: { name: true } },
      },
    });
    if (!report) throw new NotFoundException('Report not found');
    return report;
  }

  private toSummary(report: ReportWithRelations) {
    return {
      id: report.id,
      name: report.name,
      type: report.type,
      typeLabel: reportType(report.type).label,
      format: report.format,
      status: report.status,
      dateFrom: report.dateFrom.toISOString(),
      dateTo: report.dateTo.toISOString(),
      period: `${dayLabel(report.dateFrom)} – ${dayLabel(report.dateTo)}`,
      workspace: { id: report.workspaceId, name: report.workspace?.name ?? 'Workspace' },
      requestedBy: report.requestedBy
        ? {
            id: report.requestedById,
            email: report.requestedBy.email,
            name: report.requestedBy.profile?.displayName ?? report.requestedBy.email.split('@')[0],
          }
        : null,
      createdAt: report.createdAt.toISOString(),
      queuedAt: report.queuedAt.toISOString(),
      startedAt: report.startedAt?.toISOString() ?? null,
      completedAt: report.completedAt?.toISOString() ?? null,
      generationMs: report.generationMs,
      expiresAt: report.expiresAt.toISOString(),
      sizeBytes: report.sizeBytes,
      downloadCount: report.downloadCount,
      downloadedAt: report.downloadedAt?.toISOString() ?? null,
      downloadPath: `/api/v1/workspaces/${report.workspaceId}/reports/${report.id}/download`,
      fileName: report.fileName,
      contentType: report.contentType,
      errorCode: report.errorCode,
      error: report.safeError,
    };
  }
}

export { REPORT_TYPE_IDS };
