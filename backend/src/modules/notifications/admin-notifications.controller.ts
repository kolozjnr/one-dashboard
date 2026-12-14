import { Body, Controller, Get, Param, Patch, Post, Query, Req, UseGuards } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard';
import { RequireAdminPermission } from '../permissions/permissions.decorators';
import { PermissionsGuard } from '../permissions/permissions.guard';
import { NotificationSettingsService } from './notification-settings.service';
import {
  ListDeliveryLogsDto,
  SelectEmailProviderDto,
  SendTestNotificationDto,
  UpdateNotificationTemplateDto,
  UpdateNotificationTypesDto,
} from './notifications.dto';

@ApiTags('admin')
@Controller('admin/notifications')
@UseGuards(PermissionsGuard)
export class AdminNotificationsController {
  constructor(private readonly settings: NotificationSettingsService) {}

  @Get('templates') @RequireAdminPermission('admin.settings.view')
  listTemplates() { return this.settings.listTemplates(); }

  @Patch('templates/:eventKey') @RequireAdminPermission('admin.settings.manage')
  updateTemplate(
    @Req() request: AuthenticatedRequest,
    @Param('eventKey') eventKey: string,
    @Body() input: UpdateNotificationTemplateDto,
  ) {
    return this.settings.updateTemplate(request.user!.userId, eventKey, input);
  }

  @Post('templates/:eventKey/reset') @RequireAdminPermission('admin.settings.manage')
  resetTemplate(@Req() request: AuthenticatedRequest, @Param('eventKey') eventKey: string) {
    return this.settings.resetTemplate(request.user!.userId, eventKey);
  }

  @Get('types') @RequireAdminPermission('admin.settings.view')
  listTypes() { return this.settings.listTypes(); }

  @Patch('types') @RequireAdminPermission('admin.settings.manage')
  updateTypes(@Req() request: AuthenticatedRequest, @Body() input: UpdateNotificationTypesDto) {
    return this.settings.updateTypes(request.user!.userId, input.types);
  }

  @Get('providers') @RequireAdminPermission('admin.settings.view')
  listProviders() { return this.settings.providerSummary(); }

  @Patch('providers') @RequireAdminPermission('admin.settings.manage')
  selectProvider(@Req() request: AuthenticatedRequest, @Body() input: SelectEmailProviderDto) {
    return this.settings.selectProvider(request.user!.userId, input.provider);
  }

  @Get('delivery-logs') @RequireAdminPermission('admin.settings.view')
  deliveryLogs(@Query() query: ListDeliveryLogsDto) { return this.settings.deliveryLogs(query); }

  @Get('outbox') @RequireAdminPermission('admin.settings.view')
  outboxSummary() { return this.settings.outboxSummary(); }

  @Post('outbox/:outboxId/retry') @RequireAdminPermission('admin.settings.manage')
  retryOutbox(@Req() request: AuthenticatedRequest, @Param('outboxId') outboxId: string) {
    return this.settings.retryOutbox(request.user!.userId, outboxId);
  }

  @Post('test') @RequireAdminPermission('admin.settings.manage')
  sendTest(@Req() request: AuthenticatedRequest, @Body() input: SendTestNotificationDto) {
    return this.settings.sendTest(request.user!, input.eventKey, input.to);
  }
}
