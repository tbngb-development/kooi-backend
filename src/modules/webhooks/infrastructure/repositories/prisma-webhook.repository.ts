import prisma from "../../../../shared/config/database/prisma";
import type {
  WebhookRepository,
  ResolvedCallContext,
  AgentDispositionMap,
} from "../../application/interfaces/webhook-repository.interface";
import type {
  CallStatus,
  BatchStatus,
  LeadStatus,
  CampaignStatus,
  LeadStopReason,
  CallType,
  CallSource,
  VoiceProvider,
} from "@prisma/client";

import type {
  CallHistoryItem,
  RetryConfig,
} from "../../../../shared/types/bolna.types";
import { activeCampaignGuard } from "../../../campaigns/infrastructure/queries/campaign-lifecycle-guard";
import { isBolnaFirstTimeReviewEligible } from "../../../calls/domain/rules/call-review.rules";

const callSelectFields = {
  id: true,
  provider: true,
  bolnaCallId: true,
  sarvamAttemptId: true,
  sarvamInteractionId: true,
  sarvamUserIdentifier: true,
  tenantId: true,
  campaignId: true,
  assistantId: true,
  leadId: true,
  batchId: true,
  type: true,
  source: true,
  status: true,
  agentNumber: true,
  duration: true,
  cost: true,
  recording: true,
  transcript: true,
  summary: true,
  callHistory: true,
  endedAt: true,
  updatedAt: true,
  batch: {
    select: {
      retryConfig: true,
      scheduledAt: true,
    },
  },
  campaign: {
    select: {
      defaultRetryConfig: true,
    },
  },
} as const;

export class PrismaWebhookRepository implements WebhookRepository {
  private toResolvedContext(raw: {
    id: string;
    provider?: VoiceProvider | null;
    bolnaCallId: string | null;
    sarvamAttemptId?: string | null;
    sarvamInteractionId?: string | null;
    sarvamUserIdentifier?: string | null;
    tenantId: string;
    campaignId: string | null;
    assistantId?: string | null;
    leadId: string;
    batchId: string | null;
    type?: CallType;
    source?: CallSource;
    status: CallStatus;
    agentNumber?: string | null;
    duration: number | null;
    cost: number | null;
    recording: string | null;
    transcript: string | null;
    summary: string | null;
    callHistory: unknown;
    endedAt?: Date | null;
    updatedAt: Date;
    batch?: {
      retryConfig: unknown;
      scheduledAt?: Date | null;
    } | null;
    campaign?: {
      defaultRetryConfig: unknown;
    } | null;
  }): ResolvedCallContext {
    return {
      ...raw,
      provider: raw.provider ?? "BOLNA",
      sarvamAttemptId: raw.sarvamAttemptId ?? null,
      sarvamInteractionId: raw.sarvamInteractionId ?? null,
      sarvamUserIdentifier: raw.sarvamUserIdentifier ?? null,
      callHistory: (raw.callHistory as CallHistoryItem[]) ?? [],
      retryConfig: (raw.batch?.retryConfig as RetryConfig | null) ?? null,
      campaignDefaultRetryConfig:
        (raw.campaign?.defaultRetryConfig as RetryConfig | null) ?? null,
    };
  }

  async findCallByBolnaCallId(
    bolnaCallId: string,
  ): Promise<ResolvedCallContext | null> {
    const call = await prisma.call.findUnique({
      where: { bolnaCallId },
      select: callSelectFields,
    });
    if (!call) return null;
    return this.toResolvedContext(call);
  }

  async findBatchIdByBolnaBatchId(bolnaBatchId: string) {
    return prisma.leadBatch.findUnique({
      where: { bolnaBatchId },
      select: {
        id: true,
        campaignId: true,
        tenantId: true,
        status: true,
        scheduledAt: true,
      },
    });
  }

  async findBatchStatusById(batchId: string): Promise<BatchStatus | null> {
    const batch = await prisma.leadBatch.findUnique({
      where: { id: batchId },
      select: { status: true },
    });
    return batch?.status ?? null;
  }

  async findLeadByPhoneAndBatch(phone: string, batchId: string) {
    return prisma.lead.findFirst({
      where: { phone, batchId },
      select: { id: true, phone: true },
    });
  }

  async findLeadByPhoneAndCampaign(phone: string, campaignId: string) {
    return prisma.lead.findFirst({
      where: { phone, campaignId },
      select: { id: true, phone: true },
    });
  }

  async findCallByLeadAndBatch(
    leadId: string,
    batchId: string,
  ): Promise<ResolvedCallContext | null> {
    const call = await prisma.call.findFirst({
      where: { leadId, batchId },
      orderBy: { createdAt: "desc" },
      select: callSelectFields,
    });
    if (!call) return null;
    return this.toResolvedContext(call);
  }

