-- Audit trail correlation fields and append-only enforcement.
-- Ordinary application writes may only INSERT into AuditLog. Updates and deletes are
-- rejected by the database itself so even a bug or compromised service path cannot
-- rewrite recorded history.

ALTER TABLE "AuditLog"
  ADD COLUMN "requestId" VARCHAR(64),
  ADD COLUMN "ipAddress" VARCHAR(64);

CREATE INDEX "AuditLog_requestId_idx" ON "AuditLog"("requestId");

CREATE OR REPLACE FUNCTION "prevent_audit_log_mutation"()
RETURNS trigger AS $$
BEGIN
  RAISE EXCEPTION 'AuditLog is append-only';
END;
$$ LANGUAGE plpgsql;

DROP TRIGGER IF EXISTS "AuditLog_append_only" ON "AuditLog";
CREATE TRIGGER "AuditLog_append_only"
  BEFORE UPDATE OR DELETE ON "AuditLog"
  FOR EACH ROW EXECUTE FUNCTION "prevent_audit_log_mutation"();

DROP TRIGGER IF EXISTS "AuditLog_no_truncate" ON "AuditLog";
CREATE TRIGGER "AuditLog_no_truncate"
  BEFORE TRUNCATE ON "AuditLog"
  FOR EACH STATEMENT EXECUTE FUNCTION "prevent_audit_log_mutation"();
