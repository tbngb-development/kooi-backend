// modules/batches/infrastructure/repositories/prisma-batch.repository.ts

import prisma from "../../../../shared/config/database/prisma";
import { type RetryConfig } from "../../../../shared/types/bolna.types";
import type { SarvamCampaignRetryOverride } from "../../../sarvam-agents/domain/types/sarvam-agent.types";
import type {
  BatchDetailDTO,
  BatchStatsResult,
  CreateBatchData,
  CreateLeadData,
} from "../../application/dto/batch.dto";
import type {
  BatchRepository,
  ProcessingSarvamBatchRecord,
  BatchListItem,
  PendingLeadRow,
} from "../../application/interfaces/batch-repository.interface";
import type { LeadBatchEntityData } from "../../domain/entities/lead-batch.entity";
import {
  normalizeContactPhone,
  upsertContactsForLeads,
} from "../../../contacts/infrastructure/contact-sync.helper";
import {
  type BatchStatus,
  LeadStatus,
  type VoiceProvider,
  type LeadStopReason,
  type Prisma,
} from "@prisma/client";
import { getBatchExecutionMetricsMap } from "../../../campaigns/infrastructure/queries/lead-execution-metrics.query";
import { activeCampaignGuard } from "../../../campaigns/infrastructure/queries/campaign-lifecycle-guard";
import { decideCampaignStatusFromBatches } from "../../../campaigns/domain/rules/campaign-lifecycle.rules";

export class PrismaBatchRepository implements BatchRepository {
  private async getBatchMetricsMap(
    batchIds: string[],
    tenantId?: string,
  ): Promise<
    Map<
      string,
      {
        totalLeads: number;
        calledLeads: number;
        completedLeads: number;
        failedLeads: number;
        noAnswerCalls: number;
        scheduledCalls: number;
        failedCalls: number;
        busyCalls: number;
      }
    >
  > {
    return getBatchExecutionMetricsMap(prisma, batchIds, tenantId);
  }

  async list(
    tenantId: string,
    campaignId: string,
    isDeleted: boolean = false,
  ): Promise<BatchListItem[]> {
    const batches = await prisma.leadBatch.findMany({
      where: { campaignId, tenantId, isDeleted },
      orderBy: { createdAt: "desc" },
      include: {
        _count: { select: { leads: true, calls: true } },
      },
    });

    const batchIds = batches.map((b) => b.id);
    const metricsMap = await this.getBatchMetricsMap(batchIds, tenantId);

    return batches.map((batch) => {
      const counts = metricsMap.get(batch.id) ?? {
        totalLeads: 0,
        calledLeads: 0,
        completedLeads: 0,
        failedLeads: 0,
        noAnswerCalls: 0,
        scheduledCalls: 0,
        failedCalls: 0,
        busyCalls: 0,
      };
      return {
        ...this.toEntityData(batch, counts),
        noAnswerCalls: counts.noAnswerCalls,
        scheduledCalls: counts.scheduledCalls,
        failedCalls: counts.failedCalls,
        busyCalls: counts.busyCalls,
        _count: batch._count,
      };
    });
  }

  // Update the findById method inside the class to support explicit isDeleted
  async findById(
    tenantId: string,
    campaignId: string,
    batchId: string,
    options?: { isDeleted?: boolean },
  ): Promise<LeadBatchEntityData | null> {
    const batch = await prisma.leadBatch.findFirst({
      where: {
        id: batchId,
        campaignId,
        tenantId,
        isDeleted: options?.isDeleted ?? false,
      },
    });

    if (!batch) return null;

    const metricsMap = await this.getBatchMetricsMap([batch.id], tenantId);
    const counts = metricsMap.get(batch.id);

    return this.toEntityData(batch, counts);
  }

  async findByIdWithCounts(
    tenantId: string,
    campaignId: string,
    batchId: string,
  ): Promise<BatchListItem | null> {
    const batch = await prisma.leadBatch.findFirst({
      where: { id: batchId, campaignId, tenantId, isDeleted: false },
      include: {
        _count: { select: { leads: true, calls: true } },
      },
    });

    if (!batch) return null;

    const metricsMap = await this.getBatchMetricsMap([batch.id], tenantId);
    const counts = metricsMap.get(batch.id);

    return {
      ...this.toEntityData(batch, counts),
      noAnswerCalls: counts?.noAnswerCalls ?? 0,
      scheduledCalls: counts?.scheduledCalls ?? 0,
      failedCalls: counts?.failedCalls ?? 0,
      busyCalls: counts?.busyCalls ?? 0,
      _count: batch._count,
    };
  }

