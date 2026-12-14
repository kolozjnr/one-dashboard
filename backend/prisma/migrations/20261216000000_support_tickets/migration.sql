ALTER TABLE "SupportTicket"
  ADD COLUMN "category" VARCHAR(80) NOT NULL DEFAULT 'general',
  ADD COLUMN "assignedAdminId" UUID;

ALTER TABLE "SupportMessage" ADD COLUMN "isInternal" BOOLEAN NOT NULL DEFAULT false;
CREATE UNIQUE INDEX "SupportMessage_workspaceId_id_key" ON "SupportMessage"("workspaceId", "id");
ALTER TABLE "SupportTicket" ADD CONSTRAINT "SupportTicket_assignedAdminId_fkey"
  FOREIGN KEY ("assignedAdminId") REFERENCES "User"("id") ON DELETE SET NULL ON UPDATE CASCADE;

CREATE TABLE "SupportAttachment" (
  "id" UUID NOT NULL,
  "workspaceId" UUID NOT NULL,
  "ticketId" UUID NOT NULL,
  "messageId" UUID,
  "uploadedById" UUID NOT NULL,
  "fileName" VARCHAR(255) NOT NULL,
  "contentType" VARCHAR(100) NOT NULL,
  "size" INTEGER NOT NULL,
  "data" BYTEA NOT NULL,
  "sha256" CHAR(64) NOT NULL,
  "createdAt" TIMESTAMPTZ(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
  CONSTRAINT "SupportAttachment_pkey" PRIMARY KEY ("id"),
  CONSTRAINT "SupportAttachment_workspaceId_ticketId_fkey" FOREIGN KEY ("workspaceId", "ticketId") REFERENCES "SupportTicket"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SupportAttachment_workspaceId_messageId_fkey" FOREIGN KEY ("workspaceId", "messageId") REFERENCES "SupportMessage"("workspaceId", "id") ON DELETE CASCADE ON UPDATE CASCADE,
  CONSTRAINT "SupportAttachment_uploadedById_fkey" FOREIGN KEY ("uploadedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE
);
CREATE INDEX "SupportAttachment_workspaceId_ticketId_createdAt_idx" ON "SupportAttachment"("workspaceId", "ticketId", "createdAt");