  async createCall(data: {
    provider?: VoiceProvider | null;
    bolnaCallId: string;
    tenantId: string;
    campaignId?: string | null;
    assistantId?: string | null;
    leadId: string;
    batchId?: string | null;
    type?: CallType;
    source?: CallSource;
    status: CallStatus;
    startedAt: Date;
    agentNumber?: string | null;
  }): Promise<ResolvedCallContext> {
    const call = await prisma.call.create({
      data: {
        provider: data.provider ?? "BOLNA",
        bolnaCallId: data.bolnaCallId,
        tenantId: data.tenantId,
        campaignId: data.campaignId ?? null,
        assistantId: data.assistantId ?? null,
        leadId: data.leadId,
        batchId: data.batchId ?? null,
        type: data.type ?? "OUTBOUND",
        source: data.source ?? "CAMPAIGN",
        status: data.status,
        startedAt: data.startedAt,
        agentNumber: data.agentNumber ?? null,
      },
      select: callSelectFields,
    });
    return this.toResolvedContext(call);
  }

  async updateCallStatusAndHistory(
    callId: string,
    bolnaCallId: string,
    status: CallStatus,
    callHistory: unknown[],
    agentNumber?: string | null,
  ): Promise<ResolvedCallContext> {
    const call = await prisma.call.update({
      where: { id: callId },
      data: {
        bolnaCallId,
        status,
        callHistory: callHistory as any,
        ...(agentNumber ? { agentNumber } : {}),
      },
      select: callSelectFields,
    });
    return this.toResolvedContext(call);
  }

  async updateCallTerminalState(
    callId: string,
    data: {
      status: string;
      agentNumber?: string | null;
      summary?: string | null;
      transcript?: string | null;
      transcriptMessages?: unknown;
      duration?: number | null;
      recording?: string | null;
      cost?: number | null;
      extracted_data?: unknown;
      callHistory?: unknown[] | null;
      endedAt?: Date;
    },
  ): Promise<void> {
    await prisma.call.update({
      where: { id: callId },
      data: {
        status: data.status as CallStatus,
        ...(data.agentNumber ? { agentNumber: data.agentNumber } : {}),
        summary: data.summary,
        transcript: data.transcript,
        transcriptMessages: data.transcriptMessages as any,
        duration: data.duration,
        recording: data.recording,
        cost: data.cost,
        extractionResult: data.extracted_data as any,
        ...(data.callHistory !== undefined && {
          callHistory: data.callHistory as any,
        }),
        endedAt: data.endedAt,
      },
    });
  }

  async completeCallAndMaybeQueueReview(
    tenantId: string,
    callId: string,
    data: {
      status: CallStatus;
      agentNumber?: string | null;
      summary?: string | null;
      transcript?: string | null;
      transcriptMessages?: unknown | null;
      duration?: number | null;
      recording?: string | null;
      cost?: number | null;
      extracted_data?: Record<string, any> | null;
      callHistory?: unknown[] | null;
      endedAt?: Date;
    },
  ): Promise<{ queuedForReview: boolean }> {
    return prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<
        Array<{
          status: CallStatus;
          duration: number | null;
          source: CallSource;
          campaignId: string | null;
          reviewStatus: "PENDING" | "ASSIGNED" | "REVIEWED" | "RE_REVIEW" | null;
          endedAt: Date | null;
        }>
      >`
        SELECT status, duration, source, "campaignId", "reviewStatus", "endedAt"
        FROM "Call"
        WHERE id = ${callId}
          AND "tenantId" = ${tenantId}
          AND "isDeleted" = false
        FOR UPDATE
      `;

      const prev = locked[0];
      if (!prev) {
        return { queuedForReview: false };
      }

      const effectiveDuration = data.duration ?? prev.duration;
      const shouldQueueReview = isBolnaFirstTimeReviewEligible({
        source: prev.source,
        campaignId: prev.campaignId,
        prevStatus: prev.status,
        prevDuration: prev.duration,
        prevReviewStatus: prev.reviewStatus,
        nextStatus: data.status,
        nextDuration: effectiveDuration,
      });

      await tx.call.update({
        where: { id: callId },
        data: {
          status: data.status as CallStatus,
          ...(data.agentNumber ? { agentNumber: data.agentNumber } : {}),
          summary: data.summary,
          transcript: data.transcript,
          transcriptMessages: data.transcriptMessages as any,
          duration: effectiveDuration,
          recording: data.recording,
          cost: data.cost,
          extractionResult: data.extracted_data as any,
          ...(data.callHistory !== undefined && {
            callHistory: data.callHistory as any,
          }),
          endedAt: prev.endedAt ?? data.endedAt ?? new Date(),
        },
      });

      if (shouldQueueReview) {
        const queued = await tx.call.updateMany({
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
        return { queuedForReview: queued.count > 0 };
      }

      return { queuedForReview: false };
    });
  }

