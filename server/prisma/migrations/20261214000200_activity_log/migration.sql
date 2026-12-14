-- Add a user-facing description and visibility flag so the same audit table can
-- power both the technical audit log and the document activity feed.
ALTER TABLE "audit_log" ADD COLUMN "description" TEXT;
ALTER TABLE "audit_log" ADD COLUMN "visible" BOOLEAN NOT NULL DEFAULT false;
