-- AlterTable
ALTER TABLE "PhoneNumber" ADD COLUMN     "billingAnchorDay" INTEGER,
ADD COLUMN     "billingCycleCount" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "billingPausedAt" TIMESTAMP(3),
ADD COLUMN     "consecutiveUnpaidCycles" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "lastBilledAt" TIMESTAMP(3),
ADD COLUMN     "monthlyRentalPaisa" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "nextDueDate" TIMESTAMP(3),
ADD COLUMN     "suspendedForNonPaymentAt" TIMESTAMP(3);

-- CreateIndex
CREATE INDEX "PhoneNumber_status_tenantId_nextDueDate_idx" ON "PhoneNumber"("status", "tenantId", "nextDueDate");
