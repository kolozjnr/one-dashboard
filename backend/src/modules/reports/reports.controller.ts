import {
  Body,
  Controller,
  Delete,
  Get,
  Param,
  ParseUUIDPipe,
  Post,
  Req,
  Res,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import type { AuthenticatedRequest } from '../auth/access-token.guard';
import { RequireWorkspacePermission } from '../permissions/permissions.decorators';
import { PermissionsGuard } from '../permissions/permissions.guard';
import { CreateReportDto } from './reports.dto';
import { ReportsService } from './reports.service';

/**
 * Workspace report generation and exports. Report bytes are never served from a
 * public directory: every download goes through this guarded route, scoped to
 * the workspace in the URL and the authenticated member's reports.view grant.
 */
@ApiTags('reports')
@ApiBearerAuth()
@Controller('workspaces/:workspaceId/reports')
@UseGuards(PermissionsGuard)
export class ReportsController {
  constructor(private readonly reports: ReportsService) {}

  @Get()
  @RequireWorkspacePermission('reports.view')
  list(@Req() req: AuthenticatedRequest, @Param('workspaceId', ParseUUIDPipe) workspaceId: string) {
    return this.reports.list(workspaceId, req.user!);
  }

  @Post()
  @RequireWorkspacePermission('reports.create')
  create(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Body() dto: CreateReportDto,
  ) {
    return this.reports.create(workspaceId, req.user!, dto);
  }

  @Get(':reportId')
  @RequireWorkspacePermission('reports.view')
  detail(
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('reportId', ParseUUIDPipe) reportId: string,
  ) {
    return this.reports.detail(workspaceId, reportId);
  }

  @Get(':reportId/download')
  @RequireWorkspacePermission('reports.export')
  async download(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('reportId', ParseUUIDPipe) reportId: string,
    @Res() response: Response,
  ) {
    const file = await this.reports.download(workspaceId, reportId);
    response.setHeader('Cache-Control', 'private, no-store');
    response.setHeader('X-Content-Type-Options', 'nosniff');
    response.setHeader('Content-Type', file.contentType);
    response.download(file.path, file.fileName, { headers: { 'Content-Type': file.contentType } });
  }

  @Delete(':reportId')
  @RequireWorkspacePermission('reports.delete')
  remove(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('reportId', ParseUUIDPipe) reportId: string,
  ) {
    return this.reports.remove(workspaceId, reportId, req.user!);
  }
}
