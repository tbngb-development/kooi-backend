-- AlterTable
ALTER TABLE "Contact" ADD COLUMN "doNotCall" BOOLEAN NOT NULL DEFAULT false,
ADD COLUMN "dncReason" TEXT,
ADD COLUMN "dncUpdatedAt" TIMESTAMP(3),
ADD COLUMN "dncUpdatedBy" TEXT;

-- CreateIndex
CREATE INDEX "Contact_tenantId_doNotCall_idx" ON "Contact"("tenantId", "doNotCall");

-- Backfill doNotCall from active DNC Lead rows
UPDATE "Contact" c
SET
  "doNotCall" = true,
  "dncUpdatedAt" = COALESCE(c."dncUpdatedAt", NOW())
WHERE EXISTS (
  SELECT 1
  FROM "Lead" l
  WHERE l."contactId" = c."id"
    AND l."isDeleted" = false
    AND l."doNotCall" = true
);
