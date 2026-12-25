import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { BillingModule } from '../billing/billing.module';
import { PermissionsModule } from '../permissions/permissions.module';
import { NotificationsModule } from '../notifications/notifications.module';
import { AdminBillingController } from './admin-billing.controller';
import { AdminCouponsController } from './admin-coupons.controller';
import { AdminPlatformController } from './admin-platform.controller';
import { AdminUsersController } from './admin-users.controller';
import { AdminService } from './admin.service';

@Module({
  imports: [PermissionsModule, AuditModule, BillingModule, NotificationsModule],
  controllers: [AdminUsersController, AdminBillingController, AdminCouponsController, AdminPlatformController],
  providers: [AdminService],
  exports: [AdminService],
})
export class AdminModule {}
