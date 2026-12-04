-- AlterTable
ALTER TABLE "SarvamTelephonyConnectionBilling" ADD COLUMN     "consecutiveUnpaidCycles" INTEGER NOT NULL DEFAULT 0,
ADD COLUMN     "pausedAt" TIMESTAMP(3),
ADD COLUMN     "suspendedForNonPaymentAt" TIMESTAMP(3);