  async findByIdWithDetail(
    tenantId: string,
    campaignId: string,
    batchId: string,
  ): Promise<BatchDetailDTO | null> {
    const batch = await prisma.leadBatch.findFirst({
      where: { id: batchId, campaignId, tenantId, isDeleted: false },
      include: {
        campaign: { select: { id: true, name: true } },
        _count: { select: { leads: true, calls: true } },
      },
    });

    if (!batch) return null;

    // Parallel aggregations for status breakdowns, costs, and durations
    const [leadStats, callStats, callAgg, completedDurationAgg, metricsMap] =
      await Promise.all([
        prisma.lead.groupBy({
          by: ["status"],
          where: { batchId, tenantId, isDeleted: false },
          _count: true,
        }),
        prisma.call.groupBy({
          by: ["status"],
          where: { batchId, tenantId, isDeleted: false },
          _count: true,
        }),
        prisma.call.aggregate({
          where: { batchId, tenantId, isDeleted: false },
          _sum: { chargedAmount: true, duration: true },
          _count: true,
        }),
        prisma.call.aggregate({
          where: {
            batchId,
            tenantId,
            status: "COMPLETED",
            duration: { not: null },
            isDeleted: false,
          },
          _avg: { duration: true },
        }),
        this.getBatchMetricsMap([batch.id], tenantId),
      ]);

    const leadCountsByStatus: Record<string, number> = {};
    for (const stat of leadStats) {
      leadCountsByStatus[stat.status] = stat._count;
    }

    const callCountsByStatus: Record<string, number> = {};
    for (const stat of callStats) {
      callCountsByStatus[stat.status] = stat._count;
    }

    const batchMetrics = metricsMap.get(batch.id) ?? {
      totalLeads: 0,
      calledLeads: 0,
      completedLeads: 0,
      failedLeads: 0,
      noAnswerCalls: 0,
      scheduledCalls: 0,
      failedCalls: 0,
      busyCalls: 0,
    };
    const totalLeads = batchMetrics.totalLeads;
    const calledLeads = batchMetrics.calledLeads;
    const completedLeads = batchMetrics.completedLeads;
    const failedLeads = batchMetrics.failedLeads;

    const totalCalls = callAgg._count ?? 0;
    const totalCostPaisa = callAgg._sum.chargedAmount ?? 0;
    const avgCostPaisa =
      totalCalls > 0 ? Math.round(totalCostPaisa / totalCalls) : 0;
    const totalDurationSec = callAgg._sum.duration ?? 0;
    const avgDurationSec = Math.round(completedDurationAgg._avg.duration ?? 0);

    let executionDurationSec: number | null = null;
    if (batch.startedAt && batch.completedAt) {
      executionDurationSec = Math.max(
        0,
        Math.floor(
          (batch.completedAt.getTime() - batch.startedAt.getTime()) / 1000,
        ),
      );
    } else if (batch.startedAt && batch.status === "RUNNING") {
      executionDurationSec = Math.max(
        0,
        Math.floor((Date.now() - batch.startedAt.getTime()) / 1000),
      );
    }

    return {
      ...this.toEntityData(batch, {
        totalLeads,
        calledLeads,
        completedLeads,
        failedLeads,
      }),
      campaign: batch.campaign,
      leadCountsByStatus,
      callCountsByStatus,
      metrics: {
        totalCalls,
        totalCostPaisa,
        avgCostPaisa,
        totalDurationSec,
        avgDurationSec,
        executionDurationSec,
      },
      _count: batch._count,
    };
  }

