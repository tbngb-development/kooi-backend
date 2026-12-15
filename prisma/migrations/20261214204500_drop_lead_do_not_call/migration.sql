-- Ensure any Contact with a DNC Lead preserves doNotCall = true before dropping Lead.doNotCall
UPDATE "Contact" c
SET
  "doNotCall" = true,
  "dncUpdatedAt" = COALESCE(c."dncUpdatedAt", NOW())
WHERE c."doNotCall" = false
  AND EXISTS (
    SELECT 1
    FROM "Lead" l
    WHERE l."contactId" = c."id"
      AND l."doNotCall" = true
  );

-- DropColumn
ALTER TABLE "Lead" DROP COLUMN "doNotCall";
