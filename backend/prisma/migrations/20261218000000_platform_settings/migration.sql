-- Platform-wide settings: full branding columns, richer announcements with
-- audiences/type/enable flag, and per-user delivery tracking.

ALTER TABLE "BrandSettings"
  ADD COLUMN "lightLogoUrl" TEXT,
  ADD COLUMN "darkLogoUrl" TEXT,
  ADD COLUMN "faviconUrl" TEXT,
  ADD COLUMN "description" VARCHAR(500),
  ADD COLUMN "secondaryColor" VARCHAR(7),
  ADD COLUMN "accentColor" VARCHAR(7),
  ADD COLUMN "supportEmail" VARCHAR(320),
  ADD COLUMN "publicUrl" TEXT,
  ADD COLUMN "updatedById" UUID;

CREATE TYPE "AnnouncementType" AS ENUM ('INFORMATION', 'MAINTENANCE', 'UPDATE', 'WARNING');
CREATE TYPE "AnnouncementAudience" AS ENUM ('ALL_USERS', 'SUBSCRIBERS', 'PLAN', 'WORKSPACE');

ALTER TABLE "Announcement"
  ADD COLUMN "type" "AnnouncementType" NOT NULL DEFAULT 'INFORMATION',
  ADD COLUMN "audience" "AnnouncementAudience" NOT NULL DEFAULT 'ALL_USERS',
  ADD COLUMN "planKey" VARCHAR(80),
  ADD COLUMN "workspaceId" UUID,
  ADD COLUMN "isEnabled" BOOLEAN NOT NULL DEFAULT true,
  ADD COLUMN "createdById" UUID,
  ADD COLUMN "updatedById" UUID;

CREATE INDEX "Announcement_audience_planKey_workspaceId_idx"
  ON "Announcement"("audience", "planKey", "workspaceId");
CREATE INDEX "Announcement_workspaceId_idx" ON "Announcement"("workspaceId");

ALTER TABLE "Announcement" ADD CONSTRAINT "Announcement_workspaceId_fkey"
  FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "AnnouncementDelivery" (
  "id" UUID NOT NULL,
  "announcementId" UUID NOT NULL,
  "userId" UUID NOT NULL,
  "deliveredAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "seenAt" TIMESTAMPTZ(3),
  "dismissedAt" TIMESTAMPTZ(3),
  CONSTRAINT "AnnouncementDelivery_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "AnnouncementDelivery_announcementId_userId_key"
  ON "AnnouncementDelivery"("announcementId", "userId");
CREATE INDEX "AnnouncementDelivery_userId_dismissedAt_idx"
  ON "AnnouncementDelivery"("userId", "dismissedAt");

ALTER TABLE "AnnouncementDelivery" ADD CONSTRAINT "AnnouncementDelivery_announcementId_fkey"
  FOREIGN KEY ("announcementId") REFERENCES "Announcement"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "AnnouncementDelivery" ADD CONSTRAINT "AnnouncementDelivery_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;
