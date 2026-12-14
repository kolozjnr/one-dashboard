import { Body, Controller, Get, HttpCode, HttpStatus, Param, ParseUUIDPipe, Patch, Post, Query, Req } from '@nestjs/common';
import { ApiOperation, ApiTags } from '@nestjs/swagger';
import type { AuthenticatedRequest } from '../auth/access-token.guard';
import {
  ListNotificationsDto,
  MarkAllNotificationsReadDto,
  UpdateNotificationPreferencesDto,
} from './notifications.dto';
import { NotificationsService } from './notifications.service';

// Authentication is enforced by the global AccessTokenGuard registered in AuthModule.
@ApiTags('notifications')
@Controller('notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Get()
  @ApiOperation({ summary: 'List the authenticated user in-app notifications' })
  list(@Req() request: AuthenticatedRequest, @Query() query: ListNotificationsDto) {
    return this.notifications.list(request.user!.userId, query);
  }

  @Get('unread-count')
  @ApiOperation({ summary: 'Count unread in-app notifications' })
  unread(@Req() request: AuthenticatedRequest) {
    return this.notifications.unreadCount(request.user!.userId);
  }

  @Post('read-all')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark every notification as read (optionally per workspace)' })
  readAll(@Req() request: AuthenticatedRequest, @Body() input: MarkAllNotificationsReadDto) {
    return this.notifications.markAllRead(request.user!.userId, input.workspaceId);
  }

  @Get('preferences')
  @ApiOperation({ summary: 'Notification preference matrix for the authenticated user' })
  preferences(@Req() request: AuthenticatedRequest) {
    return this.notifications.preferenceMatrix(request.user!.userId);
  }

  @Patch('preferences')
  @ApiOperation({ summary: 'Update notification opt-outs' })
  updatePreferences(@Req() request: AuthenticatedRequest, @Body() input: UpdateNotificationPreferencesDto) {
    return this.notifications.updatePreferences(request.user!.userId, input.preferences);
  }

  @Post(':notificationId/read')
  @HttpCode(HttpStatus.OK)
  @ApiOperation({ summary: 'Mark one notification as read' })
  read(
    @Req() request: AuthenticatedRequest,
    @Param('notificationId', ParseUUIDPipe) notificationId: string,
  ) {
    return this.notifications.markRead(request.user!.userId, notificationId);
  }
}
