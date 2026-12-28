-- DropColumn
-- Destructive: ships ONLY after Phase 3 code is live and data loss has been approved.
-- Do NOT apply until existing non-empty Lead.company values have been reviewed.
ALTER TABLE "Lead" DROP COLUMN "company";