  async create(data: CreateBatchData): Promise<LeadBatchEntityData> {
    const batch = await prisma.leadBatch.create({
      data: {
        name: data.name ?? null,
        campaignId: data.campaignId,
        provider: data.provider ?? "BOLNA",
        sarvamCohortId: data.sarvamCohortId ?? null,
        tenantId: data.tenantId,
        status: "CREATED",
        fileName: data.fileName,
        retryConfig:
          (data.retryConfig as unknown as Prisma.InputJsonValue) ?? undefined,
        termsAccepted: data.termsAccepted,
        termsAcceptedAt: data.termsAcceptedAt,
        termsVersion: data.termsVersion,
        isDeleted: false,
      },
    });

    return this.toEntityData(batch, {
      totalLeads: data.totalLeads ?? 0,
      calledLeads: 0,
      completedLeads: 0,
      failedLeads: 0,
    });
  }

  async markPendingLeadsAsStopped(
    batchId: string,
    reason: LeadStopReason,
  ): Promise<number> {
    const result = await prisma.lead.updateMany({
      where: { batchId, status: "PENDING" },
      data: { status: "STOPPED", stoppedReason: reason },
    });
    return result.count;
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

  async update(
    batchId: string,
    data: {
      name?: string;
      fileName?: string;
      status?: BatchStatus;
      bolnaBatchId?: string;
      sarvamCohortId?: string | null;
      originalFileUrl?: string;
      transformedCsvUrl?: string;
      sarvamStatus?: string | null;
      cohortResult?: Record<string, unknown> | null;
      scheduledAt?: Date | null;
      bolnaScheduledAt?: Date | null;
      windowPausedAt?: Date | null;
    },
  ): Promise<LeadBatchEntityData> {
    const { cohortResult, ...rest } = data;
    const batch = await prisma.leadBatch.update({
      where: { id: batchId },
      data: {
        ...rest,
        ...(cohortResult !== undefined && {
          cohortResult: cohortResult as Prisma.InputJsonValue,
        }),
      },
    });

    return this.toEntityData(batch);
  }

  async findProcessingSarvamBatches(): Promise<ProcessingSarvamBatchRecord[]> {
    const batches = await prisma.leadBatch.findMany({
      where: {
        isDeleted: false,
        provider: "SARVAM",
        sarvamCohortId: { not: null },
        OR: [
          { status: "PROCESSING" },
          { sarvamStatus: "processing" },
        ],
      },
      select: {
        id: true,
        tenantId: true,
        campaignId: true,
        sarvamCohortId: true,
        status: true,
        sarvamStatus: true,
      },
    });

    return batches.map((b) => ({
      id: b.id,
      tenantId: b.tenantId,
      campaignId: b.campaignId,
      sarvamCohortId: b.sarvamCohortId as string,
      status: b.status,
      sarvamStatus: b.sarvamStatus,
    }));
  }

  async updateSarvamCohortStatus(
    batchId: string,
    sarvamStatus: string,
    kooiStatus?: BatchStatus,
    cohortResult?: Record<string, unknown> | null,
    error?: string | null,
  ): Promise<LeadBatchEntityData> {
    const batch = await prisma.leadBatch.update({
      where: { id: batchId },
      data: {
        sarvamStatus,
        ...(kooiStatus && { status: kooiStatus }),
        ...(cohortResult !== undefined && { cohortResult: cohortResult as Prisma.InputJsonValue }),
        ...(error !== undefined && { processingError: error }),
        ...(kooiStatus === "CREATED" && {
          processingStage: null,
          processingProgress: 100,
        }),
      },
    });

    return this.toEntityData(batch);
  }

  async delete(batchId: string): Promise<void> {
    await prisma.leadBatch.delete({ where: { id: batchId } });
  }

  async createLeads(leads: CreateLeadData[]): Promise<number> {
    if (leads.length === 0) return 0;

    return prisma.$transaction(async (tx) => {
      const contactMap = await upsertContactsForLeads(
        tx,
        leads.map((l) => ({
          tenantId: l.tenantId,
          phone: l.phone,
          name: l.name,
        })),
      );

      const mappedData = leads.map((l) => {
        const normalizedPhone = normalizeContactPhone(l.phone);
        const contactId =
          contactMap.get(`${l.tenantId}:${normalizedPhone}`) ?? null;

        return {
          name: l.name,
          phone: l.phone,
          email: l.email,
          company: l.company,
          tenantId: l.tenantId,
          contactId,
          campaignId: l.campaignId,
          batchId: l.batchId,
          metadata: l.metadata as Prisma.InputJsonValue,
          status: LeadStatus.PENDING,
        };
      });

      const result = await tx.lead.createMany({
        data: mappedData,
        skipDuplicates: true,
      });

      return result.count;
    });
  }

  async getStats(
    tenantId: string,
    campaignId: string,
    batchId: string,
  ): Promise<BatchStatsResult> {
    const batch = await prisma.leadBatch.findFirst({
      where: { id: batchId, campaignId, tenantId, isDeleted: false },
    });

    if (!batch) throw new Error("Batch not found");

    const [leadStats, callStats, costAgg, metricsMap] = await Promise.all([
      prisma.lead.groupBy({
        by: ["status"],
        where: { batchId, tenantId, isDeleted: false },
        _count: true,
      }),
      prisma.call.groupBy({
        by: ["status"],
        where: { batchId, tenantId, isDeleted: false },
        _count: true,
      }),
      prisma.call.aggregate({
        where: { batchId, tenantId, isDeleted: false },
        _sum: { cost: true, chargedAmount: true },
      }),
      this.getBatchMetricsMap([batchId], tenantId),
    ]);

    const counts = metricsMap.get(batchId) ?? {
      totalLeads: 0,
      calledLeads: 0,
      completedLeads: 0,
      failedLeads: 0,
      noAnswerCalls: 0,
      scheduledCalls: 0,
      failedCalls: 0,
      busyCalls: 0,
    };

    return {
      batch: this.toEntityData(batch, counts),
      leads: leadStats.map((s) => ({ status: s.status, _count: s._count })),
      calls: callStats.map((s) => ({ status: s.status, _count: s._count })),
      totalCost:
        (costAgg._sum.cost ?? 0) > 0
          ? (costAgg._sum.cost ?? 0) / 100
          : (costAgg._sum.chargedAmount ?? 0) / 100,
    };
  }

  async findPendingLeads(batchId: string): Promise<PendingLeadRow[]> {
    const leads = await prisma.lead.findMany({
      where: {
        batchId,
        status: { in: ["PENDING", "STOPPED"] },
        OR: [{ contactId: null }, { contact: { doNotCall: false } }],
        isDeleted: false,
      },
    });

    return leads.map((l) => ({
      id: l.id,
      name: l.name,
      phone: l.phone,
      email: l.email,
      company: l.company,
      metadata: l.metadata as Record<string, unknown> | null,
    }));
  }

  async reassignCampaignLeadsToBatch(
    campaignId: string,
    batchId: string,
    phones: string[],
  ): Promise<number> {
    if (phones.length === 0) return 0;

    const result = await prisma.lead.updateMany({
      where: {
        campaignId,
        phone: { in: phones },
      },
      data: {
        batchId,
        status: LeadStatus.PENDING,
        stoppedReason: null,
        isDeleted: false,
        deletedAt: null,
      },
    });

    return result.count;
  }

  async reassignLeadsToBatch(
    oldBatchId: string,
    newBatchId: string,
  ): Promise<number> {
    const result = await prisma.lead.updateMany({
      where: {
        batchId: oldBatchId,
        status: { in: ["PENDING", "STOPPED"] },
        OR: [{ contactId: null }, { contact: { doNotCall: false } }],
      },
      data: {
        batchId: newBatchId,
        status: "PENDING",
        stoppedReason: null,
      },
    });

    return result.count;
  }

  async reassignLeadsByIdsToBatch(
    leadIds: string[],
    newBatchId: string,
  ): Promise<number> {
    if (leadIds.length === 0) return 0;
    const result = await prisma.lead.updateMany({
      where: {
        id: { in: leadIds },
        OR: [{ contactId: null }, { contact: { doNotCall: false } }],
        isDeleted: false,
      },
      data: { batchId: newBatchId, status: "PENDING", stoppedReason: null },
    });
    return result.count;
  }

  async resetActiveLeadsToPending(batchId: string): Promise<number> {
    const result = await prisma.lead.updateMany({
      where: { batchId, status: "PENDING" },
      data: { status: "PENDING" },
    });

    return result.count;
  }

  async failActiveCalls(batchId: string): Promise<number> {
    const result = await prisma.call.updateMany({
      where: { batchId, status: { in: ["CALLING", "PENDING"] } },
      data: { status: "FAILED", endedAt: new Date() },
    });

    return result.count;
  }

  async getAllBatchStatuses(campaignId: string): Promise<BatchStatus[]> {
    const batches = await prisma.leadBatch.findMany({
      where: { campaignId, isDeleted: false },
      select: { status: true },
    });

    return batches.map((b) => b.status as BatchStatus);
  }

  async recalculateCampaignStats(campaignId: string): Promise<void> {
    const statuses = await this.getAllBatchStatuses(campaignId);
    const decision = decideCampaignStatusFromBatches(statuses);

    if (decision.action !== "settle") {
      return;
    }

    await prisma.campaign.updateMany({
      where: {
        id: campaignId,
        ...activeCampaignGuard(),
      },
      data: { status: decision.status, completedAt: new Date() },
    });
  }

  async findExistingPhones(
    campaignId: string,
    phones: string[],
    excludeBatchId?: string,
  ): Promise<Set<string>> {
    if (phones.length === 0) return new Set();

    const existing = await prisma.lead.findMany({
      where: {
        campaignId,
        isDeleted: false,
        phone: { in: phones },
        ...(excludeBatchId ? { batchId: { not: excludeBatchId } } : {}),
      },
      select: { phone: true },
    });

    return new Set(existing.map((l) => l.phone));
  }

  async findPhonesInBatch(batchId: string): Promise<Set<string>> {
    const existing = await prisma.lead.findMany({
      where: { batchId, isDeleted: false },
      select: { phone: true },
    });

    return new Set(existing.map((l) => l.phone));
  }

  async updateProgress(
    batchId: string,
    stage: string,
    progress: number,
  ): Promise<void> {
    await prisma.leadBatch.updateMany({
      where: { id: batchId },
      data: {
        processingStage: stage,
        processingProgress: Math.min(100, Math.max(0, progress)),
      },
    });
  }

  async updateProcessingError(batchId: string, error: string): Promise<void> {
    await prisma.leadBatch.updateMany({
      where: { id: batchId },
      data: {
        status: "FAILED",
        processingStage: null,
        processingProgress: 0,
        processingError: error.substring(0, 1000),
      },
    });
  }

  async updateRawFileUrl(batchId: string, url: string): Promise<void> {
    await prisma.leadBatch.updateMany({
      where: { id: batchId },
      data: { rawFileUrl: url },
    });
  }

  async softDelete(
    tenantId: string,
    campaignId: string,
    batchId: string,
  ): Promise<void> {
    const now = new Date();

    await prisma.$transaction([
      // 1. Archive the batch
      prisma.leadBatch.update({
        where: { id: batchId, campaignId, tenantId },
        data: { isDeleted: true, deletedAt: now },
      }),
      // 2. Cascade archive all leads in this batch
      prisma.lead.updateMany({
        where: { batchId, tenantId, isDeleted: false },
        data: { isDeleted: true, deletedAt: now },
      }),
      // 3. Cascade archive all calls in this batch
      prisma.call.updateMany({
        where: { batchId, tenantId, isDeleted: false },
        data: { isDeleted: true, deletedAt: now },
      }),
    ]);

    // Update parent campaign stats (active counts will decrease)
    await this.recalculateCampaignStats(campaignId);
  }

  async restore(
    tenantId: string,
    campaignId: string,
    batchId: string,
  ): Promise<void> {
    await prisma.$transaction([
      // 1. Restore the batch
      prisma.leadBatch.update({
        where: { id: batchId, campaignId, tenantId },
        data: { isDeleted: false, deletedAt: null },
      }),
      // 2. Cascade restore all leads in this batch
      prisma.lead.updateMany({
        where: { batchId, tenantId, isDeleted: true },
        data: { isDeleted: false, deletedAt: null },
      }),
      // 3. Cascade restore all calls in this batch
      prisma.call.updateMany({
        where: { batchId, tenantId, isDeleted: true },
        data: { isDeleted: false, deletedAt: null },
      }),
    ]);

    // Update parent campaign stats (active counts will restore)
    await this.recalculateCampaignStats(campaignId);
  }

  async getBatchSequenceNumber(
    campaignId: string,
    batchId: string,
  ): Promise<number> {
    const targetBatch = await prisma.leadBatch.findUnique({
      where: { id: batchId },
      select: { id: true, createdAt: true, campaignId: true },
    });

    if (!targetBatch) {
      const totalCount = await prisma.leadBatch.count({
        where: { campaignId },
      });
      return totalCount + 1;
    }

    const count = await prisma.leadBatch.count({
      where: {
        campaignId: targetBatch.campaignId,
        OR: [
          {
            createdAt: {
              lt: targetBatch.createdAt,
            },
          },
          {
            createdAt: targetBatch.createdAt,
            id: {
              lte: targetBatch.id,
            },
          },
        ],
      },
    });

    return Math.max(1, count);
  }

  async cascadeStatusFromCampaign(
    campaignId: string,
    targetStatus: BatchStatus,
  ): Promise<number> {
    const activeStatuses: BatchStatus[] = [
      "RUNNING",
      "SCHEDULED",
      "PROCESSING",
      "CREATED",
    ];

    const result = await prisma.leadBatch.updateMany({
      where: {
        campaignId,
        isDeleted: false,
        status: { in: activeStatuses },
      },
      data: {
        status: targetStatus,
        ...(targetStatus === "COMPLETED" ||
        targetStatus === "FAILED" ||
        targetStatus === "STOPPED"
          ? { completedAt: new Date() }
          : {}),
      },
    });

    return result.count;
  }

  private toEntityData(
    batch: {
      id: string;
      name?: string | null;
      provider?: string | null;
      sarvamCohortId?: string | null;
      sarvamStatus?: string | null;
      cohortResult?: unknown;
      bolnaBatchId: string | null;
      tenantId: string;
      campaignId: string;
      status: string;
      fileName: string | null;
      originalFileUrl: string | null;
      transformedCsvUrl: string | null;
      retryConfig: unknown;
      scheduledAt: Date | null;
      bolnaScheduledAt: Date | null;
      windowPausedAt?: Date | null;
      termsAccepted: boolean;
      termsAcceptedAt: Date | null;
      termsVersion: string | null;
      startedAt?: Date | null;
      completedAt?: Date | null;
      processingStage?: string | null;
      processingProgress?: number;
      processingError?: string | null;
      rawFileUrl?: string | null;
      createdAt: Date;
      updatedAt: Date;
      isDeleted: boolean;
      deletedAt: Date | null;
    },
    counts?: {
      totalLeads?: number;
      calledLeads?: number;
      completedLeads?: number;
      failedLeads?: number;
    },
  ): LeadBatchEntityData {
    return {
      id: batch.id,
      name: batch.name ?? null,
      provider: (batch.provider as VoiceProvider) ?? "BOLNA",
      sarvamCohortId: batch.sarvamCohortId ?? null,
      sarvamStatus: batch.sarvamStatus ?? null,
      cohortResult: (batch.cohortResult as Record<string, unknown> | null) ?? null,
      bolnaBatchId: batch.bolnaBatchId,
      tenantId: batch.tenantId,
      campaignId: batch.campaignId,
      status: batch.status as BatchStatus,
      fileName: batch.fileName,
      originalFileUrl: batch.originalFileUrl,
      transformedCsvUrl: batch.transformedCsvUrl,
      retryConfig: (batch.retryConfig as (RetryConfig | SarvamCampaignRetryOverride) | null) ?? undefined,
      scheduledAt: batch.scheduledAt,
      bolnaScheduledAt: batch.bolnaScheduledAt,
      windowPausedAt: batch.windowPausedAt ?? null,
      totalLeads: counts?.totalLeads ?? 0,
      calledLeads: counts?.calledLeads ?? 0,
      completedLeads: counts?.completedLeads ?? 0,
      failedLeads: counts?.failedLeads ?? 0,
      termsAccepted: batch.termsAccepted,
      termsAcceptedAt: batch.termsAcceptedAt,
      termsVersion: batch.termsVersion,
      startedAt: batch.startedAt,
      completedAt: batch.completedAt,
      processingStage: batch.processingStage,
      processingProgress: batch.processingProgress,
      processingError: batch.processingError,
      rawFileUrl: batch.rawFileUrl,
      createdAt: batch.createdAt,
      updatedAt: batch.updatedAt,
      isDeleted: batch.isDeleted,
      deletedAt: batch.deletedAt,
    };
  }
}
