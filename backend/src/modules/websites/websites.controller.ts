import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, UseGuards } from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { RequireWorkspacePermission } from '../permissions/permissions.decorators';
import { PermissionsGuard } from '../permissions/permissions.guard';
import { CreateWebsiteDto, UpdateWebsiteDto, WebsiteAnalyticsQueryDto } from './websites.dto';
import { WebsitesService } from './websites.service';

@ApiTags('websites')
@ApiBearerAuth()
@Controller('workspaces/:workspaceId/websites')
@UseGuards(PermissionsGuard)
export class WebsitesController {
  constructor(private readonly websites: WebsitesService) {}

  @Get()
  @RequireWorkspacePermission('analytics.view')
  list(@Param('workspaceId', ParseUUIDPipe) workspaceId: string) { return this.websites.list(workspaceId); }

  @Post()
  @RequireWorkspacePermission('workspace.update')
  create(@Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Body() dto: CreateWebsiteDto) { return this.websites.create(workspaceId, dto); }

  @Get(':websiteId/analytics/:report')
  @RequireWorkspacePermission('analytics.view')
  analytics(@Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Param('websiteId', ParseUUIDPipe) websiteId: string, @Param('report') report: string, @Query() query: WebsiteAnalyticsQueryDto) { return this.websites.analytics(workspaceId, websiteId, report, query); }

  @Get(':websiteId/snippet')
  @RequireWorkspacePermission('workspace.update')
  snippet(@Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Param('websiteId', ParseUUIDPipe) websiteId: string) { return this.websites.snippet(workspaceId, websiteId); }

  @Get(':websiteId')
  @RequireWorkspacePermission('analytics.view')
  detail(@Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Param('websiteId', ParseUUIDPipe) websiteId: string) { return this.websites.detail(workspaceId, websiteId); }

  @Patch(':websiteId')
  @RequireWorkspacePermission('workspace.update')
  update(@Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Param('websiteId', ParseUUIDPipe) websiteId: string, @Body() dto: UpdateWebsiteDto) { return this.websites.update(workspaceId, websiteId, dto); }

  @Post(':websiteId/disconnect')
  @RequireWorkspacePermission('workspace.update')
  disconnect(@Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Param('websiteId', ParseUUIDPipe) websiteId: string) { return this.websites.disconnect(workspaceId, websiteId); }
}
