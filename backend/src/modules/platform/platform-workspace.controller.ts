import { Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard';
import { RequireWorkspacePermission } from '../permissions/permissions.decorators';
import { PermissionsGuard } from '../permissions/permissions.guard';
import { TenantAccessService } from '../permissions/tenant-access.service';
import { AnnouncementsService } from './announcements.service';
import { FeatureFlagsService } from './feature-flags.service';

// Subscriber-facing platform state: effective feature flags for the workspace and the
// announcements targeted at the signed-in member.
@ApiTags('platform')
@Controller('workspaces/:workspaceId')
@UseGuards(PermissionsGuard)
export class PlatformWorkspaceController {
  constructor(
    private readonly access: TenantAccessService,
    private readonly flags: FeatureFlagsService,
    private readonly announcements: AnnouncementsService,
  ) {}

  @Get('features') @RequireWorkspacePermission('workspace.view')
  async features(@Req() req: AuthenticatedRequest, @Param('workspaceId', ParseUUIDPipe) workspaceId: string) {
    await this.access.requireWorkspacePermission(req.user!, workspaceId, 'workspace.view');
    return this.flags.resolveForWorkspace(workspaceId);
  }

  @Get('announcements') @RequireWorkspacePermission('workspace.view')
  listAnnouncements(@Req() req: AuthenticatedRequest, @Param('workspaceId', ParseUUIDPipe) workspaceId: string) {
    return this.announcements.listForWorkspace(req.user!, workspaceId);
  }

  @Post('announcements/:announcementId/seen') @HttpCode(HttpStatus.OK) @RequireWorkspacePermission('workspace.view')
  markSeen(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('announcementId', ParseUUIDPipe) announcementId: string,
  ) {
    return this.announcements.markSeen(req.user!, workspaceId, announcementId);
  }

  @Post('announcements/:announcementId/dismiss') @HttpCode(HttpStatus.OK) @RequireWorkspacePermission('workspace.view')
  dismiss(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('announcementId', ParseUUIDPipe) announcementId: string,
  ) {
    return this.announcements.dismiss(req.user!, workspaceId, announcementId);
  }
}
