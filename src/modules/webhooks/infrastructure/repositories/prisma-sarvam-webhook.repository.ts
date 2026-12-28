import prisma from "../../../../shared/config/database/prisma";
import { Prisma, type PrismaClient, type CallStatus, type LeadStatus, type BatchStatus, type CampaignStatus, type LeadStopReason, type ReviewStatus, type VoiceProvider } from "@prisma/client";
import type {
  ISarvamWebhookRepository,
  AggregateCallCandidate,
  CampaignGoalSnapshot,
  CreateAggregateCallData,
  UpdateAggregateCallData,
} from "../../application/interfaces/sarvam-webhook-repository.interface";
import { activeCampaignGuard } from "../../../campaigns/infrastructure/queries/campaign-lifecycle-guard";
import { decideCampaignStatusFromBatches } from "../../../campaigns/domain/rules/campaign-lifecycle.rules";

const aggregateCallSelect = {
  id: true,
  tenantId: true,
  campaignId: true,
  leadId: true,
  batchId: true,
  provider: true,
  status: true,
  sarvamAttemptId: true,
  sarvamInteractionId: true,
  sarvamUserIdentifier: true,
  duration: true,
  recording: true,
  transcript: true,
  transcriptMessages: true,
  callHistory: true,
  extractionResult: true,
  startedAt: true,
  endedAt: true,
  createdAt: true,
  agentNumber: true,
  cost: true,
  platformCost: true,
  billableSeconds: true,
  planVersionId: true,
  appliedRate: true,
  appliedMinSec: true,
  appliedIncrementSec: true,
  chargedAmount: true,
  goalPassed: true,
  reviewStatus: true,
};

type DbCallRow = {
  id: string;
  tenantId: string;
  campaignId: string | null;
  leadId: string;
  batchId: string | null;
  provider: any;
  status: CallStatus;
  sarvamAttemptId: string | null;
  sarvamInteractionId: string | null;
  sarvamUserIdentifier: string | null;
  duration: number | null;
  recording: string | null;
  transcript: string | null;
  transcriptMessages: unknown;
  callHistory: unknown;
  extractionResult: unknown;
  startedAt: Date | null;
  endedAt: Date | null;
  createdAt: Date;
  agentNumber: string | null;
  cost: number | null;
  platformCost: number | null;
  billableSeconds: number | null;
  planVersionId: string | null;
  appliedRate: number | null;
  appliedMinSec: number | null;
  appliedIncrementSec: number | null;
  chargedAmount: number | null;
  goalPassed: boolean;
  reviewStatus: ReviewStatus | null;
};

export class PrismaSarvamWebhookRepository implements ISarvamWebhookRepository {
  constructor(
    private readonly client: PrismaClient | Prisma.TransactionClient = prisma,
  ) {}

