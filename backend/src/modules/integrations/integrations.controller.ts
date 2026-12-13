import {
  Body,
  Controller,
  Get,
  HttpCode,
  HttpStatus,
  Param,
  ParseUUIDPipe,
  Patch,
  Post,
  Query,
  Req,
  UseGuards,
} from '@nestjs/common';
import { ApiBearerAuth, ApiTags } from '@nestjs/swagger';
import { Public } from '../auth/public.decorator';
import type { AuthenticatedRequest } from '../auth/access-token.guard';
import { RequireWorkspacePermission } from '../permissions/permissions.decorators';
import { PermissionsGuard } from '../permissions/permissions.guard';
import {
  AuthorizeDto,
  ConnectSelectionDto,
  InsightsQueryDto,
  RenameConnectedAccountDto,
} from './integrations.dto';
import { IntegrationsService } from './integrations.service';

/**
 * Workspace integration surface. What is deliberately absent: no route that
 * trusts redirect parameters for anything except the signed-state callbacks
 * below, and no endpoint that ever returns a token — only scopes, expiry and
 * account metadata cross this boundary.
 */
@ApiTags('integrations')
@ApiBearerAuth()
@Controller('workspaces/:workspaceId/integrations')
@UseGuards(PermissionsGuard)
export class IntegrationsController {
  constructor(private readonly integrations: IntegrationsService) {}

  @Get()
  @RequireWorkspacePermission('integrations.view')
  list(@Req() req: AuthenticatedRequest, @Param('workspaceId', ParseUUIDPipe) workspaceId: string) {
    return this.integrations.list(req.user!, workspaceId);
  }

  /** Returns the provider authorization URL the browser should be sent to. */
  @Post('authorize')
  @RequireWorkspacePermission('integrations.connect')
  @HttpCode(HttpStatus.OK)
  authorize(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Body() input: AuthorizeDto,
  ) {
    return this.integrations.authorize(req.user!, workspaceId, input.product, {
      includeRevenue: input.includeRevenue,
      includeAds: input.includeAds,
      includeActivity: input.includeActivity,
    });
  }

  /** Pending discovery created by the OAuth callback. Tokens stay encrypted server-side. */
  @Get('selections/:selectionId')
  @RequireWorkspacePermission('integrations.view')
  selection(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('selectionId', ParseUUIDPipe) selectionId: string,
  ) {
    return this.integrations.getSelection(req.user!, workspaceId, selectionId);
  }

  @Post('selections/:selectionId/connect')
  @RequireWorkspacePermission('integrations.connect')
  @HttpCode(HttpStatus.OK)
  connectSelection(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('selectionId', ParseUUIDPipe) selectionId: string,
    @Body() input: ConnectSelectionDto,
  ) {
    return this.integrations.connectSelection(req.user!, workspaceId, selectionId, input.providerAccountIds);
  }

  @Post('selections/:selectionId/cancel')
  @RequireWorkspacePermission('integrations.connect')
  @HttpCode(HttpStatus.OK)
  cancelSelection(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('selectionId', ParseUUIDPipe) selectionId: string,
  ) {
    return this.integrations.cancelSelection(req.user!, workspaceId, selectionId);
  }

  @Get(':accountId')
  @RequireWorkspacePermission('integrations.view')
  detail(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
  ) {
    return this.integrations.detail(req.user!, workspaceId, accountId);
  }

  @Patch(':accountId')
  @RequireWorkspacePermission('integrations.manage')
  rename(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Body() input: RenameConnectedAccountDto,
  ) {
    return this.integrations.rename(req.user!, workspaceId, accountId, input.displayName);
  }

  @Post(':accountId/refresh')
  @RequireWorkspacePermission('integrations.connect')
  @HttpCode(HttpStatus.OK)
  refreshConnection(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
  ) {
    return this.integrations.refreshConnection(req.user!, workspaceId, accountId);
  }

  @Post(':accountId/reconnect')
  @RequireWorkspacePermission('integrations.connect')
  @HttpCode(HttpStatus.OK)
  reconnect(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
  ) {
    return this.integrations.reconnect(req.user!, workspaceId, accountId);
  }

  @Get(':accountId/insights')
  @RequireWorkspacePermission('analytics.view')
  insights(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
    @Query() query: InsightsQueryDto,
  ) {
    return this.integrations.syncInsights(req.user!, workspaceId, accountId, query);
  }

  @Post(':accountId/disconnect')
  @RequireWorkspacePermission('integrations.disconnect')
  @HttpCode(HttpStatus.OK)
  disconnect(
    @Req() req: AuthenticatedRequest,
    @Param('workspaceId', ParseUUIDPipe) workspaceId: string,
    @Param('accountId', ParseUUIDPipe) accountId: string,
  ) {
    return this.integrations.disconnect(req.user!, workspaceId, accountId);
  }
}

