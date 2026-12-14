ALTER TABLE "Website"
  ADD COLUMN "siteId" UUID NOT NULL DEFAULT gen_random_uuid(),
  ADD COLUMN "trackingEnabled" BOOLEAN NOT NULL DEFAULT false,
  ADD COLUMN "trackingSettings" JSONB;
CREATE UNIQUE INDEX "Website_siteId_key" ON "Website"("siteId");
ALTER TABLE "Website" ALTER COLUMN "siteId" DROP DEFAULT;

CREATE TABLE "WebsiteEvent" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "workspaceId" UUID NOT NULL,
  "websiteId" UUID NOT NULL,
  "eventId" VARCHAR(80) NOT NULL,
  "sessionId" VARCHAR(64) NOT NULL,
  "visitorId" VARCHAR(64),
  "eventType" VARCHAR(24) NOT NULL,
  "eventName" VARCHAR(80),
  "pagePath" VARCHAR(1000) NOT NULL,
  "pageTitle" VARCHAR(300),
  "referrerHost" VARCHAR(253),
  "deviceCategory" VARCHAR(20) NOT NULL,
  "browser" VARCHAR(40) NOT NULL,
  "operatingSystem" VARCHAR(40) NOT NULL,
  "countryCode" CHAR(2),
  "customProperties" JSONB,
  "occurredAt" TIMESTAMPTZ(3) NOT NULL,
  "receivedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "WebsiteEvent_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "WebsiteEvent_workspaceId_websiteId_fkey" FOREIGN KEY ("workspaceId", "websiteId") REFERENCES "Website"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE
);
ALTER TABLE "WebsiteEvent" ALTER COLUMN "id" DROP DEFAULT;
CREATE UNIQUE INDEX "WebsiteEvent_websiteId_eventId_key" ON "WebsiteEvent"("websiteId", "eventId");
CREATE INDEX "WebsiteEvent_workspaceId_websiteId_occurredAt_idx" ON "WebsiteEvent"("workspaceId", "websiteId", "occurredAt");
CREATE INDEX "WebsiteEvent_websiteId_sessionId_occurredAt_idx" ON "WebsiteEvent"("websiteId", "sessionId", "occurredAt");
CREATE INDEX "WebsiteEvent_workspaceId_websiteId_eventType_occurredAt_idx" ON "WebsiteEvent"("workspaceId", "websiteId", "eventType", "occurredAt");
