import { Body, Controller, Get, Param, ParseFilePipeBuilder, ParseUUIDPipe, Patch, Post, Query, Req, Res, UploadedFile, UseGuards, UseInterceptors } from '@nestjs/common';
import { FileInterceptor } from '@nestjs/platform-express';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../auth/access-token.guard';
import { RequireAdminPermission, RequireWorkspacePermission } from '../permissions/permissions.decorators';
import { PermissionsGuard } from '../permissions/permissions.guard';
import { SupportService, type SupportUpload } from './support.service';
import { AdminListSupportTicketsDto, AdminReplySupportTicketDto, CreateSupportTicketDto, ListSupportTicketsDto, ReplySupportTicketDto, UpdateSupportTicketDto } from './support.dto';

const uploadPipe = new ParseFilePipeBuilder().addMaxSizeValidator({ maxSize: 10 * 1024 * 1024 }).build({ fileIsRequired: true });

// Read/write access is enforced per route by PermissionsGuard using the
// RequireWorkspacePermission / RequireAdminPermission metadata below.
@UseGuards(PermissionsGuard)
@Controller()
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get('workspaces/:workspaceId/support/tickets') @RequireWorkspacePermission('workspace.view')
  list(@Req() req: AuthenticatedRequest, @Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Query() query: ListSupportTicketsDto) { return this.support.listSubscriber(req.user!, workspaceId, query.status); }

  @Post('workspaces/:workspaceId/support/tickets') @RequireWorkspacePermission('workspace.view')
  create(@Req() req: AuthenticatedRequest, @Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Body() input: CreateSupportTicketDto) { return this.support.create(req.user!, workspaceId, input); }

  @Get('workspaces/:workspaceId/support/tickets/:ticketId') @RequireWorkspacePermission('workspace.view')
  get(@Req() req: AuthenticatedRequest, @Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Param('ticketId', ParseUUIDPipe) ticketId: string) { return this.support.getSubscriber(req.user!, workspaceId, ticketId); }

  @Post('workspaces/:workspaceId/support/tickets/:ticketId/messages') @RequireWorkspacePermission('workspace.view')
  reply(@Req() req: AuthenticatedRequest, @Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Param('ticketId', ParseUUIDPipe) ticketId: string, @Body() input: ReplySupportTicketDto) { return this.support.replySubscriber(req.user!, workspaceId, ticketId, input.body); }

  @Post('workspaces/:workspaceId/support/tickets/:ticketId/reopen') @RequireWorkspacePermission('workspace.view')
  reopen(@Req() req: AuthenticatedRequest, @Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Param('ticketId', ParseUUIDPipe) ticketId: string) { return this.support.reopenSubscriber(req.user!, workspaceId, ticketId); }

  @Post('workspaces/:workspaceId/support/tickets/:ticketId/attachments') @RequireWorkspacePermission('workspace.view')
  @UseInterceptors(FileInterceptor('file', { limits: { fileSize: 10 * 1024 * 1024, files: 1 } }))
  attach(@Req() req: AuthenticatedRequest, @Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Param('ticketId', ParseUUIDPipe) ticketId: string, @UploadedFile(uploadPipe) file: SupportUpload) { return this.support.attachSubscriber(req.user!, workspaceId, ticketId, file); }

  @Get('workspaces/:workspaceId/support/tickets/:ticketId/attachments/:attachmentId') @RequireWorkspacePermission('workspace.view')
  async download(@Req() req: AuthenticatedRequest, @Param('workspaceId', ParseUUIDPipe) workspaceId: string, @Param('ticketId', ParseUUIDPipe) ticketId: string, @Param('attachmentId', ParseUUIDPipe) attachmentId: string, @Res() response: Response) {
    const attachment = await this.support.downloadSubscriber(req.user!, workspaceId, ticketId, attachmentId);
    response.setHeader('Content-Type', attachment.contentType);
    response.setHeader('Content-Length', attachment.size);
    response.setHeader('Content-Disposition', `attachment; filename="${attachment.fileName.replace(/["\\\r\n]/g, '_')}"`);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.send(attachment.data);
  }

  @Get('admin/support') @RequireAdminPermission('admin.support.view')
  listAdmin(@Req() req: AuthenticatedRequest, @Query() query: AdminListSupportTicketsDto) { return this.support.listAdmin(req.user!, query); }

  @Get('admin/support-agents') @RequireAdminPermission('admin.support.view')
  listAgents(@Req() req: AuthenticatedRequest) { return this.support.listAgents(req.user!); }

  @Get('admin/support/:ticketId') @RequireAdminPermission('admin.support.view')
  getAdmin(@Req() req: AuthenticatedRequest, @Param('ticketId', ParseUUIDPipe) ticketId: string) { return this.support.getAdmin(req.user!, ticketId); }

  @Patch('admin/support/:ticketId') @RequireAdminPermission('admin.support.manage')
  updateAdmin(@Req() req: AuthenticatedRequest, @Param('ticketId', ParseUUIDPipe) ticketId: string, @Body() input: UpdateSupportTicketDto) { return this.support.updateAdmin(req.user!, ticketId, input); }

  @Post('admin/support/:ticketId/messages') @RequireAdminPermission('admin.support.manage')
  replyAdmin(@Req() req: AuthenticatedRequest, @Param('ticketId', ParseUUIDPipe) ticketId: string, @Body() input: AdminReplySupportTicketDto) { return this.support.replyAdmin(req.user!, ticketId, input.body, Boolean(input.internal)); }

  @Get('admin/support/:ticketId/attachments/:attachmentId') @RequireAdminPermission('admin.support.view')
  async downloadAdmin(@Req() req: AuthenticatedRequest, @Param('ticketId', ParseUUIDPipe) ticketId: string, @Param('attachmentId', ParseUUIDPipe) attachmentId: string, @Res() response: Response) {
    const attachment = await this.support.downloadAdmin(req.user!, ticketId, attachmentId);
    response.setHeader('Content-Type', attachment.contentType);
    response.setHeader('Content-Length', attachment.size);
    response.setHeader('Content-Disposition', `attachment; filename="${attachment.fileName.replace(/["\\\r\n]/g, '_')}"`);
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.send(attachment.data);
  }
}
