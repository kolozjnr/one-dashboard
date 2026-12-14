-- Central notification system: templates, per-event channel switches, user
-- preferences, the email outbox and delivery logs.
--
-- Notification rows become channel-agnostic and may be account-scoped (no
-- workspace) for authentication events. The old membership foreign key is
-- replaced by a direct user foreign key so an account notification survives a
-- workspace removal while still cascading when the user is deleted.

CREATE TYPE "NotificationChannel" AS ENUM ('IN_APP', 'EMAIL');
CREATE TYPE "NotificationOutboxStatus" AS ENUM ('PENDING', 'PROCESSING', 'SENT', 'FAILED');
CREATE TYPE "NotificationDeliveryStatus" AS ENUM ('SENT', 'FAILED', 'SKIPPED');

-- Notification: optional workspace, direct user relation, idempotency key.
ALTER TABLE "Notification" DROP CONSTRAINT "Notification_workspaceId_userId_fkey";
ALTER TABLE "Notification" ALTER COLUMN "workspaceId" DROP NOT NULL;
ALTER TABLE "Notification" ADD COLUMN "dedupeKey" VARCHAR(220);

CREATE UNIQUE INDEX "Notification_dedupeKey_key" ON "Notification"("dedupeKey");
CREATE INDEX "Notification_userId_readAt_createdAt_idx" ON "Notification"("userId", "readAt", "createdAt");

ALTER TABLE "Notification" ADD CONSTRAINT "Notification_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Admin template overrides. A missing row means the built-in default is used.
CREATE TABLE "NotificationTemplate" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "eventKey" VARCHAR(120) NOT NULL,
  "subject" VARCHAR(300) NOT NULL,
  "body" TEXT NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "updatedById" UUID,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "NotificationTemplate_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "NotificationTemplate_eventKey_key" ON "NotificationTemplate"("eventKey");
CREATE INDEX "NotificationTemplate_updatedAt_idx" ON "NotificationTemplate"("updatedAt");

-- Per-event switches controlled from the admin Email Notifications page.
CREATE TABLE "NotificationTypeSetting" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "eventKey" VARCHAR(120) NOT NULL,
  "emailEnabled" BOOLEAN NOT NULL DEFAULT true,
  "inAppEnabled" BOOLEAN NOT NULL DEFAULT true,
  "updatedById" UUID,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "NotificationTypeSetting_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "NotificationTypeSetting_eventKey_key" ON "NotificationTypeSetting"("eventKey");
CREATE INDEX "NotificationTypeSetting_updatedAt_idx" ON "NotificationTypeSetting"("updatedAt");

-- User opt-outs. Security-critical events ignore these rows at delivery time.
CREATE TABLE "NotificationPreference" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "userId" UUID NOT NULL,
  "eventKey" VARCHAR(120) NOT NULL,
  "channel" "NotificationChannel" NOT NULL,
  "enabled" BOOLEAN NOT NULL DEFAULT true,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "NotificationPreference_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "NotificationPreference_userId_eventKey_channel_key"
  ON "NotificationPreference"("userId", "eventKey", "channel");
CREATE INDEX "NotificationPreference_userId_eventKey_idx"
  ON "NotificationPreference"("userId", "eventKey");

ALTER TABLE "NotificationPreference" ADD CONSTRAINT "NotificationPreference_userId_fkey"
  FOREIGN KEY ("userId") REFERENCES "User"("id") ON DELETE CASCADE ON UPDATE CASCADE;

-- Transactional outbox. One row per recipient/channel, written with the business
-- change, then claimed by the notifications worker.
CREATE TABLE "NotificationOutbox" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "eventKey" VARCHAR(120) NOT NULL,
  "channel" "NotificationChannel" NOT NULL DEFAULT 'EMAIL',
  "status" "NotificationOutboxStatus" NOT NULL DEFAULT 'PENDING',
  "userId" UUID,
  "workspaceId" UUID,
  "notificationId" UUID,
  "dedupeKey" VARCHAR(240),
  "recipient" VARCHAR(320) NOT NULL,
  "subject" VARCHAR(300) NOT NULL,
  "body" TEXT NOT NULL,
  "payload" JSONB,
  "attempts" INTEGER NOT NULL DEFAULT 0,
  "maxAttempts" INTEGER NOT NULL DEFAULT 5,
  "availableAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "processingStartedAt" TIMESTAMPTZ(3),
  "sentAt" TIMESTAMPTZ(3),
  "lastError" VARCHAR(500),
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  "updatedAt" TIMESTAMPTZ(3) NOT NULL,
  CONSTRAINT "NotificationOutbox_pkey" PRIMARY KEY ("id")
);

CREATE UNIQUE INDEX "NotificationOutbox_dedupeKey_key" ON "NotificationOutbox"("dedupeKey");
CREATE INDEX "NotificationOutbox_status_availableAt_idx" ON "NotificationOutbox"("status", "availableAt");
CREATE INDEX "NotificationOutbox_eventKey_createdAt_idx" ON "NotificationOutbox"("eventKey", "createdAt");
CREATE INDEX "NotificationOutbox_userId_createdAt_idx" ON "NotificationOutbox"("userId", "createdAt");

-- Delivery attempts. Safe metadata only (recipient address, status, reason).
CREATE TABLE "NotificationDeliveryLog" (
  "id" UUID NOT NULL DEFAULT gen_random_uuid(),
  "outboxId" UUID,
  "eventKey" VARCHAR(120) NOT NULL,
  "channel" "NotificationChannel" NOT NULL,
  "provider" VARCHAR(40) NOT NULL,
  "recipient" VARCHAR(320) NOT NULL,
  "status" "NotificationDeliveryStatus" NOT NULL,
  "reason" VARCHAR(300),
  "durationMs" INTEGER,
  "attemptedAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "NotificationDeliveryLog_pkey" PRIMARY KEY ("id")
);

CREATE INDEX "NotificationDeliveryLog_eventKey_attemptedAt_idx"
  ON "NotificationDeliveryLog"("eventKey", "attemptedAt");
CREATE INDEX "NotificationDeliveryLog_status_attemptedAt_idx"
  ON "NotificationDeliveryLog"("status", "attemptedAt");
CREATE INDEX "NotificationDeliveryLog_outboxId_idx"
  ON "NotificationDeliveryLog"("outboxId");