  async executeInAdvisoryLock<T>(
    lockKey: string,
    operation: (txRepo: ISarvamWebhookRepository) => Promise<T>,
  ): Promise<T> {
    if ("$transaction" in this.client) {
      return (this.client as PrismaClient).$transaction(async (tx) => {
        await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
        const txRepo = new PrismaSarvamWebhookRepository(tx);
        return operation(txRepo);
      });
    } else {
      await (this.client as Prisma.TransactionClient).$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${lockKey}))`;
      return operation(this);
    }
  }

  getTransactionClient(): Prisma.TransactionClient | undefined {
    return "$transaction" in this.client
      ? undefined
      : (this.client as Prisma.TransactionClient);
  }

  async findAggregateCall(
    leadId: string,
    batchId: string,
  ): Promise<AggregateCallCandidate | null> {
    const call = await this.client.call.findFirst({
      where: {
        leadId,
        batchId,
        provider: "SARVAM",
      },
      orderBy: { createdAt: "desc" },
      select: aggregateCallSelect,
    });

    return call ? this.toCandidate(call as DbCallRow) : null;
  }

  async findCallBySarvamAttemptId(
    attemptId: string,
  ): Promise<AggregateCallCandidate | null> {
    const call = await this.client.call.findFirst({
      where: { sarvamAttemptId: attemptId },
      select: aggregateCallSelect,
    });

    return call ? this.toCandidate(call as DbCallRow) : null;
  }

  async findSarvamCallsForLeadBatch(
    leadId: string,
    batchId: string,
  ): Promise<AggregateCallCandidate[]> {
    const calls = await this.client.call.findMany({
      where: {
        leadId,
        batchId,
        provider: "SARVAM",
      },
      orderBy: { createdAt: "asc" },
      select: aggregateCallSelect,
    });

    return calls.map((c) => this.toCandidate(c as DbCallRow));
  }

  async createAggregateCall(
    data: CreateAggregateCallData,
  ): Promise<AggregateCallCandidate> {
    const call = await this.client.call.create({
      data: {
        tenantId: data.tenantId,
        campaignId: data.campaignId,
        batchId: data.batchId,
        leadId: data.leadId,
        sarvamAgentId: data.sarvamAgentId,
        provider: data.provider,
        status: data.status,
        type: "OUTBOUND",
        source: "CAMPAIGN",
        sarvamAttemptId: data.sarvamAttemptId,
        sarvamInteractionId: data.sarvamInteractionId ?? null,
        sarvamUserIdentifier: data.sarvamUserIdentifier,
        callHistory: data.callHistory as any,
        agentNumber: data.agentNumber ?? null,
        duration: data.duration ?? null,
        startedAt: data.startedAt ?? null,
        endedAt: data.endedAt ?? null,
        transcript: data.transcript ?? null,
        transcriptMessages: (data.transcriptMessages as any) ?? null,
        extractionResult: (data.extractionResult as any) ?? null,
        cost: data.cost ?? null,
        platformCost: data.platformCost ?? null,
        billableSeconds: data.billableSeconds ?? null,
        planVersionId: data.planVersionId ?? null,
        appliedRate: data.appliedRate ?? null,
        appliedMinSec: data.appliedMinSec ?? null,
        appliedIncrementSec: data.appliedIncrementSec ?? null,
        chargedAmount: data.chargedAmount ?? null,
        goalPassed: data.goalPassed ?? false,
        reviewStatus: data.reviewStatus ?? null,
      },
      select: aggregateCallSelect,
    });

    return this.toCandidate(call as DbCallRow);
  }

  async updateAggregateCall(
    callId: string,
    data: UpdateAggregateCallData,
  ): Promise<void> {
    await this.client.call.update({
      where: { id: callId },
      data: {
        status: data.status,
        sarvamAttemptId: data.sarvamAttemptId,
        sarvamInteractionId: data.sarvamInteractionId ?? undefined,
        sarvamUserIdentifier: data.sarvamUserIdentifier,
        callHistory: data.callHistory as any,
        ...(data.agentNumber !== undefined
          ? { agentNumber: data.agentNumber }
          : {}),
        ...(data.duration !== undefined && data.duration !== null
          ? { duration: data.duration }
          : {}),
        ...(data.startedAt ? { startedAt: data.startedAt } : {}),
        ...(data.endedAt ? { endedAt: data.endedAt } : {}),
        ...(data.transcript ? { transcript: data.transcript } : {}),
        ...(data.transcriptMessages
          ? { transcriptMessages: data.transcriptMessages as any }
          : {}),
        ...(data.extractionResult
          ? { extractionResult: data.extractionResult as any }
          : {}),
        ...(data.cost !== undefined ? { cost: data.cost } : {}),
        ...(data.platformCost !== undefined ? { platformCost: data.platformCost } : {}),
        ...(data.billableSeconds !== undefined ? { billableSeconds: data.billableSeconds } : {}),
        ...(data.planVersionId !== undefined ? { planVersionId: data.planVersionId } : {}),
        ...(data.appliedRate !== undefined ? { appliedRate: data.appliedRate } : {}),
        ...(data.appliedMinSec !== undefined ? { appliedMinSec: data.appliedMinSec } : {}),
        ...(data.appliedIncrementSec !== undefined ? { appliedIncrementSec: data.appliedIncrementSec } : {}),
        ...(data.chargedAmount !== undefined ? { chargedAmount: data.chargedAmount } : {}),
        ...(data.goalPassed !== undefined ? { goalPassed: data.goalPassed } : {}),
      },
    });
  }

  async markCallPendingReviewIfUnset(
    tenantId: string,
    callId: string,
  ): Promise<boolean> {
    const result = await this.client.call.updateMany({
      where: {
        id: callId,
        tenantId,
        isDeleted: false,
        reviewStatus: null,
      },
      data: {
        reviewStatus: "PENDING",
      },
    });
    return result.count > 0;
  }

  async updateLeadStatus(leadId: string, status: LeadStatus): Promise<void> {
    await this.client.lead.update({
      where: { id: leadId },
      data: { status },
    });
  }

  async findSarvamAgentForTenant(
    agentId: string,
    tenantId: string,
  ): Promise<{ id: string; outputVariables: unknown } | null> {
    return this.client.sarvamAgent.findFirst({
      where: {
        id: agentId,
        apiKey: {
          tenantId,
        },
      },
      select: {
        id: true,
        outputVariables: true,
      },
    });
  }

  async getCallAnalysis(
    callId: string,
  ): Promise<{ id: string; outputVariables: unknown } | null> {
    return this.client.callAnalysis.findUnique({
      where: { callId },
      select: {
        id: true,
        outputVariables: true,
      },
    });
  }

  async upsertCallAnalysisOutputVariables(
    callId: string,
    tenantId: string,
    outputVariables: Array<{ key: string; value: unknown }>,
  ): Promise<void> {
    await this.client.callAnalysis.upsert({
      where: { callId },
      create: {
        callId,
        tenantId,
        outputVariables: outputVariables as Prisma.InputJsonValue,
      },
      update: {
        outputVariables: outputVariables as Prisma.InputJsonValue,
      },
    });
  }

  async findCampaignGoals(campaignId: string): Promise<CampaignGoalSnapshot[]> {
    return this.client.campaignGoal.findMany({
      where: { campaignId },
      select: {
        id: true,
        campaignId: true,
        outputVariableName: true,
        expectedValue: true,
        displayName: true,
      },
    });
  }

  async upsertCallGoalResults(
    callId: string,
    matchedGoals: Array<{ campaignGoalId: string; attemptId: string }>,
  ): Promise<void> {
    for (const match of matchedGoals) {
      await this.client.callGoalResult.upsert({
        where: {
          callId_campaignGoalId: {
            callId,
            campaignGoalId: match.campaignGoalId,
          },
        },
        create: {
          callId,
          campaignGoalId: match.campaignGoalId,
          attemptId: match.attemptId,
        },
        update: {
          attemptId: match.attemptId,
        },
      });
    }
  }

  async markCallGoalPassed(callId: string): Promise<void> {
    await this.client.call.update({
      where: { id: callId },
      data: { goalPassed: true },
    });
  }

  async countActiveLeadsInBatch(batchId: string): Promise<number> {
    return this.client.lead.count({
      where: {
        batchId,
        status: { in: ["PENDING", "CALLING"] },
      },
    });
  }

  async countActiveCallsInBatch(batchId: string): Promise<number> {
    return this.client.call.count({
      where: {
        batchId,
        status: { in: ["SCHEDULED", "CALLING", "PENDING"] },
        isDeleted: false,
      },
    });
  }

  async getBatchWithRetryConfig(
    batchId: string,
  ): Promise<{
    id: string;
    status: BatchStatus;
    retryConfig: unknown;
    campaignId: string;
    campaign?: {
      status: CampaignStatus;
      endTimestamp: Date | null;
    } | null;
  } | null> {
    const batch = await this.client.leadBatch.findUnique({
      where: { id: batchId },
      select: {
        id: true,
        status: true,
        retryConfig: true,
        campaignId: true,
        campaign: {
          select: {
            status: true,
            endTimestamp: true,
          },
        },
      },
    });
    return batch;
  }

  async markPendingLeadsAsStopped(
    batchId: string,
    reason: LeadStopReason = "MANUAL",
  ): Promise<number> {
    const result = await this.client.lead.updateMany({
      where: { batchId, status: "PENDING" },
      data: { status: "STOPPED", stoppedReason: reason },
    });
    return result.count;
  }

  async countStoppedLeadsInBatch(batchId: string): Promise<number> {
    return this.client.lead.count({
      where: {
        batchId,
        status: "STOPPED",
      },
    });
  }

  async getCallsInBatch(
    batchId: string,
  ): Promise<
    Array<{
      id: string;
      leadId: string;
      provider: VoiceProvider | null;
      status: CallStatus;
      sarvamAttemptId: string | null;
      callHistory: unknown;
      startedAt: Date | null;
      createdAt: Date;
    }>
  > {
    const calls = await this.client.call.findMany({
      where: {
        batchId,
        isDeleted: false,
      },
      select: {
        id: true,
        leadId: true,
        provider: true,
        status: true,
        sarvamAttemptId: true,
        callHistory: true,
        startedAt: true,
        createdAt: true,
      },
    });
    return calls;
  }

  async updateBatchStatus(
    batchId: string,
    status: BatchStatus,
    completedAt?: Date,
  ): Promise<void> {
    await this.client.leadBatch.update({
      where: { id: batchId },
      data: {
        status,
        ...(completedAt !== undefined ? { completedAt } : {}),
      },
    });
  }

  async getAllBatchStatuses(campaignId: string): Promise<BatchStatus[]> {
    const batches = await this.client.leadBatch.findMany({
      where: { campaignId, isDeleted: false },
      select: { status: true },
    });
    return batches.map((b) => b.status);
  }

  async updateCampaignStatus(
    campaignId: string,
    status: CampaignStatus,
    completedAt?: Date,
  ): Promise<void> {
    const existing = await this.client.campaign.findUnique({
      where: { id: campaignId },
      select: { startedAt: true },
    });
    await this.client.campaign.update({
      where: { id: campaignId },
      data: {
        status,
        ...(status === "RUNNING" && !existing?.startedAt ? { startedAt: new Date() } : {}),
        ...(completedAt !== undefined ? { completedAt } : {}),
      },
    });
  }

  async markCampaignRunningIfActive(campaignId: string): Promise<boolean> {
    // Atomic start: a webhook that read DRAFT/SCHEDULED before enforcement
    // finalized the campaign must not reopen it. RUNNING is intentionally
    // excluded because starting is a no-op for an already running campaign and
    // we must not overwrite its original startedAt.
    const result = await this.client.campaign.updateMany({
      where: {
        id: campaignId,
        status: { in: ["DRAFT", "SCHEDULED"] },
      },
      data: { status: "RUNNING", startedAt: new Date() },
    });
    return result.count > 0;
  }

  async settleCampaignIfActive(
    campaignId: string,
    status: "COMPLETED" | "FAILED",
    completedAt: Date,
  ): Promise<boolean> {
    const result = await this.client.campaign.updateMany({
      where: {
        id: campaignId,
        ...activeCampaignGuard(),
      },
      data: { status, completedAt },
    });
    return result.count > 0;
  }

  async recalculateCampaignStats(campaignId: string): Promise<void> {
    const statuses = await this.getAllBatchStatuses(campaignId);
    const decision = decideCampaignStatusFromBatches(statuses);

    if (decision.action === "settle") {
      await this.settleCampaignIfActive(
        campaignId,
        decision.status,
        new Date(),
      );
    }
  }

  private toCandidate(row: DbCallRow): AggregateCallCandidate {
    return {
      id: row.id,
      tenantId: row.tenantId,
      campaignId: row.campaignId,
      leadId: row.leadId,
      batchId: row.batchId,
      provider: row.provider,
      status: row.status,
      sarvamAttemptId: row.sarvamAttemptId,
      sarvamInteractionId: row.sarvamInteractionId,
      sarvamUserIdentifier: row.sarvamUserIdentifier,
      duration: row.duration,
      recording: row.recording,
      transcript: row.transcript,
      transcriptMessages: row.transcriptMessages,
      callHistory: row.callHistory,
      extractionResult: row.extractionResult,
      startedAt: row.startedAt,
      endedAt: row.endedAt,
      createdAt: row.createdAt,
      agentNumber: row.agentNumber,
      cost: row.cost,
      platformCost: row.platformCost,
      billableSeconds: row.billableSeconds,
      planVersionId: row.planVersionId,
      appliedRate: row.appliedRate,
      appliedMinSec: row.appliedMinSec,
      appliedIncrementSec: row.appliedIncrementSec,
      chargedAmount: row.chargedAmount,
      goalPassed: row.goalPassed,
      reviewStatus: row.reviewStatus,
    };
  }
}

