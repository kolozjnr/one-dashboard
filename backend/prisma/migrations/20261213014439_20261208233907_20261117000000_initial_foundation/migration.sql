-- AlterTable
ALTER TABLE "AnalyticsMetric" ALTER COLUMN "updatedAt" DROP DEFAULT;

-- AlterTable
ALTER TABLE "Website" ALTER COLUMN "siteId" DROP DEFAULT;

-- AlterTable
ALTER TABLE "WebsiteEvent" ALTER COLUMN "id" DROP DEFAULT;
