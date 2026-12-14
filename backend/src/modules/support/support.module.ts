import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { SupportController } from './support.controller';
import { SupportService } from './support.service';

@Module({ imports: [AuditModule, NotificationsModule, PermissionsModule], controllers: [SupportController], providers: [SupportService], exports: [SupportService] })
export class SupportModule {}
