import { Controller, Get, Param, ParseUUIDPipe, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequireWorkspacePermission } from '../permissions/permissions.decorators';
import { PermissionsGuard } from '../permissions/permissions.guard';
import { AnalyticsRangeQueryDto } from './analytics.dto';
import { AnalyticsService } from './analytics.service';

@ApiTags('dashboard')
@ApiBearerAuth()
@Controller('workspaces/:workspaceId/dashboard')
@UseGuards(PermissionsGuard)
export class DashboardController {
  constructor(private readonly analytics: AnalyticsService) {}

  @Get('overview')
  @RequireWorkspacePermission('analytics.view')
  overview(@Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Query() query: AnalyticsRangeQueryDto) {
    return this.analytics.dashboardOverview(workspaceId, query);
  }
}
