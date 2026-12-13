-- Analytics normalization + metric registry.
--
-- Metric definitions are resolved from `modules/analytics/metric-registry.ts`
-- and mirrored here so read paths can join on the catalog without a code
-- deploy. Snapshots carry their source metadata and aggregation level, and
-- provider responses are stored selectively after sanitization.

-- CreateEnum
CREATE TYPE "MetricAvailability" AS ENUM ('AVAILABLE', 'CONDITIONAL', 'DERIVED', 'UNAVAILABLE');

-- AlterTable: metric definition metadata
ALTER TABLE "AnalyticsMetric"
    ADD COLUMN "description" TEXT,
    ADD COLUMN "category" VARCHAR(40) NOT NULL DEFAULT 'other',
    ADD COLUMN "dataType" VARCHAR(30) NOT NULL DEFAULT 'count',
    ADD COLUMN "platforms" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "supportedAccountTypes" TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
    ADD COLUMN "availability" "MetricAvailability" NOT NULL DEFAULT 'AVAILABLE',
    ADD COLUMN "visualizationType" VARCHAR(30) NOT NULL DEFAULT 'number',
    ADD COLUMN "comparisonSupport" VARCHAR(30) NOT NULL DEFAULT 'none',
    ADD COLUMN "isCommon" BOOLEAN NOT NULL DEFAULT false,
    ADD COLUMN "formula" TEXT,
    ADD COLUMN "updatedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP;

-- AlterTable: per-account capability state
ALTER TABLE "AccountMetricCapability"
    ADD COLUMN "availability" "MetricAvailability" NOT NULL DEFAULT 'AVAILABLE',
    ADD COLUMN "reason" TEXT,
    ADD COLUMN "lastObservedAt" TIMESTAMPTZ(3);

-- AlterTable: observation provenance
ALTER TABLE "AnalyticsSnapshot"
    ADD COLUMN "source" JSONB,
    ADD COLUMN "aggregationLevel" VARCHAR(30) NOT NULL DEFAULT 'account';

-- CreateTable: selectively stored, sanitized provider responses
CREATE TABLE "ProviderResponse" (
    "id" UUID NOT NULL,
    "workspaceId" UUID NOT NULL,
    "accountId" UUID,
    "providerKey" VARCHAR(80) NOT NULL,
    "product" VARCHAR(80),
    "method" VARCHAR(10) NOT NULL,
    "endpoint" VARCHAR(600) NOT NULL,
    "httpStatus" INTEGER,
    "durationMs" INTEGER,
    "errorKind" VARCHAR(40),
    "payload" JSONB,
    "payloadSize" INTEGER NOT NULL DEFAULT 0,
    "truncated" BOOLEAN NOT NULL DEFAULT false,
    "collectedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "ProviderResponse_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "ProviderResponse_workspaceId_accountId_collectedAt_idx" ON "ProviderResponse"("workspaceId", "accountId", "collectedAt");
CREATE INDEX "ProviderResponse_workspaceId_providerKey_collectedAt_idx" ON "ProviderResponse"("workspaceId", "providerKey", "collectedAt");
CREATE INDEX "ProviderResponse_workspaceId_errorKind_collectedAt_idx" ON "ProviderResponse"("workspaceId", "errorKind", "collectedAt");

-- AddForeignKey
ALTER TABLE "ProviderResponse" ADD CONSTRAINT "ProviderResponse_workspaceId_fkey" FOREIGN KEY ("workspaceId") REFERENCES "Workspace"("id") ON DELETE CASCADE ON UPDATE CASCADE;
ALTER TABLE "ProviderResponse" ADD CONSTRAINT "ProviderResponse_workspaceId_accountId_fkey" FOREIGN KEY ("workspaceId", "accountId") REFERENCES "ConnectedAccount"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE;
