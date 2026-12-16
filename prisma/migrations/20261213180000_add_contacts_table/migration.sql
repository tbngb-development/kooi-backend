-- CreateTable
CREATE TABLE "Contact" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "phone" TEXT NOT NULL,
    "name" TEXT,
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "Contact_pkey" PRIMARY KEY ("id")
);

-- AlterTable
ALTER TABLE "Lead" ADD COLUMN "contactId" TEXT;

-- CreateIndex
CREATE UNIQUE INDEX "Contact_tenantId_phone_key" ON "Contact"("tenantId", "phone");
CREATE INDEX "Contact_tenantId_updatedAt_idx" ON "Contact"("tenantId", "updatedAt");
CREATE INDEX "Contact_tenantId_name_idx" ON "Contact"("tenantId", "name");
CREATE INDEX "Lead_contactId_isDeleted_idx" ON "Lead"("contactId", "isDeleted");
CREATE INDEX "Lead_tenantId_phone_idx" ON "Lead"("tenantId", "phone");

-- AddForeignKey
ALTER TABLE "Contact" ADD CONSTRAINT "Contact_tenantId_fkey"
  FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

ALTER TABLE "Lead" ADD CONSTRAINT "Lead_contactId_fkey"
  FOREIGN KEY ("contactId") REFERENCES "Contact"("id") ON DELETE SET NULL ON UPDATE CASCADE;

-- Backfill Contact table from existing Lead rows (latest non-null name wins)
INSERT INTO "Contact" ("id", "tenantId", "phone", "name", "createdAt", "updatedAt")
SELECT
    gen_random_uuid()::text,
    agg."tenantId",
    agg."phone",
    (
        SELECT NULLIF(TRIM(l2."name"), '')
        FROM "Lead" l2
        WHERE l2."tenantId" = agg."tenantId"
          AND l2."phone" = agg."phone"
          AND NULLIF(TRIM(l2."name"), '') IS NOT NULL
        ORDER BY l2."createdAt" DESC, l2."updatedAt" DESC
        LIMIT 1
    ) AS "name",
    agg."firstCreatedAt",
    agg."lastUpdatedAt"
FROM (
    SELECT
        "tenantId",
        "phone",
        MIN("createdAt") AS "firstCreatedAt",
        MAX("updatedAt") AS "lastUpdatedAt"
    FROM "Lead"
    GROUP BY "tenantId", "phone"
) agg
ON CONFLICT ("tenantId", "phone") DO NOTHING;

-- Link existing Lead rows to their Contact
UPDATE "Lead" l
SET "contactId" = c."id"
FROM "Contact" c
WHERE l."tenantId" = c."tenantId"
  AND l."phone" = c."phone"
  AND l."contactId" IS NULL;
