-- Generated reports: metadata, lifecycle and the location of the generated file.
-- Files themselves are written outside the web root by the reports worker and are
-- only streamed through the authorized download endpoint.
CREATE TYPE "ReportFormat" AS ENUM ('PDF', 'CSV', 'XLSX');
CREATE TYPE "ReportStatus" AS ENUM ('QUEUED', 'PROCESSING', 'COMPLETED', 'FAILED', 'EXPIRED');

CREATE TABLE "Report" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "workspaceId" UUID NOT NULL,
  "requestedById" UUID,
  "name" VARCHAR(200) NOT NULL,
  "type" VARCHAR(40) NOT NULL,
  "format" "ReportFormat" NOT NULL,
  "status" "ReportStatus" NOT NULL DEFAULT 'QUEUED',
  "dateFrom" TIMESTAMPTZ(3) NOT NULL,
  "dateTo" TIMESTAMPTZ(3) NOT NULL,
  "accountIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "platforms" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "metricIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "websiteIds" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  "scope" JSONB,
  "document" JSONB,
  "storageKey" VARCHAR(500),
  "fileName" VARCHAR(300),
  "contentType" VARCHAR(120),
  "sizeBytes" INTEGER,
  "checksum" VARCHAR(64),
  "errorCode" VARCHAR(80),
  "safeError" TEXT,
  "queuedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "startedAt" TIMESTAMPTZ(3),
  "completedAt" TIMESTAMPTZ(3),
  "generationMs" INTEGER,
  "expiresAt" TIMESTAMPTZ(3) NOT NULL,
  "downloadedAt" TIMESTAMPTZ(3),
  "downloadCount" INTEGER NOT NULL DEFAULT 0,
  "deletedAt" TIMESTAMPTZ(3),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "Report_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "Report_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "Report_requestedById_fkey" FOREIGN KEY ("requestedById") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE
);

CREATE UNIQUE INDEX "Report_storageKey_key" ON "Report"("storageKey");
CREATE INDEX "Report_workspaceId_status_createdAt_idx" ON "Report"("workspaceId", "status", "createdAt");
CREATE INDEX "Report_workspaceId_expiresAt_idx" ON "Report"("workspaceId", "expiresAt");
CREATE INDEX "Report_requestedById_createdAt_idx" ON "Report"("requestedById", "createdAt");
