import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Put,
  Query,
  Req,
  UploadedFile,
  UseGuards,
  UseInterceptors,
} from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard';
import { RequireAdminPermission } from '../permissions/permissions.decorators';
import { PermissionsGuard } from '../permissions/permissions.guard';
import { AnnouncementsService } from './announcements.service';
import type { UploadedBrandFile } from './brand-assets.service';
import { FeatureFlagsService } from './feature-flags.service';
import {
  CreateAnnouncementDto,
  ListAnnouncementsDto,
  ScheduleAnnouncementDto,
  SetWorkspaceFeatureOverrideDto,
  UpdateAnnouncementDto,
  UpdateBrandingDto,
  UpdateFeatureFlagDto,
  UpdateSystemSettingsDto,
  UploadBrandAssetDto,
} from './platform.dto';
import { PlatformSettingsService } from './platform-settings.service';

// Platform-wide configuration: branding (including secure asset uploads), system
// settings, product feature flags and announcements. Read routes need
// `admin.settings.view`; every mutation needs `admin.settings.manage`.
@ApiTags('admin')
@Controller('admin')
@UseGuards(PermissionsGuard)
export class AdminPlatformSettingsController {
  constructor(
    private readonly settings: PlatformSettingsService,
    private readonly flags: FeatureFlagsService,
    private readonly announcements: AnnouncementsService,
  ) {}

  @Get('platform-settings') @RequireAdminPermission('admin.settings.view')
  getSettings() { return this.settings.getAdminSettings(); }

  @Patch('platform-settings/system') @RequireAdminPermission('admin.settings.manage')
  updateSystem(@Req() req: AuthenticatedRequest, @Body() input: UpdateSystemSettingsDto) {
    return this.settings.updateSystemSettings(req.user!.userId, input);
  }

  @Put('platform-settings/branding') @RequireAdminPermission('admin.settings.manage')
  updateBranding(@Req() req: AuthenticatedRequest, @Body() input: UpdateBrandingDto) {
    return this.settings.updateBranding(req.user!.userId, input);
  }

  @Post('platform-settings/branding/assets') @RequireAdminPermission('admin.settings.manage')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 2 * 1024 * 1024, files: 1 } }))
  uploadBrandAsset(
    @Req() req: AuthenticatedRequest,
    @Body() input: UploadBrandAssetDto,
    @UploadedFile() file: UploadedBrandFile,
  ) {
    return this.settings.updateBrandingAsset(req.user!.userId, input.kind, file);
  }

  // ---- Feature flags ---------------------------------------------------------------

  @Get('features') @RequireAdminPermission('admin.settings.view')
  listFeatures() { return this.flags.listAdmin(); }

  @Patch('features/:featureKey') @RequireAdminPermission('admin.settings.manage')
  updateFeature(@Req() req: AuthenticatedRequest, @Param('featureKey') featureKey: string, @Body() input: UpdateFeatureFlagDto) {
    return this.flags.updateGlobal(req.user!.userId, featureKey, input);
  }

  @Put('features/:featureKey/workspaces/:workspaceId') @RequireAdminPermission('admin.settings.manage')
  setWorkspaceOverride(
    @Req() req: AuthenticatedRequest,
    @Param('featureKey') featureKey: string,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Body() input: SetWorkspaceFeatureOverrideDto,
  ) {
    return this.flags.setWorkspaceOverride(req.user!.userId, featureKey, workspaceId, input);
  }

  @Delete('features/:featureKey/workspaces/:workspaceId') @RequireAdminPermission('admin.settings.manage')
  removeWorkspaceOverride(
    @Req() req: AuthenticatedRequest,
    @Param('featureKey') featureKey: string,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
  ) {
    return this.flags.removeWorkspaceOverride(req.user!.userId, featureKey, workspaceId);
  }

  // ---- Announcements ---------------------------------------------------------------

  @Get('announcements') @RequireAdminPermission('admin.settings.view')
  listAnnouncements(@Req() req: AuthenticatedRequest, @Query() query: ListAnnouncementsDto) {
    return this.announcements.listAdmin(req.user!, query);
  }

  @Get('announcements/:announcementId') @RequireAdminPermission('admin.settings.view')
  getAnnouncement(@Req() req: AuthenticatedRequest, @Param('announcementId', ParseUUIDPipe) announcementId: string) {
    return this.announcements.getAdmin(req.user!, announcementId);
  }

  @Post('announcements') @RequireAdminPermission('admin.settings.manage')
  createAnnouncement(@Req() req: AuthenticatedRequest, @Body() input: CreateAnnouncementDto) {
    return this.announcements.create(req.user!, input);
  }

  @Patch('announcements/:announcementId') @RequireAdminPermission('admin.settings.manage')
  updateAnnouncement(
    @Req() req: AuthenticatedRequest,
    @Param('announcementId', ParseUUIDPipe) announcementId: string,
    @Body() input: UpdateAnnouncementDto,
  ) {
    return this.announcements.update(req.user!, announcementId, input);
  }

  @Post('announcements/:announcementId/schedule') @RequireAdminPermission('admin.settings.manage')
  scheduleAnnouncement(
    @Req() req: AuthenticatedRequest,
    @Param('announcementId', ParseUUIDPipe) announcementId: string,
    @Body() input: ScheduleAnnouncementDto,
  ) {
    return this.announcements.schedule(req.user!, announcementId, input);
  }

  @Post('announcements/:announcementId/publish') @RequireAdminPermission('admin.settings.manage')
  publishAnnouncement(@Req() req: AuthenticatedRequest, @Param('announcementId', ParseUUIDPipe) announcementId: string) {
    return this.announcements.publish(req.user!, announcementId);
  }

  @Post('announcements/:announcementId/enable') @RequireAdminPermission('admin.settings.manage')
  enableAnnouncement(@Req() req: AuthenticatedRequest, @Param('announcementId', ParseUUIDPipe) announcementId: string) {
    return this.announcements.setEnabled(req.user!, announcementId, true);
  }

  @Post('announcements/:announcementId/disable') @RequireAdminPermission('admin.settings.manage')
  disableAnnouncement(@Req() req: AuthenticatedRequest, @Param('announcementId', ParseUUIDPipe) announcementId: string) {
    return this.announcements.setEnabled(req.user!, announcementId, false);
  }

  @Delete('announcements/:announcementId') @RequireAdminPermission('admin.settings.manage')
  archiveAnnouncement(@Req() req: AuthenticatedRequest, @Param('announcementId', ParseUUIDPipe) announcementId: string) {
    return this.announcements.archive(req.user!, announcementId);
  }
}
