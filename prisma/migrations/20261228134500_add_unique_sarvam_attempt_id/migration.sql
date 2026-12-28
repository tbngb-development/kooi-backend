-- DropIndex
DROP INDEX "Call_sarvamAttemptId_idx";

-- CreateIndex
CREATE UNIQUE INDEX "Call_sarvamAttemptId_key" ON "Call"("sarvamAttemptId");
