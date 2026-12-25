import { Body, Controller, Get, Param, ParseUUIDPipe, Patch, Post, Put, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard';
import { RequireAdminPermission } from '../permissions/permissions.decorators';
import { PermissionsGuard } from '../permissions/permissions.guard';
import { AdminService } from './admin.service';
import { CreateProviderDto, ListActivityLogsDto, SaveSettingsDto, SetAccountTypesDto, SetProviderMetricsDto, UpdateProviderDto } from './admin.dto';

// Platform operations: dashboard overview, integration providers, system settings and
// support tickets. Financial dashboard figures sit behind `admin.dashboard.view`, which
// only Super Admins, Administrators and Finance Managers hold.
@ApiTags('admin')
@Controller('admin')
@UseGuards(PermissionsGuard)
export class AdminPlatformController {
  constructor(private readonly admin: AdminService) {}

  @Get('dashboard/overview') @RequireAdminPermission('admin.dashboard.view')
  overview() { return this.admin.overview(); }

  @Get('activity-logs') @RequireAdminPermission('admin.dashboard.view')
  activityLogs(@Req() req: AuthenticatedRequest, @Query() query: ListActivityLogsDto) { return this.admin.listActivityLogs(req.user, query); }

  @Get('integrations') @RequireAdminPermission('admin.integrations.view')
  listProviders() { return this.admin.listProviders(); }

  @Get('integrations/:providerId') @RequireAdminPermission('admin.integrations.view')
  getProvider(@Param('providerId', ParseUUIDPipe) providerId: string) { return this.admin.getProvider(providerId); }

  @Post('integrations') @RequireAdminPermission('admin.integrations.manage')
  createProvider(@Req() req: AuthenticatedRequest, @Body() input: CreateProviderDto) { return this.admin.createProvider(req.user, input); }

  @Patch('integrations/:providerId') @RequireAdminPermission('admin.integrations.manage')
  updateProvider(@Req() req: AuthenticatedRequest, @Param('providerId', ParseUUIDPipe) providerId: string, @Body() input: UpdateProviderDto) { return this.admin.updateProvider(req.user, providerId, input); }

  @Post('integrations/:providerId/enable') @RequireAdminPermission('admin.integrations.manage')
  enableProvider(@Req() req: AuthenticatedRequest, @Param('providerId', ParseUUIDPipe) providerId: string) { return this.admin.setProviderEnabled(req.user, providerId, true); }

  @Post('integrations/:providerId/disable') @RequireAdminPermission('admin.integrations.manage')
  disableProvider(@Req() req: AuthenticatedRequest, @Param('providerId', ParseUUIDPipe) providerId: string) { return this.admin.setProviderEnabled(req.user, providerId, false); }

  @Put('integrations/:providerId/account-types') @RequireAdminPermission('admin.integrations.manage')
  setAccountTypes(@Req() req: AuthenticatedRequest, @Param('providerId', ParseUUIDPipe) providerId: string, @Body() input: SetAccountTypesDto) { return this.admin.setProviderAccountTypes(req.user, providerId, input.accountTypes); }

  @Put('integrations/:providerId/metrics') @RequireAdminPermission('admin.integrations.manage')
  setMetrics(@Req() req: AuthenticatedRequest, @Param('providerId', ParseUUIDPipe) providerId: string, @Body() input: SetProviderMetricsDto) { return this.admin.setProviderMetrics(req.user, providerId, input.metrics); }

  @Get('integrations/:providerId/capabilities') @RequireAdminPermission('admin.integrations.view')
  providerCapabilities(@Param('providerId', ParseUUIDPipe) providerId: string) { return this.admin.providerCapabilities(providerId); }

  @Get('settings') @RequireAdminPermission('admin.settings.view')
  listSettings() { return this.admin.listSettings(); }

  @Post('settings') @RequireAdminPermission('admin.settings.manage')
  saveSettings(@Req() req: AuthenticatedRequest, @Body() input: SaveSettingsDto) { return this.admin.saveSettings(req.user, input); }

}
