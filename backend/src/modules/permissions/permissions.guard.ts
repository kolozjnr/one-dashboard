import { CanActivate, ExecutionContext, ForbiddenException, Injectable, Optional, ServiceUnavailableException } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { AuthenticatedRequest } from '../auth/access-token.guard';
import { PlatformSettingsService } from '../platform/platform-settings.service';
import { ADMIN_PERMISSION_KEY, ADMIN_PERMISSIONS_KEY, WORKSPACE_PERMISSION_KEY, WORKSPACE_PERMISSIONS_KEY } from './permissions.decorators';
import { TenantAccessService } from './tenant-access.service';

// Routes that stay reachable during maintenance mode so administrators can sign in
// and turn it off, and so public branding and health checks keep working.
const MAINTENANCE_EXEMPT = [
  /(^|\/)auth(\/|$)/,
  /(^|\/)admin(\/|$)/,
  /(^|\/)platform(\/|$)/,
  /(^|\/)users\/me(\/|$)/,
  /(^|\/)health(\/|$)/,
  /^\/docs(\/|$)/,
];

function isMaintenanceExempt(url: string): boolean {
  const path = url.split('?')[0] || '';
  return MAINTENANCE_EXEMPT.some((pattern) => pattern.test(path));
}

// Enforces the metadata published by RequireWorkspacePermission(s) / RequireAdminPermission(s).
// Registered as a global guard after AccessTokenGuard, so every protected endpoint is checked
// server-side regardless of what the frontend chooses to render.
@Injectable()
export class PermissionsGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly access: TenantAccessService,
    @Optional() private readonly settings?: PlatformSettingsService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    if (this.settings && (await this.settings.isMaintenanceMode())) {
      const url = request.originalUrl ?? request.url ?? '';
      if (!isMaintenanceExempt(url)) {
        throw new ServiceUnavailableException({
          code: 'MAINTENANCE_MODE',
          message: 'The platform is temporarily unavailable for maintenance',
        });
      }
    }
    const targets = [context.getHandler(), context.getClass()];
    const workspacePermission = this.reflector.getAllAndOverride<string | undefined>(WORKSPACE_PERMISSION_KEY, targets);
    const workspacePermissions = this.reflector.getAllAndOverride<string[] | undefined>(WORKSPACE_PERMISSIONS_KEY, targets);
    const adminPermission = this.reflector.getAllAndOverride<string | undefined>(ADMIN_PERMISSION_KEY, targets);
    const adminPermissions = this.reflector.getAllAndOverride<string[] | undefined>(ADMIN_PERMISSIONS_KEY, targets);
    const requiredWorkspace = [...(workspacePermission ? [workspacePermission] : []), ...(workspacePermissions ?? [])];
    const requiredAdmin = [...(adminPermission ? [adminPermission] : []), ...(adminPermissions ?? [])];
    if (requiredWorkspace.length) {
      const rawWorkspaceId = request.params.workspaceId;
      const workspaceId = Array.isArray(rawWorkspaceId) ? rawWorkspaceId[0] : rawWorkspaceId;
      if (!workspaceId || !request.user) throw new ForbiddenException('Workspace scope is required');
      await this.access.requireWorkspacePermissions(request.user, workspaceId, requiredWorkspace);
    }
    if (requiredAdmin.length) {
      if (!request.user) throw new ForbiddenException();
      await this.access.requireAdminPermissions(request.user, requiredAdmin);
    }
    return true;
  }
}
