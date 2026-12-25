import { Controller, Get, Req, UseGuards } from '@nestjs/common';
import { ApiOkResponse, ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../modules/auth/access-token.guard';
import { RequireAdminPermission } from '../modules/permissions/permissions.decorators';
import { PermissionsGuard } from '../modules/permissions/permissions.guard';
import { HealthService } from './health.service';

@ApiTags('admin')
@Controller('admin/system-health')
@UseGuards(PermissionsGuard)
export class AdminHealthController {
  constructor(private readonly health: HealthService) {}

  @Get()
  @RequireAdminPermission('admin.dashboard.view')
  @ApiOperation({ summary: 'Comprehensive system health status for platform administrators' })
  @ApiOkResponse({ description: 'Safe dependency, queue, provider and synchronization statuses without secrets' })
  getSystemHealth(@Req() request: AuthenticatedRequest) {
    return this.health.getAdminStatus(request.user!);
  }
}