  async updateLeadStatus(
    leadId: string,
    status: LeadStatus,
  ): Promise<void> {
    await prisma.lead.update({
      where: { id: leadId },
      data: {
        status,
      },
    });
  }

  async updateBatchStatus(
    batchId: string,
    status: BatchStatus,
    completedAt?: Date,
  ): Promise<void> {
    // Resilient fallback: uses updateMany to prevent throwing P2025 errors in production
    await prisma.leadBatch.updateMany({
      where: { id: batchId },
      data: {
        status,
        ...(completedAt && { completedAt }),
      },
    });
  }

  async stopBatchCallsAndLeads(
    batchId: string,
    reason: LeadStopReason,
  ): Promise<{ stoppedCalls: number; stoppedLeads: number }> {
    return prisma.$transaction(async (tx) => {
      // 1. Find all in-flight or scheduled retry calls belonging to this batch
      const activeCalls = await tx.call.findMany({
        where: {
          batchId,
          status: { in: ["SCHEDULED", "CALLING", "PENDING"] },
        },
        select: { id: true, leadId: true },
      });

      const callIds = activeCalls.map((c) => c.id);
      const scheduledOrActiveLeadIds = activeCalls.map((c) => c.leadId);

      // 2. Transition matching calls to STOPPED
      let stoppedCalls = 0;
      if (callIds.length > 0) {
        const callUpdate = await tx.call.updateMany({
          where: { id: { in: callIds } },
          data: {
            status: "STOPPED",
            endedAt: new Date(),
          },
        });
        stoppedCalls = callUpdate.count;
      }

      // 3. Transition uncalled leads (PENDING / CALLING) and leads with stopped retry calls to STOPPED
      const leadUpdate = await tx.lead.updateMany({
        where: {
          batchId,
          OR: [
            { status: { in: ["PENDING", "CALLING"] } },
            ...(scheduledOrActiveLeadIds.length > 0
              ? [{ id: { in: scheduledOrActiveLeadIds } }]
              : []),
          ],
        },
        data: {
          status: "STOPPED",
          stoppedReason: reason,
        },
      });

      return {
        stoppedCalls,
        stoppedLeads: leadUpdate.count,
      };
    });
  }

  async updateCampaignStatus(
    campaignId: string,
    status: CampaignStatus,
    timestamp?: Date,
  ): Promise<void> {
    // Resilient fallback: uses updateMany to prevent throwing P2025 errors in production
    await prisma.campaign.updateMany({
      where: { id: campaignId },
      data: {
        status,
        ...(status === "RUNNING" && timestamp && { startedAt: timestamp }),
        ...(status === "COMPLETED" && timestamp && { completedAt: timestamp }),
        ...(status === "FAILED" && timestamp && { completedAt: timestamp }),
      },
    });
  }

  async markCampaignRunningIfActive(
    campaignId: string,
    startedAt?: Date,
  ): Promise<boolean> {
    // Atomic guard: enforcement may have finalized the campaign between the
    // webhook being accepted and this write. A plain read-then-update would
    // still resurrect a COMPLETED/FAILED campaign, so filter on status in the
    // same UPDATE statement.
    const result = await prisma.campaign.updateMany({
      where: {
        id: campaignId,
        status: { in: ["DRAFT", "SCHEDULED", "RUNNING"] },
      },
      data: {
        status: "RUNNING",
        ...(startedAt && { startedAt }),
      },
    });
    return result.count > 0;
  }

  async settleCampaignIfActive(
    campaignId: string,
    status: "COMPLETED" | "FAILED",
    completedAt: Date,
  ): Promise<boolean> {
    const result = await prisma.campaign.updateMany({
      where: {
        id: campaignId,
        ...activeCampaignGuard(),
      },
      data: { status, completedAt },
    });
    return result.count > 0;
  }

  async incrementTerminalStats(
    campaignId: string,
    batchId: string | null,
    status: "COMPLETED" | "NO_ANSWER" | "BUSY" | "FAILED",
  ): Promise<void> {
    const updateData = {
      calledLeads: { increment: 1 },
      ...(status === "COMPLETED" && { completedLeads: { increment: 1 } }),
      ...(status === "FAILED" && { failedLeads: { increment: 1 } }),
    };

    await prisma.campaign.updateMany({
      where: { id: campaignId },
      data: updateData,
    });

    if (batchId) {
      await prisma.leadBatch.updateMany({
        where: { id: batchId },
        data: updateData,
      });
    }
  }

