-- AlterEnum
ALTER TYPE "WalletTxSourceType" ADD VALUE 'TELEPHONY_RENTAL';

-- CreateTable
CREATE TABLE "SarvamTelephonyConnectionBilling" (
    "id" TEXT NOT NULL,
    "tenantId" TEXT NOT NULL,
    "connectionId" TEXT NOT NULL,
    "agentPhoneNumber" TEXT NOT NULL,
    "monthlyRentalPaisa" INTEGER NOT NULL DEFAULT 0,
    "isActive" BOOLEAN NOT NULL DEFAULT true,
    "billingAnchorDay" INTEGER,
    "billingCycleCount" INTEGER NOT NULL DEFAULT 0,
    "nextDueDate" TIMESTAMP(3),
    "lastBilledAt" TIMESTAMP(3),
    "createdAt" TIMESTAMP(3) NOT NULL DEFAULT CURRENT_TIMESTAMP,
    "updatedAt" TIMESTAMP(3) NOT NULL,

    CONSTRAINT "SarvamTelephonyConnectionBilling_pkey" PRIMARY KEY ("id")
);

-- CreateIndex
CREATE INDEX "SarvamTelephonyConnectionBilling_isActive_nextDueDate_idx" ON "SarvamTelephonyConnectionBilling"("isActive", "nextDueDate");

-- CreateIndex
CREATE INDEX "SarvamTelephonyConnectionBilling_tenantId_idx" ON "SarvamTelephonyConnectionBilling"("tenantId");

-- CreateIndex
CREATE UNIQUE INDEX "SarvamTelephonyConnectionBilling_tenantId_connectionId_agen_key" ON "SarvamTelephonyConnectionBilling"("tenantId", "connectionId", "agentPhoneNumber");

-- AddForeignKey
ALTER TABLE "SarvamTelephonyConnectionBilling" ADD CONSTRAINT "SarvamTelephonyConnectionBilling_tenantId_fkey" FOREIGN KEY ("tenantId") REFERENCES "Tenant"("id") ON DELETE CASCADE ON UPDATE CASCADE;
