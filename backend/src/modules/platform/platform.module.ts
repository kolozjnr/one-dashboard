import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { AdminPlatformSettingsController } from './admin-platform-settings.controller';
import { AnnouncementsService } from './announcements.service';
import { PlatformPublicController } from './platform-public.controller';
import { PlatformWorkspaceController } from './platform-workspace.controller';

@Module({
  imports: [PermissionsModule, AuditModule],
  controllers: [AdminPlatformSettingsController, PlatformPublicController, PlatformWorkspaceController],
  providers: [AnnouncementsService],
})
export class PlatformModule {}