  async updateCallCostBreakdown(
    callId: string,
    data: {
      platformCost: number;
      billableSeconds: number;
      planVersionId: string;
      appliedRate: number;
      appliedMinSec: number;
      appliedIncrementSec: number;
      chargedAmount: number;
    },
  ): Promise<void> {
    await prisma.call.update({
      where: { id: callId },
      data: {
        platformCost: data.platformCost,
        billableSeconds: data.billableSeconds,
        planVersionId: data.planVersionId,
        appliedRate: data.appliedRate,
        appliedMinSec: data.appliedMinSec,
        appliedIncrementSec: data.appliedIncrementSec,
        chargedAmount: data.chargedAmount,
      },
    });
  }

  async countActiveLeadsInBatch(batchId: string): Promise<number> {
    return prisma.lead.count({
      where: {
        batchId,
        status: { in: ["PENDING", "CALLING"] },
      },
    });
  }

  async countActiveCallsInBatch(batchId: string): Promise<number> {
    return prisma.call.count({
      where: {
        batchId,
        status: { in: ["SCHEDULED", "CALLING", "PENDING"] },
        isDeleted: false,
      },
    });
  }

  async hasPendingRetriesInBatch(batchId: string): Promise<boolean> {
    const batch = await prisma.leadBatch.findUnique({
      where: { id: batchId },
      select: { retryConfig: true },
    });
    const config = (batch?.retryConfig as unknown as RetryConfig) ?? null;
    if (!config?.enabled || !config?.max_retries || config.max_retries <= 0) {
      return false;
    }

    const retryStatuses: string[] = config.retry_on_statuses ?? [
      "no-answer",
      "busy",
      "failed",
    ];
    const leadStatusesToCheck: LeadStatus[] = [];
    if (retryStatuses.includes("busy")) leadStatusesToCheck.push("BUSY");
    if (retryStatuses.includes("no-answer") || retryStatuses.includes("no_answer")) {
      leadStatusesToCheck.push("NO_ANSWER");
    }
    if (retryStatuses.includes("failed")) leadStatusesToCheck.push("FAILED");

    if (leadStatusesToCheck.length === 0) return false;

    const candidateLeads = await prisma.lead.findMany({
      where: {
        batchId,
        status: { in: leadStatusesToCheck },
      },
      select: {
        id: true,
        _count: { select: { calls: true } },
      },
    });

    const maxAttempts = 1 + config.max_retries;
    return candidateLeads.some((l) => l._count.calls < maxAttempts);
  }

  async countActiveLeadsInCampaignLegacy(campaignId: string): Promise<number> {
    return prisma.lead.count({
      where: {
        campaignId,
        status: { in: ["PENDING", "CALLING"] },
      },
    });
  }

  async countActiveCallsInCampaignLegacy(campaignId: string): Promise<number> {
    return prisma.call.count({
      where: {
        campaignId,
        batchId: null,
        status: { in: ["SCHEDULED", "CALLING", "PENDING"] },
        isDeleted: false,
      },
    });
  }

  async getAllBatchStatuses(campaignId: string): Promise<BatchStatus[]> {
    const batches = await prisma.leadBatch.findMany({
      where: { campaignId },
      select: { status: true },
    });
    return batches.map((b) => b.status);
  }

  async getAgentDispositionsForCall(
    callId: string,
  ): Promise<AgentDispositionMap> {
    const call = await prisma.call.findUnique({
      where: { id: callId },
      select: {
        campaign: {
          select: {
            assistant: {
              select: {
                platformAgent: {
                  select: {
                    id: true,
                    categories: {
                      select: {
                        category: {
                          select: {
                            dispositions: {
                              select: {
                                disposition: {
                                  select: {
                                    id: true,
                                    name: true,
                                    displayName: true,
                                    slug: true,
                                    isObjective: true,
                                    isSubjective: true,
                                    objectiveOptions: true,
                                  },
                                },
                              },
                            },
                          },
                        },
                      },
                    },
                  },
                },
              },
            },
          },
        },
      },
    });

    const platformAgent = call?.campaign?.assistant?.platformAgent;
    if (!platformAgent) {
      return { platformAgentId: null, dispositions: [] };
    }

    const dispositionMap = new Map<
      string,
      {
        id: string;
        name: string;
        displayName: string;
        slug: string;
        isObjective: boolean;
        isSubjective: boolean;
        objectiveOptions?: Array<{
          value: string;
          condition: string;
          sortOrder?: number;
          sub_options?: unknown[];
        }> | null;
      }
    >();
    for (const catRel of platformAgent.categories) {
      for (const dispRel of catRel.category.dispositions) {
        dispositionMap.set(dispRel.disposition.id, {
          ...dispRel.disposition,
          objectiveOptions: dispRel.disposition.objectiveOptions as any,
        });
      }
    }

    return {
      platformAgentId: platformAgent.id,
      dispositions: Array.from(dispositionMap.values()),
    };
  }
}
