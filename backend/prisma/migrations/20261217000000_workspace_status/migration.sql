-- Platform-managed subscriber status. Suspension keeps every row (billing history,
-- analytics, audit trail) but blocks subscriber access until reactivated.
CREATE TYPE "WorkspaceStatus" AS ENUM ('ACTIVE', 'SUSPENDED');

ALTER TABLE "Workspace" ADD COLUMN "status" "WorkspaceStatus" NOT NULL DEFAULT 'ACTIVE';

CREATE INDEX "Workspace_status_deletedAt_idx" ON "Workspace"("status", "deletedAt");