/**
 * Shared implementation for the provider OAuth redirect targets. Each
 * provider registers its own fixed URI (see META_REDIRECT_URI,
 * TIKTOK_REDIRECT_URI, X_REDIRECT_URI), so the controllers live outside the
 * workspace-scoped controller and are `@Public()`: the browser arrives from
 * the provider carrying no guarantee of a live session, and the signed state
 * — not a cookie — proves which workspace started the flow. They return JSON;
 * the Next.js routes at the matching /auth/<provider>/callback path perform
 * the browser redirect.
 */
abstract class OAuthCallbackController {
  protected constructor(private readonly integrations: IntegrationsService) {}

  protected handle(query: Record<string, string | string[] | undefined>) {
    const pick = (key: string): string | undefined => {
      const value = query[key];
      return Array.isArray(value) ? value[0] : value;
    };
    return this.integrations.handleCallback({
      code: pick('code'),
      state: pick('state'),
      error: pick('error'),
      error_description: pick('error_description'),
    });
  }
}

@ApiTags('integrations')
@Controller('integrations/meta')
export class MetaCallbackController extends OAuthCallbackController {
  constructor(integrations: IntegrationsService) {
    super(integrations);
  }

  @Public()
  @Get('callback')
  callback(@Query() query: Record<string, string | string[] | undefined>) {
    return this.handle(query);
  }
}

/** TikTok Login Kit / Display API and TikTok for Business share one route. */
@ApiTags('integrations')
@Controller('integrations/tiktok')
export class TikTokCallbackController extends OAuthCallbackController {
  constructor(integrations: IntegrationsService) {
    super(integrations);
  }

  @Public()
  @Get('callback')
  callback(@Query() query: Record<string, string | string[] | undefined>) {
    return this.handle(query);
  }
}

/** X OAuth 2.0 PKCE redirect target. */
@ApiTags('integrations')
@Controller('integrations/x')
export class XCallbackController extends OAuthCallbackController {
  constructor(integrations: IntegrationsService) {
    super(integrations);
  }

  @Public()
  @Get('callback')
  callback(@Query() query: Record<string, string | string[] | undefined>) {
    return this.handle(query);
  }
}

/** Google OAuth 2.0 redirect target for YouTube. */
@ApiTags('integrations')
@Controller('integrations/youtube')
export class YouTubeCallbackController extends OAuthCallbackController {
  constructor(integrations: IntegrationsService) {
    super(integrations);
  }

  @Public()
  @Get('callback')
  callback(@Query() query: Record<string, string | string[] | undefined>) {
    return this.handle(query);
  }
}

/**
 * LinkedIn redirect target for BOTH products (member profile and Page). The
 * signed state carries `p`, so the callback runs the matching adapter.
 */
@ApiTags('integrations')
@Controller('integrations/linkedin')
export class LinkedInCallbackController extends OAuthCallbackController {
  constructor(integrations: IntegrationsService) {
    super(integrations);
  }

  @Public()
  @Get('callback')
  callback(@Query() query: Record<string, string | string[] | undefined>) {
    return this.handle(query);
  }
}

/** Pinterest OAuth 2.0 redirect target (organic account + optional ad accounts). */
@ApiTags('integrations')
@Controller('integrations/pinterest')
export class PinterestCallbackController extends OAuthCallbackController {
  constructor(integrations: IntegrationsService) {
    super(integrations);
  }

  @Public()
  @Get('callback')
  callback(@Query() query: Record<string, string | string[] | undefined>) {
    return this.handle(query);
  }
}

/** Official Threads API redirect target. */
@ApiTags('integrations')
@Controller('integrations/threads')
export class ThreadsCallbackController extends OAuthCallbackController {
  constructor(integrations: IntegrationsService) {
    super(integrations);
  }

  @Public()
  @Get('callback')
  callback(@Query() query: Record<string, string | string[] | undefined>) {
    return this.handle(query);
  }
}

/**
 * Snapchat redirect target for BOTH products (Public Profile and Ads). The
 * signed state carries `p`, so the callback runs the matching adapter with the
 * matching client credentials and scope.
 */
@ApiTags('integrations')
@Controller('integrations/snapchat')
export class SnapchatCallbackController extends OAuthCallbackController {
  constructor(integrations: IntegrationsService) {
    super(integrations);
  }

  @Public()
  @Get('callback')
  callback(@Query() query: Record<string, string | string[] | undefined>) {
    return this.handle(query);
  }
}

/** Spotify Web API redirect target (Authorization Code flow). */
@ApiTags('integrations')
@Controller('integrations/spotify')
export class SpotifyCallbackController extends OAuthCallbackController {
  constructor(integrations: IntegrationsService) {
    super(integrations);
  }

  @Public()
  @Get('callback')
  callback(@Query() query: Record<string, string | string[] | undefined>) {
    return this.handle(query);
  }
}

/** Slack OAuth v2 redirect target (user-scope grant). */
@ApiTags('integrations')
@Controller('integrations/slack')
export class SlackCallbackController extends OAuthCallbackController {
  constructor(integrations: IntegrationsService) {
    super(integrations);
  }

  @Public()
  @Get('callback')
  callback(@Query() query: Record<string, string | string[] | undefined>) {
    return this.handle(query);
  }
}
