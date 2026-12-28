-- Additive migration for Call Review & Assignment (no backfill).
-- Production rollout note: build indexes with CREATE INDEX CONCURRENTLY outside a transaction
-- if applying directly to a large live Call table.

-- CreateEnum
CREATE TYPE "ReviewStatus" AS ENUM ('PENDING', 'ASSIGNED', 'REVIEWED', 'RE_REVIEW');

-- CreateEnum
CREATE TYPE "ReviewOutcome" AS ENUM ('GOOD_CALL', 'QUALIFIED_LEAD', 'FOLLOW_UP_REQUIRED', 'INVALID_LEAD', 'AGENT_ISSUE', 'COMPLIANCE_ISSUE');

-- CreateEnum
CREATE TYPE "ReviewEventType" AS ENUM ('ASSIGNED', 'REASSIGNED', 'UNASSIGNED', 'REVIEWED', 'RE_REVIEW_REQUESTED');

-- CreateEnum
CREATE TYPE "ReviewEventSource" AS ENUM ('SINGLE', 'BULK', 'SYSTEM');

-- AlterTable
ALTER TABLE "Call"
  ADD COLUMN "reviewStatus" "ReviewStatus",
  ADD COLUMN "assignedToId" TEXT,
  ADD COLUMN "assignedById" TEXT,
  ADD COLUMN "assignedAt" TIMESTAMP(3),
  ADD COLUMN "reviewedById" TEXT,
  ADD COLUMN "reviewedAt" TIMESTAMP(3),
  ADD COLUMN "reviewOutcomes" "ReviewOutcome"[] NOT NULL DEFAULT ARRAY[]::"ReviewOutcome"[],
  ADD COLUMN "reviewNotes" TEXT;

-- CreateTable
CREATE TABLE "CallReviewEvent" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "callId" TEXT NOT NULL,
    "type" "ReviewEventType" NOT NULL,
    "actorId" TEXT,
    "fromStatus" "ReviewStatus",
    "toStatus" "ReviewStatus",
    "assignedToId" TEXT,
    "outcomes" "ReviewOutcome"[] NOT NULL DEFAULT ARRAY[]::"ReviewOutcome"[],
    "notes" TEXT,
    "source" "ReviewEventSource" NOT NULL DEFAULT 'SINGLE',
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,

    CONSTRAINT "CallReviewEvent_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "Call_tenantId_reviewStatus_assignedToId_idx" ON "Call"("tenantId", "reviewStatus", "assignedToId");

-- CreateIndex
CREATE INDEX "Call_tenantId_campaignId_isDeleted_reviewStatus_assignedToId_idx" ON "Call"("tenantId", "campaignId", "isDeleted", "reviewStatus", "assignedToId");

-- CreateIndex
CREATE INDEX "CallReviewEvent_tenantId_callId_createdAt_idx" ON "CallReviewEvent"("tenantId", "callId", "createdAt");

-- AddForeignKey
ALTER TABLE "Call"
  ADD CONSTRAINT "Call_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Call_assignedById_fkey" FOREIGN KEY ("assignedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "Call_reviewedById_fkey" FOREIGN KEY ("reviewedById") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;

-- AddForeignKey
ALTER TABLE "CallReviewEvent"
  ADD CONSTRAINT "CallReviewEvent_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "CallReviewEvent_callId_fkey" FOREIGN KEY ("callId") REFERENCES "Call"("id") ON DELETE CASCADE ON UPDATE CASCADE,
  ADD CONSTRAINT "CallReviewEvent_actorId_fkey" FOREIGN KEY ("actorId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE,
  ADD CONSTRAINT "CallReviewEvent_assignedToId_fkey" FOREIGN KEY ("assignedToId") REFERENCES "User"("id") ON DELETE RESTRICT ON UPDATE CASCADE;
