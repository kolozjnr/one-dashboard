import { Controller, Get, Param, ParseUUIDPipe, Query, Req, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard';
import { RequireWorkspacePermission } from '../permissions/permissions.decorators';
import { PermissionsGuard } from '../permissions/permissions.guard';
import {
  AnalyticsMetricQueryDto,
  AnalyticsRangeQueryDto,
  AnalyticsSummaryQueryDto,
  AnalyticsTimeSeriesQueryDto,
  ProviderResponseQueryDto,
} from './analytics.dto';
import { AnalyticsService } from './analytics.service';
import { ProviderResponseService } from './provider-response.service';

/**
 * Normalized analytics read surface.
 *
 * These routes never call a provider. They aggregate the snapshots the insights
 * sync already persisted, so a dashboard render cannot invent or refresh a
 * value. Missing values are returned as `null` with an explicit availability
 * state, never as zero.
 */
@ApiTags('analytics')
@ApiBearerAuth()
@Controller('workspaces/:workspaceId/analytics')
@UseGuards(PermissionsGuard)
export class AnalyticsController {
  constructor(
    private readonly analytics: AnalyticsService,
    private readonly providerResponses: ProviderResponseService,
  ) {}

  /** Metric definitions, platform caveats and each account's demonstrated capabilities. */
  @Get('catalog')
  @RequireWorkspacePermission('analytics.view')
  catalog(@Param('workspaceId', ParseUUIDPipe) workspaceId: string) {
    return this.analytics.catalog(workspaceId);
  }

  /** The registry as data — useful for filters, exports and integration tests. */
  @Get('definitions')
  @RequireWorkspacePermission('analytics.view')
  definitions() {
    return this.analytics.definitions();
  }

  /** Common metric totals (or an explicit `metrics` list). */
  @Get('summary')
  @RequireWorkspacePermission('analytics.view')
  summary(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Query() query: AnalyticsSummaryQueryDto,
  ) {
    return this.analytics.summary(workspaceId, query);
  }

  /** Bucketed metric data; empty buckets are `null`, not zero. */
  @Get('timeseries')
  @RequireWorkspacePermission('analytics.view')
  timeSeries(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Query() query: AnalyticsTimeSeriesQueryDto,
  ) {
    return this.analytics.timeSeries(workspaceId, query);
  }

  /** Cross-platform comparison; platform-specific metrics are marked not comparable. */
  @Get(['compare', 'platform-comparison'])
  @RequireWorkspacePermission('analytics.compare')
  compare(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Query() query: AnalyticsMetricQueryDto,
  ) {
    return this.analytics.compare(workspaceId, query);
  }

  @Get('audience')
  @RequireWorkspacePermission('analytics.view')
  audience(@Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Query() query: AnalyticsRangeQueryDto) {
    return this.analytics.audience(workspaceId, query);
  }

  @Get('top-content')
  @RequireWorkspacePermission('analytics.view')
  topContent(@Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Query() query: AnalyticsRangeQueryDto) {
    return this.analytics.topContent(workspaceId, query);
  }

  /** Current vs previous period for one metric. */
  @Get('comparison')
  @RequireWorkspacePermission('analytics.compare')
  comparison(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Query() query: AnalyticsMetricQueryDto,
  ) {
    return this.analytics.periodComparison(workspaceId, query);
  }

  /** Recent sanitized provider responses. Tokens and credentials are never stored. */
  @Get('provider-responses')
  @RequireWorkspacePermission('integrations.manage')
  providerResponseLog(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Query() query: ProviderResponseQueryDto,
  ) {
    return this.providerResponses.list(workspaceId, query);
  }
}
