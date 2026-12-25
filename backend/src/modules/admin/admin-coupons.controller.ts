import { Body, Controller, Delete, Get, Param, ParseUUIDPipe, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard';
import { CouponsService } from '../billing/coupons.service';
import { CouponRedemptionQueryDto, CreateCouponDto, ListCouponsDto, UpdateCouponDto } from '../billing/coupons.dto';
import { RequireAdminPermission } from '../permissions/permissions.decorators';
import { PermissionsGuard } from '../permissions/permissions.guard';

// Coupon administration. Reads need `admin.coupons.view`; creating, editing, disabling,
// archiving and deleting need `admin.coupons.manage`. The service re-checks the same
// permissions so a controller-level change can never widen access by accident.
@ApiTags('admin')
@Controller('admin/coupons')
@UseGuards(PermissionsGuard)
export class AdminCouponsController {
  constructor(private readonly coupons: CouponsService) {}

  @Get() @RequireAdminPermission('admin.coupons.view')
  list(@Req() req: AuthenticatedRequest, @Query() query: ListCouponsDto) { return this.coupons.list(req.user, query); }

  @Post() @RequireAdminPermission('admin.coupons.manage')
  create(@Req() req: AuthenticatedRequest, @Body() input: CreateCouponDto) { return this.coupons.create(req.user, input); }

  @Patch(':couponId') @RequireAdminPermission('admin.coupons.manage')
  update(@Req() req: AuthenticatedRequest, @Param('couponId', ParseUUIDPipe) couponId: string, @Body() input: UpdateCouponDto) { return this.coupons.update(req.user, couponId, input); }

  @Post(':couponId/enable') @RequireAdminPermission('admin.coupons.manage')
  enable(@Req() req: AuthenticatedRequest, @Param('couponId', ParseUUIDPipe) couponId: string) { return this.coupons.setActive(req.user, couponId, true); }

  @Post(':couponId/disable') @RequireAdminPermission('admin.coupons.manage')
  disable(@Req() req: AuthenticatedRequest, @Param('couponId', ParseUUIDPipe) couponId: string) { return this.coupons.setActive(req.user, couponId, false); }

  @Get(':couponId/redemptions') @RequireAdminPermission('admin.coupons.view')
  redemptions(@Req() req: AuthenticatedRequest, @Param('couponId', ParseUUIDPipe) couponId: string, @Query() query: CouponRedemptionQueryDto) { return this.coupons.redemptions(req.user, couponId, query); }

  @Delete(':couponId') @RequireAdminPermission('admin.coupons.manage')
  remove(@Req() req: AuthenticatedRequest, @Param('couponId', ParseUUIDPipe) couponId: string) { return this.coupons.remove(req.user, couponId); }
}
