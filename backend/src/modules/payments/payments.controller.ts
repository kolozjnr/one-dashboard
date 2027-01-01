import { Body, Controller, Get, Headers, HttpCode, HttpStatus, Param, ParseUUIDPipe, Post, Query, Req, UseGuards } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard';
import { RequireWorkspacePermission } from '../permissions/permissions.decorators';
import { PermissionsGuard } from '../permissions/permissions.guard';
import { CheckoutPreviewQueryDto, InitializePaymentDto, PaymentDetailsQueryDto, PaymentHistoryQueryDto, PaymentMethodsQueryDto, RedeemCheckoutDto } from './payments.dto';
import { PaymentsService } from './payments.service';

/**
 * Workspace payment surface. Note what is *not* here: no route that trusts a redirect
 * parameter. `verify` is the only path that can settle a provider payment, and it
 * always asks the gateway's own verification endpoint first.
 */
@ApiTags('payments')
@ApiBearerAuth()
@Controller('workspaces/:workspaceId/payments')
@UseGuards(PermissionsGuard)
export class PaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get('checkout')
  @RequireWorkspacePermission('workspace.billing')
  checkoutPreview(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Query() query: CheckoutPreviewQueryDto,
  ) {
    return this.payments.checkoutPreview(req.user, workspaceId, query);
  }

  @Post('checkout/redeem')
  @RequireWorkspacePermission('workspace.billing')
  @HttpCode(HttpStatus.OK)
  redeemCheckout(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Body() input: RedeemCheckoutDto,
  ) {
    return this.payments.redeemCheckout(req.user, workspaceId, input);
  }

  @Get('methods')
  @RequireWorkspacePermission('workspace.billing')
  methods(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Query() query: PaymentMethodsQueryDto,
  ) {
    return this.payments.checkoutMethods(req.user, workspaceId, query.currency);
  }

  @Post()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @RequireWorkspacePermission('workspace.billing')
  @HttpCode(HttpStatus.CREATED)
  initialize(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Body() input: InitializePaymentDto,
    @Headers('idempotency-key') idempotencyKey?: string,
  ) {
    return this.payments.initialize(req.user, workspaceId, input, idempotencyKey);
  }

  @Get()
  @RequireWorkspacePermission('workspace.view')
  history(@Req() req: AuthenticatedRequest, @Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Query() query: PaymentHistoryQueryDto) {
    return this.payments.history(req.user, workspaceId, query);
  }

  @Get(':paymentId')
  @RequireWorkspacePermission('workspace.view')
  details(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('paymentId', ParseUUIDPipe) paymentId: string,
    @Query() query: PaymentDetailsQueryDto,
  ) {
    return this.payments.details(req.user, workspaceId, paymentId, query);
  }

  @Post(':paymentId/verify')
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @RequireWorkspacePermission('workspace.billing')
  @HttpCode(HttpStatus.OK)
  verify(@Req() req: AuthenticatedRequest, @Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Param('paymentId', ParseUUIDPipe) paymentId: string) {
    return this.payments.verify(req.user, workspaceId, paymentId);
  }

  @Post(':paymentId/cancel')
  @RequireWorkspacePermission('workspace.billing')
  @HttpCode(HttpStatus.OK)
  cancel(@Req() req: AuthenticatedRequest, @Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Param('paymentId', ParseUUIDPipe) paymentId: string) {
    return this.payments.cancel(req.user, workspaceId, paymentId);
  }
}
