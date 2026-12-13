-- CreateEnum
CREATE TYPE "IntegrationSelectionStatus" AS ENUM ('PENDING', 'CONSUMED', 'CANCELED');

-- AlterTable: normalized connected-account lifecycle fields
ALTER TABLE "ConnectedAccount"
    ADD COLUMN "providerDisplayName" VARCHAR(180),
    ADD COLUMN "displayNameCustomized" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "username" VARCHAR(180),
    ADD COLUMN "accountType" VARCHAR(80),
    ADD COLUMN "profileUrl" TEXT,
    ADD COLUMN "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "syncEnabled" BOOLEAN NOT NULL DEFAULT true,
    ADD COLUMN "lastSyncStatus" VARCHAR(40),
    ADD COLUMN "lastSyncError" TEXT,
    ADD COLUMN "connectedAt" TIMESTAMPTZ(3),
    ADD COLUMN "disconnectedAt" TIMESTAMPTZ(3);

-- Backfill the label provenance for rows created before this migration. These
-- rows were created from provider discovery, so the current display name is
-- the provider's name and not a custom label.
UPDATE "ConnectedAccount"
SET "providerDisplayName" = "displayName",
    "connectedAt" = "createdAt"
WHERE "providerDisplayName" IS NULL;

-- CreateTable
CREATE TABLE "IntegrationSelection" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "providerId" UUID NOT NULL,
    "actorId" UUID,
    "product" VARCHAR(80) NOT NULL,
    "payloadCiphertext" TEXT,
    "scopes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    "status" "IntegrationSelectionStatus" NOT NULL DEFAULT 'PENDING',
    "expiresAt" TIMESTAMPTZ(3) NOT NULL,
    "consumedAt" TIMESTAMPTZ(3),
    "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMPTZ(3) NOT NULL,

    CONSTRAINT "IntegrationSelection_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "IntegrationSelection_workspaceId_status_expiresAt_idx" ON "IntegrationSelection"("workspaceId", "status", "expiresAt");

-- CreateIndex
CREATE INDEX "IntegrationSelection_providerId_status_idx" ON "IntegrationSelection"("providerId", "status");

-- AddForeignKey
ALTER TABLE "IntegrationSelection" ADD CONSTRAINT "IntegrationSelection_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "IntegrationSelection" ADD CONSTRAINT "IntegrationSelection_providerId_fkey" FOREIGN KEY ("providerId") REFERENCES "IntegrationProvider"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
