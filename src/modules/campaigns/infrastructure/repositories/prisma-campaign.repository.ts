// modules/campaigns/infrastructure/repositories/prisma-campaign.repository.ts

import prisma from "../../../../shared/config/database/prisma";
import { type RequiredVariable } from "../../../../shared/types/bolna.types";
import type {
  CampaignRepository,
  CreateCampaignData,
  UpdateCampaignData,
  CampaignStatsResult,
  CampaignListItem,
  ActiveSarvamCampaignRecord,
  AssistantWithAgentData,
  SarvamAgentWithApiKeyData,
} from "../../application/interfaces/campaign-repository.interface";
import type { CampaignEntityData } from "../../domain/entities/campaign.entity";
import { CampaignNotFoundError } from "../../domain/errors/campaign.errors";
import { BatchNotFoundError } from "../../../batches/domain/errors/batch.errors";
import { Prisma, type CampaignStatus, type VoiceProvider } from "@prisma/client";
import type {
  CampaignDetailOverview,
  CampaignListOverview,
  ExtractionInsightDisposition,
  ExtractionInsightResult,
  ExtractionOverviewDisposition,
  ExtractionOverviewResult,
  CampaignCallMetricsResult,
  CampaignCallMetricItem,
  CampaignGoalMetricsResult,
  CampaignGoalMetricItem,
  ListCampaignsFilters,
  PaginatedCampaignsResult,
} from "../../application/dto/campaign.dto";
import {
  getCampaignExecutionMetricsMap,
  getBatchExecutionMetricsMap,
} from "../queries/lead-execution-metrics.query";
import { reopenableCampaignGuard } from "../queries/campaign-lifecycle-guard";

export class PrismaCampaignRepository implements CampaignRepository {
  private async getCampaignMetricsMap(
    campaignIds: string[],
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
    return getCampaignExecutionMetricsMap(prisma, campaignIds, tenantId);
  }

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

  private async getSingleCampaignMetrics(
    campaignId: string,
    tenantId?: string,
  ): Promise<{
    totalLeads: number;
    calledLeads: number;
    completedLeads: number;
    failedLeads: number;
    noAnswerCalls: number;
    scheduledCalls: number;
    failedCalls: number;
    busyCalls: number;
  }> {
    const metricsMap = await this.getCampaignMetricsMap([campaignId], tenantId);
    return (
      metricsMap.get(campaignId) ?? {
        totalLeads: 0,
        calledLeads: 0,
        completedLeads: 0,
        failedLeads: 0,
        noAnswerCalls: 0,
        scheduledCalls: 0,
        failedCalls: 0,
        busyCalls: 0,
      }
    );
  }

  async list(
    tenantId: string,
    filters: ListCampaignsFilters,
  ): Promise<PaginatedCampaignsResult> {
    const {
      search,
      status,
      dateFrom,
      dateTo,
      sortBy = "createdAt",
      sortOrder = "desc",
      page = 1,
      limit = 20,
      isDeleted = false,
    } = filters;

    const pageNum = Math.max(1, page);
    const limitNum = Math.min(Math.max(1, limit), 100);
    const skip = (pageNum - 1) * limitNum;

    // ── Build WHERE clause ──
    const where: Prisma.CampaignWhereInput = { tenantId };

    // Apply exclusion filters for soft deleted data unless explicitly requested
    where.isDeleted = isDeleted;

    if (search && search.trim() !== "") {
      const term = search.trim();
      where.OR = [
        { name: { contains: term, mode: "insensitive" } },
        { assistant: { name: { contains: term, mode: "insensitive" } } },
        { sarvamAgent: { name: { contains: term, mode: "insensitive" } } },
      ];
    }

    if (status && status.trim() !== "") {
      const statuses = status
        .split(",")
        .map((s) => s.trim() as CampaignStatus)
        .filter(Boolean);
      where.status = statuses.length > 1 ? { in: statuses } : statuses[0];
    }

    if (dateFrom || dateTo) {
      where.createdAt = {
        ...(dateFrom && { gte: new Date(dateFrom) }),
        ...(dateTo && { lte: new Date(dateTo) }),
      };
    }

    // ── Sorting ──
    const validSortFields = ["createdAt", "totalLeads"];
    const orderField = validSortFields.includes(sortBy) ? sortBy : "createdAt";
    const orderDir: Prisma.SortOrder = sortOrder === "asc" ? "asc" : "desc";
    const orderByClause: Prisma.CampaignOrderByWithRelationInput =
      orderField === "totalLeads"
        ? { leads: { _count: orderDir } }
        : { [orderField]: orderDir };

    // ── Parallel Query Operations ──
    const [campaigns, total, overview] = await Promise.all([
      prisma.campaign.findMany({
        where,
        include: {
          assistant: { select: { id: true, name: true } },
          sarvamAgent: { select: { id: true, name: true } },
          batches: {
            where: { isDeleted },
            select: {
              id: true,
              status: true,
            },
          },
        },
        orderBy: orderByClause,
        skip,
        take: limitNum,
      }),
      prisma.campaign.count({ where }),
      this.getTenantCampaignOverview(tenantId),
    ]);

    const campaignIds = campaigns.map((c) => c.id);
    const batchIds = campaigns.flatMap((c) => c.batches.map((b) => b.id));

    const [campaignMetricsMap, batchMetricsMap] = await Promise.all([
      this.getCampaignMetricsMap(campaignIds, tenantId),
      this.getBatchMetricsMap(batchIds, tenantId),
    ]);

    const items: CampaignListItem[] = campaigns.map((c) => {
      const campCounts = campaignMetricsMap.get(c.id) ?? {
        totalLeads: 0,
        calledLeads: 0,
        completedLeads: 0,
        failedLeads: 0,
        noAnswerCalls: 0,
        scheduledCalls: 0,
        failedCalls: 0,
        busyCalls: 0,
      };

      const mappedBatches = c.batches.map((b) => {
        const bCounts = batchMetricsMap.get(b.id) ?? {
          totalLeads: 0,
          completedLeads: 0,
        };
        return {
          id: b.id,
          status: b.status,
          totalLeads: bCounts.totalLeads,
          completedLeads: bCounts.completedLeads,
        };
      });

      return {
        id: c.id,
        name: c.name,
        description: c.description,
        imageUrl: c.imageUrl ?? null,
        status: c.status as CampaignStatus,
        provider: c.provider ?? "BOLNA",
        sarvamCampaignId: c.sarvamCampaignId,
        totalLeads: campCounts.totalLeads,
        calledLeads: campCounts.calledLeads,
        completedLeads: campCounts.completedLeads,
        failedLeads: campCounts.failedLeads,
        noAnswerCalls: campCounts.noAnswerCalls,
        scheduledCalls: campCounts.scheduledCalls,
        failedCalls: campCounts.failedCalls,
        busyCalls: campCounts.busyCalls,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        isDeleted: c.isDeleted,
        deletedAt: c.deletedAt,
        assistant: c.assistant,
        sarvamAgent: c.sarvamAgent,
        agent:
          (c.provider ?? "BOLNA") === "SARVAM"
            ? (c.sarvamAgent ? { id: c.sarvamAgent.id, name: c.sarvamAgent.name } : null)
            : (c.assistant ? { id: c.assistant.id, name: c.assistant.name } : null),
        batches: mappedBatches,
      };
    });

    return {
      overview,
      items,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        pages: Math.ceil(total / limitNum) || 1,
      },
    };
  }

  // Helper isolation for tenant aggregated overview metrics
  private async getTenantCampaignOverview(
    tenantId: string,
    isDeleted: boolean = false,
  ): Promise<CampaignListOverview> {
    const baseWhere = {
      tenantId,
      isDeleted,
    };

    const [totalCampaigns, totalLeads, totalCalls, runningCampaigns] =
      await Promise.all([
        prisma.campaign.count({ where: baseWhere }),
        prisma.lead.count({ where: { tenantId, isDeleted } }),
        prisma.call.count({ where: { tenantId, isDeleted } }),
        prisma.campaign.count({ where: { ...baseWhere, status: "RUNNING" } }),
      ]);

    return { totalCampaigns, totalLeads, totalCalls, runningCampaigns };
  }

  async getCampaignOverviewStats(
    tenantId: string,
    campaignId: string,
  ): Promise<CampaignDetailOverview> {
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, tenantId },
      select: { id: true },
    });

    if (!campaign) {
      throw new CampaignNotFoundError();
    }

    const callWhere = { campaignId, tenantId, isDeleted: false };
    const leadWhere = { campaignId, tenantId, isDeleted: false };

    const [
      actualLeadCount,
      totalCalls,
      completedCalls,
      failedCalls,
      noAnswerCalls,
      busyCalls,
      stoppedCalls,
      scheduledCalls,
      costAgg,
      platformCostAgg,
      durationAgg,
      completedDurationAgg,
    ] = await Promise.all([
      prisma.lead.count({ where: leadWhere }),
      prisma.call.count({ where: callWhere }),
      prisma.call.count({ where: { ...callWhere, status: "COMPLETED" } }),
      prisma.call.count({ where: { ...callWhere, status: "FAILED" } }),
      prisma.call.count({ where: { ...callWhere, status: "NO_ANSWER" } }),
      prisma.call.count({ where: { ...callWhere, status: "BUSY" } }),
      prisma.call.count({ where: { ...callWhere, status: "STOPPED" } }),
      prisma.call.count({ where: { ...callWhere, status: "SCHEDULED" } }),
      prisma.call.aggregate({
        where: { ...callWhere, chargedAmount: { not: null } },
        _sum: { chargedAmount: true },
      }),
      prisma.call.aggregate({
        where: { ...callWhere, platformCost: { not: null } },
        _sum: { platformCost: true },
      }),
      prisma.call.aggregate({
        where: { ...callWhere, duration: { not: null } },
        _sum: { duration: true },
      }),
      prisma.call.aggregate({
        where: { ...callWhere, status: "COMPLETED", duration: { not: null } },
        _avg: { duration: true },
      }),
    ]);

    const totalLeads = actualLeadCount;
    const totalCostPaisa = costAgg._sum.chargedAmount ?? 0;
    const totalPlatformCostPaisa = platformCostAgg._sum.platformCost ?? 0;
    const avgCostPaisa =
      completedCalls > 0 ? Math.round(totalCostPaisa / completedCalls) : 0;
    const avgPlatformCostPaisa =
      completedCalls > 0 ? Math.round(totalPlatformCostPaisa / completedCalls) : 0;
    const totalDurationSec = durationAgg._sum.duration ?? 0;
    const avgDurationSec = Math.round(completedDurationAgg._avg.duration ?? 0);

    return {
      totalLeads,
      totalLead: totalLeads,
      totalCalls,
      completedCalls,
      failedCalls,
      noAnswerCalls,
      busyCalls,
      stoppedCalls,
      scheduledCalls,
      totalCostPaisa,
      totalCost: totalCostPaisa,
      totalPlatformCostPaisa,
      avgCostPaisa,
      avgCost: avgCostPaisa,
      avgPlatformCostPaisa,
      totalDurationSec,
      totalDuration: totalDurationSec,
      avgDurationSec,
      avgDuration: avgDurationSec,
    };
  }

  async findById(
    tenantId: string,
    campaignId: string,
  ): Promise<CampaignEntityData | null> {
    const campaign = await prisma.campaign.findFirst({
      where: {
        id: campaignId,
        tenantId,
      },
    });

    if (!campaign) return null;

    const counts = await this.getSingleCampaignMetrics(campaignId, tenantId);
    return this.toEntityData(campaign, counts);
  }

  async getCallingWindowContext(
    tenantId: string,
    campaignId: string,
  ): Promise<{ industryCallingHours: unknown; sarvamSchedule: unknown }> {
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, tenantId },
      select: {
        assistant: {
          select: {
            platformAgent: {
              select: {
                industryPack: { select: { allowedCallingHours: true } },
              },
            },
          },
        },
        sarvamAgent: { select: { allowedSchedule: true } },
      },
    });

    return {
      industryCallingHours:
        campaign?.assistant?.platformAgent?.industryPack?.allowedCallingHours ??
        null,
      sarvamSchedule: campaign?.sarvamAgent?.allowedSchedule ?? null,
    };
  }

  async findByIdGlobal(campaignId: string): Promise<CampaignEntityData | null> {
    const campaign = await prisma.campaign.findUnique({
      where: { id: campaignId },
    });

    if (!campaign) return null;

    const counts = await this.getSingleCampaignMetrics(
      campaignId,
      campaign.tenantId,
    );
    return this.toEntityData(campaign, counts);
  }

  async findByIdWithRelations(
    tenantId: string,
    campaignId: string,
  ): Promise<
    | (CampaignEntityData & {
        assistant: {
          id: string;
          name: string;
          platformAgent: { bolnaId: string };
        } | null;
        sarvamAgent?: {
          id: string;
          name: string;
          appId: string;
          agentVariables?: unknown;
        } | null;
        batches: Array<{ id: string; status: string }>;
      })
    | null
  > {
    const campaign = await prisma.campaign.findFirst({
      where: {
        id: campaignId,
        tenantId,
      },
      include: {
        assistant: {
          include: {
            platformAgent: true,
          },
        },
        sarvamAgent: true,
        batches: { orderBy: { createdAt: "desc" } },
      },
    });

    if (!campaign) return null;

    const counts = await this.getSingleCampaignMetrics(campaignId, tenantId);

    return {
      ...this.toEntityData(campaign, counts),
      assistant: campaign.assistant
        ? {
            id: campaign.assistant.id,
            name: campaign.assistant.name,
            platformAgent: {
              bolnaId: campaign.assistant.platformAgent.bolnaId,
            },
          }
        : null,
      sarvamAgent: campaign.sarvamAgent
        ? {
            id: campaign.sarvamAgent.id,
            name: campaign.sarvamAgent.name,
            appId: campaign.sarvamAgent.appId,
            agentVariables: campaign.sarvamAgent.agentVariables,
          }
        : null,
      batches: campaign.batches.map((b) => ({
        id: b.id,
        status: b.status,
      })),
    };
  }

  async create(
    tenantId: string,
    data: CreateCampaignData,
  ): Promise<CampaignEntityData> {
    const campaign = await prisma.campaign.create({
      data: {
        ...(data.id ? { id: data.id } : {}),
        name: data.name,
        description: data.description,
        imageUrl: data.imageUrl ?? null,
        tenantId,
        assistantId: data.assistantId ?? null,
        sarvamAgentId: data.sarvamAgentId ?? null,
        ...(data.goals && data.goals.length > 0 && {
          goals: {
            create: data.goals.map((g) => ({
              agentGoalId: g.agentGoalId ?? null,
              outputVariableName: g.outputVariableName,
              expectedValue: g.expectedValue,
              displayName: g.displayName,
            })),
          },
        }),
        startTimestamp: data.startTimestamp ? new Date(data.startTimestamp) : null,
        endTimestamp: data.endTimestamp ? new Date(data.endTimestamp) : null,
        allowedSchedule: (data.allowedSchedule as any) ?? undefined,
        status: data.status ?? "DRAFT",
        provider: data.provider ?? "BOLNA",
        sarvamCampaignId: data.sarvamCampaignId ?? null,
        variables: data.variables,
        defaultRetryConfig: data.defaultRetryConfig as any,
        isDeleted: false,
      },
      include: { assistant: true, sarvamAgent: true },
    });

    return this.toEntityData(campaign, {
      totalLeads: 0,
      calledLeads: 0,
      completedLeads: 0,
      failedLeads: 0,
    });
  }

  async update(
    tenantId: string,
    campaignId: string,
    data: UpdateCampaignData,
  ): Promise<CampaignEntityData> {
    const campaign = await prisma.campaign.update({
      where: {
        id: campaignId,
        tenantId,
      },
      data: {
        ...(data.name !== undefined && { name: data.name }),
        ...(data.description !== undefined && {
          description: data.description,
        }),
        ...(data.assistantId !== undefined && {
          assistantId: data.assistantId,
        }),
        ...(data.sarvamAgentId !== undefined && {
          sarvamAgentId: data.sarvamAgentId,
        }),
        ...(data.sarvamCampaignId !== undefined && {
          sarvamCampaignId: data.sarvamCampaignId,
        }),
        ...(data.startTimestamp !== undefined && {
          startTimestamp: data.startTimestamp
            ? new Date(data.startTimestamp)
            : null,
        }),
        ...(data.endTimestamp !== undefined && {
          endTimestamp: data.endTimestamp ? new Date(data.endTimestamp) : null,
        }),
        ...(data.allowedSchedule !== undefined && {
          allowedSchedule: data.allowedSchedule as any,
        }),
        ...(data.variables !== undefined && { variables: data.variables }),
        ...(data.defaultRetryConfig !== undefined && {
          defaultRetryConfig: data.defaultRetryConfig as any,
        }),
      },
      include: { assistant: true, sarvamAgent: true },
    });

    const counts = await this.getSingleCampaignMetrics(campaignId, tenantId);
    return this.toEntityData(campaign, counts);
  }

  async updateStatus(
    campaignId: string,
    status: CampaignStatus,
    extra?: { startedAt?: Date | null; completedAt?: Date | null },
  ): Promise<CampaignEntityData> {
    const campaign = await prisma.campaign.update({
      where: { id: campaignId },
      data: {
        status,
        ...(extra?.startedAt !== undefined && { startedAt: extra.startedAt }),
        ...(extra?.completedAt !== undefined && {
          completedAt: extra.completedAt,
        }),
      },
    });

    const counts = await this.getSingleCampaignMetrics(
      campaignId,
      campaign.tenantId,
    );
    return this.toEntityData(campaign, counts);
  }

  async hasLowBalanceStoppedLeads(campaignId: string): Promise<boolean> {
    const count = await prisma.lead.count({
      where: { campaignId, stoppedReason: "LOW_BALANCE" },
    });
    return count > 0;
  }

  async reopenCampaignForNewBatch(
    campaignId: string,
    options: { startedAt?: Date | null; now?: Date } = {},
  ): Promise<boolean> {
    const result = await prisma.campaign.updateMany({
      where: {
        id: campaignId,
        ...reopenableCampaignGuard(options.now ?? new Date()),
      },
      data: {
        status: "RUNNING",
        completedAt: null,
        ...(options.startedAt ? { startedAt: options.startedAt } : {}),
      },
    });
    return result.count > 0;
  }

  async findActiveSarvamCampaigns(): Promise<ActiveSarvamCampaignRecord[]> {
    const campaigns = await prisma.campaign.findMany({
      where: {
        isDeleted: false,
        provider: "SARVAM",
        sarvamCampaignId: { not: null },
        sarvamAgentId: { not: null },
        status: { in: ["DRAFT", "SCHEDULED", "RUNNING", "PAUSED"] },
      },
      select: {
        id: true,
        tenantId: true,
        sarvamCampaignId: true,
        sarvamAgentId: true,
        status: true,
        sarvamStatus: true,
        endTimestamp: true,
      },
    });

    return campaigns.map((c) => ({
      id: c.id,
      tenantId: c.tenantId,
      sarvamCampaignId: c.sarvamCampaignId as string,
      sarvamAgentId: c.sarvamAgentId as string,
      status: c.status,
      sarvamStatus: c.sarvamStatus,
      endTimestamp: c.endTimestamp ?? null,
    }));
  }

  async findActiveSarvamCampaignsForAgent(
    tenantId: string,
    sarvamAgentId: string,
  ): Promise<CampaignEntityData[]> {
    const campaigns = await prisma.campaign.findMany({
      where: {
        tenantId,
        sarvamAgentId,
        provider: "SARVAM",
        isDeleted: false,
        sarvamCampaignId: { not: null },
        status: { notIn: ["CANCELLED", "PAUSED"] },
        AND: [
          {
            OR: [
              { sarvamStatus: null },
              { sarvamStatus: { notIn: ["ended", "cancelled", "paused"] } },
            ],
          },
        ],
      },
      orderBy: { createdAt: "desc" },
      include: {
        assistant: { select: { id: true, name: true } },
        sarvamAgent: { select: { id: true, name: true } },
        batches: { select: { id: true, status: true } },
      },
    });

    const campaignIds = campaigns.map((c) => c.id);
    const metricsMap = await this.getCampaignMetricsMap(campaignIds, tenantId);

    return campaigns.map((c) =>
      this.toEntityData(c, metricsMap.get(c.id)),
    );
  }

  async countActiveCampaignsForAgent(
    sarvamAgentId: string,
    excludeCampaignId?: string,
  ): Promise<number> {
    return await prisma.campaign.count({
      where: {
        sarvamAgentId,
        status: "RUNNING",
        isDeleted: false,
        ...(excludeCampaignId ? { id: { not: excludeCampaignId } } : {}),
      },
    });
  }

  async updateSarvamStatus(
    campaignId: string,
    sarvamStatus: string,
    kooiStatus?: CampaignStatus,
    extra?: { completedAt?: Date },
  ): Promise<CampaignEntityData> {
    const campaign = await prisma.campaign.update({
      where: { id: campaignId },
      data: {
        sarvamStatus,
        ...(kooiStatus && { status: kooiStatus }),
        ...(extra?.completedAt !== undefined && {
          completedAt: extra.completedAt,
        }),
      },
    });

    const counts = await this.getSingleCampaignMetrics(
      campaignId,
      campaign.tenantId,
    );
    return this.toEntityData(campaign, counts);
  }

  async getStats(
    tenantId: string,
    campaignId: string,
  ): Promise<CampaignStatsResult> {
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, tenantId },
      include: {
        assistant: {
          include: {
            platformAgent: true,
          },
        },
        batches: {
          select: {
            id: true,
            status: true,
            fileName: true,
            createdAt: true,
          },
        },
      },
    });

    if (!campaign) {
      throw new Error("Campaign not found");
    }

    const batchIds = campaign.batches.map((b) => b.id);

    const [leadStats, callStats, campaignCounts, batchMetricsMap] =
      await Promise.all([
        prisma.lead.groupBy({
          by: ["status"],
          where: { campaignId, tenantId, isDeleted: false },
          _count: true,
        }),
        prisma.call.groupBy({
          by: ["status"],
          where: { campaignId, tenantId, isDeleted: false },
          _count: true,
        }),
        this.getSingleCampaignMetrics(campaignId, tenantId),
        this.getBatchMetricsMap(batchIds, tenantId),
      ]);

    const mappedBatches = campaign.batches.map((b) => {
      const bCounts = batchMetricsMap.get(b.id) ?? {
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
        id: b.id,
        status: b.status,
        fileName: b.fileName,
        totalLeads: bCounts.totalLeads,
        calledLeads: bCounts.calledLeads,
        completedLeads: bCounts.completedLeads,
        failedLeads: bCounts.failedLeads,
        createdAt: b.createdAt,
      };
    });

    return {
      campaign: {
        ...this.toEntityData(campaign, campaignCounts),
        assistant: campaign.assistant
          ? {
              id: campaign.assistant.id,
              name: campaign.assistant.name,
              platformAgent: {
                bolnaId: campaign.assistant.platformAgent.bolnaId,
              },
            }
          : null,
        batches: mappedBatches,
      },
      leads: leadStats.map((s) => ({
        status: s.status,
        _count: s._count,
      })),
      calls: callStats.map((s) => ({
        status: s.status,
        _count: s._count,
      })),
    };
  }

  async getExtractionOverview(
    tenantId: string,
    campaignId: string,
    batchId?: string,
  ): Promise<ExtractionOverviewResult> {
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, tenantId, isDeleted: false },
      select: { id: true },
    });

    if (!campaign) {
      throw new Error("Campaign not found");
    }

    const rows = await prisma.callExtractionOverview.groupBy({
      by: [
        "dispositionId",
        "dispositionSlug",
        "dispositionName",
        "categoryName",
        "objectiveValue",
      ],
      where: {
        tenantId,
        campaignId,
        ...(batchId && { batchId }),
      },
      _count: true,
      orderBy: [
        { dispositionSlug: "asc" },
        { _count: { objectiveValue: "desc" } },
      ],
    });

    if (rows.length === 0) {
      return { campaignId, totalCalls: 0, dispositions: [] };
    }

    const dispositionIds = [...new Set(rows.map((r) => r.dispositionId))];
    const visibleDispositions = await prisma.extractionDisposition.findMany({
      where: { id: { in: dispositionIds }, showInOverview: true },
      select: { id: true, objectiveOptions: true },
    });
    const visibleIds = new Set(visibleDispositions.map((d) => d.id));

    const dispositionSortMap = new Map<string, Map<string, number>>();
    for (const d of visibleDispositions) {
      const optMap = new Map<string, number>();
      if (Array.isArray(d.objectiveOptions)) {
        (
          d.objectiveOptions as Array<{ value: string; sortOrder?: number }>
        ).forEach((opt, idx) => {
          if (opt?.value) {
            optMap.set(
              opt.value.trim().toLowerCase(),
              typeof opt.sortOrder === "number" ? opt.sortOrder : idx,
            );
          }
        });
      }
      dispositionSortMap.set(d.id, optMap);
    }

    const filteredRows = rows.filter((r) => visibleIds.has(r.dispositionId));

    const totalCallsResult = await prisma.callExtractionOverview.findMany({
      where: {
        tenantId,
        campaignId,
        ...(batchId && { batchId }),
        dispositionId: { in: Array.from(visibleIds) },
      },
      select: { callId: true },
      distinct: ["callId"],
    });
    const totalCalls = totalCallsResult.length;

    const dispositionMap = new Map<
      string,
      {
        dispositionId: string;
        dispositionSlug: string;
        dispositionName: string;
        categoryName: string;
        values: Array<{
          value: string;
          count: number;
          percentage: number;
          sortOrder?: number;
        }>;
        totalCount: number;
      }
    >();

    for (const row of filteredRows) {
      let acc = dispositionMap.get(row.dispositionId);
      if (!acc) {
        acc = {
          dispositionId: row.dispositionId,
          dispositionSlug: row.dispositionSlug,
          dispositionName: row.dispositionName,
          categoryName: row.categoryName,
          values: [],
          totalCount: 0,
        };
        dispositionMap.set(row.dispositionId, acc);
      }

      const optSortMap = dispositionSortMap.get(row.dispositionId);
      const sortOrder =
        optSortMap?.get(row.objectiveValue.trim().toLowerCase()) ?? 0;

      const count = row._count;
      acc.totalCount += count;
      acc.values.push({
        value: row.objectiveValue,
        count,
        percentage: 0,
        sortOrder,
      });
    }

    const dispositions: ExtractionOverviewDisposition[] = [];
    for (const acc of dispositionMap.values()) {
      for (const v of acc.values) {
        v.percentage =
          acc.totalCount > 0
            ? parseFloat(((v.count / acc.totalCount) * 100).toFixed(1))
            : 0;
      }
      acc.values.sort((a, b) => {
        if ((a.sortOrder ?? 0) !== (b.sortOrder ?? 0)) {
          return (a.sortOrder ?? 0) - (b.sortOrder ?? 0);
        }
        return b.count - a.count;
      });
      dispositions.push(acc);
    }

    return { campaignId, totalCalls, dispositions };
  }

  async getExtractionInsights(
    tenantId: string,
    campaignId: string,
    batchId?: string,
    topN: number = 10,
  ): Promise<ExtractionInsightResult> {
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, tenantId, isDeleted: false },
      select: { id: true },
    });

    if (!campaign) {
      throw new Error("Campaign not found");
    }

    const rows = await prisma.callExtractionInsight.groupBy({
      by: [
        "dispositionId",
        "dispositionSlug",
        "dispositionName",
        "categoryName",
        "normalizedValue",
        "subjectiveValue",
      ],
      where: {
        tenantId,
        campaignId,
        ...(batchId && { batchId }),
      },
      _count: true,
      orderBy: { _count: { normalizedValue: "desc" } },
    });

    if (rows.length === 0) {
      return { campaignId, totalCalls: 0, insights: [] };
    }

    const dispositionIds = [...new Set(rows.map((r) => r.dispositionId))];
    const visibleDispositions = await prisma.extractionDisposition.findMany({
      where: { id: { in: dispositionIds }, showInInsights: true },
      select: { id: true },
    });
    const visibleIds = new Set(visibleDispositions.map((d) => d.id));

    const filteredRows = rows.filter((r) => visibleIds.has(r.dispositionId));

    if (filteredRows.length === 0) {
      return { campaignId, totalCalls: 0, insights: [] };
    }

    const totalCallsResult = await prisma.callExtractionInsight.findMany({
      where: {
        tenantId,
        campaignId,
        ...(batchId && { batchId }),
        dispositionId: { in: Array.from(visibleIds) },
      },
      select: { callId: true },
      distinct: ["callId"],
    });
    const totalCalls = totalCallsResult.length;

    const dispositionMap = new Map<
      string,
      ExtractionInsightDisposition & {
        allValues: Array<{
          value: string;
          displayValue: string;
          count: number;
        }>;
      }
    >();

    for (const row of filteredRows) {
      let acc = dispositionMap.get(row.dispositionId);
      if (!acc) {
        acc = {
          dispositionId: row.dispositionId,
          dispositionSlug: row.dispositionSlug,
          dispositionName: row.dispositionName,
          categoryName: row.categoryName,
          uniqueValues: 0,
          totalCount: 0,
          topValues: [],
          allValues: [],
        };
        dispositionMap.set(row.dispositionId, acc);
      }

      const count = row._count;
      acc.totalCount += count;
      acc.allValues.push({
        value: row.normalizedValue,
        displayValue: row.subjectiveValue,
        count,
      });
    }

    const insights: ExtractionInsightDisposition[] = [];
    for (const acc of dispositionMap.values()) {
      acc.allValues.sort((a, b) => b.count - a.count);
      const top = acc.allValues.slice(0, topN);

      acc.topValues = top.map((v) => ({
        value: v.value,
        displayValue: v.displayValue,
        count: v.count,
        percentage:
          acc.totalCount > 0
            ? parseFloat(((v.count / acc.totalCount) * 100).toFixed(1))
            : 0,
      }));

      acc.uniqueValues = acc.allValues.length;
      delete (acc as any).allValues;
      insights.push(acc);
    }

    return { campaignId, totalCalls, insights };
  }

  async getCampaignCallMetrics(
    tenantId: string,
    campaignId: string,
    batchId?: string,
  ): Promise<CampaignCallMetricsResult> {
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, tenantId, isDeleted: false },
      select: {
        id: true,
        assistant: {
          select: {
            platformAgent: {
              select: {
                id: true,
                industryPackId: true,
              },
            },
          },
        },
      },
    });

    if (!campaign) {
      throw new CampaignNotFoundError();
    }

    const rows = await prisma.callMetric.groupBy({
      by: [
        "classifierDispositionId",
        "classifierSlug",
        "classifierName",
        "metricValue",
      ],
      where: {
        tenantId,
        campaignId,
        ...(batchId && { batchId }),
      },
      _count: { _all: true },
      orderBy: [
        { classifierSlug: "asc" },
        { _count: { metricValue: "desc" } },
      ],
    });

    const totalCallsResult = await prisma.callMetric.findMany({
      where: {
        tenantId,
        campaignId,
        ...(batchId && { batchId }),
      },
      select: { callId: true },
      distinct: ["callId"],
    });
    const totalCalls = totalCallsResult.length;

    // Get any dispositions assigned to the campaign's agent that are marked isMetric
    const platformAgentId = campaign.assistant?.platformAgent?.id;
    let agentMetricDispositions: Array<{
      id: string;
      slug: string;
      displayName: string;
      questionType: string;
    }> = [];

    if (platformAgentId) {
      const links = await prisma.platformAgentClassifier.findMany({
        where: {
          platformAgentId,
          classifierDisposition: {
            isActive: true,
            isMetric: true,
          },
        },
        select: {
          classifierDisposition: {
            select: {
              id: true,
              slug: true,
              displayName: true,
              questionType: true,
            },
          },
        },
      });
      agentMetricDispositions = links.map((l) => l.classifierDisposition);
    }

    // Also get details for all recorded metric dispositions
    const recordedIds = [...new Set(rows.map((r) => r.classifierDispositionId))];
    const recordedDetails = await prisma.classifierDisposition.findMany({
      where: { id: { in: recordedIds } },
      select: {
        id: true,
        slug: true,
        displayName: true,
        questionType: true,
      },
    });

    // Merge into map
    const dispMap = new Map<
      string,
      {
        id: string;
        slug: string;
        displayName: string;
        questionType: string;
      }
    >();

    for (const d of agentMetricDispositions) {
      dispMap.set(d.id, d);
    }
    for (const d of recordedDetails) {
      dispMap.set(d.id, d);
    }

    const metricsMap = new Map<
      string,
      {
        classifierDispositionId: string;
        classifierSlug: string;
        classifierName: string;
        questionType: string;
        totalCount: number;
        values: Array<{
          value: string;
          count: number;
          percentage: number;
        }>;
      }
    >();

    // Initialize map with known metric dispositions (even if 0 counts)
    for (const d of dispMap.values()) {
      metricsMap.set(d.id, {
        classifierDispositionId: d.id,
        classifierSlug: d.slug,
        classifierName: d.displayName,
        questionType: d.questionType,
        totalCount: 0,
        values: [],
      });
    }

    for (const row of rows) {
      let item = metricsMap.get(row.classifierDispositionId);
      if (!item) {
        item = {
          classifierDispositionId: row.classifierDispositionId,
          classifierSlug: row.classifierSlug,
          classifierName: row.classifierName,
          questionType: "CHOICE",
          totalCount: 0,
          values: [],
        };
        metricsMap.set(row.classifierDispositionId, item);
      }

      const count = row._count._all;
      item.totalCount += count;
      item.values.push({
        value: row.metricValue,
        count,
        percentage: 0,
      });
    }

    const metrics: CampaignCallMetricItem[] = [];
    for (const item of metricsMap.values()) {
      for (const v of item.values) {
        v.percentage =
          item.totalCount > 0
            ? parseFloat(((v.count / item.totalCount) * 100).toFixed(1))
            : 0;
      }
      item.values.sort((a, b) => b.count - a.count);
      metrics.push(item);
    }

    // Sort metrics by total responses desc, then name asc
    metrics.sort(
      (a, b) =>
        b.totalCount - a.totalCount ||
        a.classifierName.localeCompare(b.classifierName),
    );

    return { campaignId, totalCalls, metrics };
  }

  async getCampaignGoalMetrics(
    tenantId: string,
    campaignId: string,
    batchId?: string,
  ): Promise<CampaignGoalMetricsResult> {
    const campaign = await prisma.campaign.findFirst({
      where: { id: campaignId, tenantId, isDeleted: false },
      select: { id: true },
    });

    if (!campaign) {
      throw new CampaignNotFoundError();
    }

    if (batchId) {
      const batch = await prisma.leadBatch.findFirst({
        where: { id: batchId, campaignId, tenantId, isDeleted: false },
        select: { id: true },
      });

      if (!batch) {
        throw new BatchNotFoundError();
      }
    }

    const campaignGoals = await prisma.campaignGoal.findMany({
      where: { campaignId },
      select: {
        id: true,
        displayName: true,
        outputVariableName: true,
        expectedValue: true,
        agentGoal: {
          select: {
            sortOrder: true,
          },
        },
      },
      orderBy: { createdAt: "asc" },
    });

    campaignGoals.sort(
      (a, b) => (a.agentGoal?.sortOrder ?? 0) - (b.agentGoal?.sortOrder ?? 0),
    );

    const callWhere: Prisma.CallWhereInput = {
      campaignId,
      tenantId,
      isDeleted: false,
      ...(batchId ? { batchId } : {}),
    };

    const batchSql = batchId
      ? Prisma.sql`AND "batchId" = ${batchId}`
      : Prisma.empty;
    const callBatchSql = batchId
      ? Prisma.sql`AND c."batchId" = ${batchId}`
      : Prisma.empty;

    const [totalCalls, completedCalls, leadStatsRows] = await Promise.all([
      prisma.call.count({
        where: callWhere,
      }),
      prisma.call.count({
        where: {
          ...callWhere,
          status: "COMPLETED",
        },
      }),
      prisma.$queryRaw<
        Array<{ completedLeads: number; anyGoalPassedLeads: number }>
      >`
        SELECT
          COUNT(DISTINCT "leadId") FILTER (WHERE status = 'COMPLETED')::int AS "completedLeads",
          COUNT(DISTINCT "leadId") FILTER (WHERE "goalPassed" = true)::int AS "anyGoalPassedLeads"
        FROM "Call"
        WHERE "campaignId" = ${campaignId}
          AND "tenantId" = ${tenantId}
          AND "isDeleted" = false
          ${batchSql}
      `,
    ]);

    if (campaignGoals.length === 0) {
      return {
        campaignId,
        batchId: batchId ?? null,
        totalCalls,
        completedCalls,
        anyGoalPassedCalls: 0,
        overallGoalRate: 0,
        goals: [],
      };
    }

    const completedLeads = leadStatsRows[0]?.completedLeads ?? 0;
    const anyGoalPassedCalls = leadStatsRows[0]?.anyGoalPassedLeads ?? 0;

    // Goal rates count unique leads so multi-attempt Sarvam retries never inflate rates.
    const toCompletedLeadRate = (uniqueLeadCount: number): number =>
      completedLeads > 0
        ? parseFloat(((uniqueLeadCount / completedLeads) * 100).toFixed(1))
        : 0;

    const overallGoalRate = toCompletedLeadRate(anyGoalPassedCalls);

    const goalGroupCounts = await prisma.$queryRaw<
      Array<{ campaignGoalId: string; reachedLeads: number }>
    >`
      SELECT
        cgr."campaignGoalId" AS "campaignGoalId",
        COUNT(DISTINCT c."leadId")::int AS "reachedLeads"
      FROM "CallGoalResult" cgr
      JOIN "Call" c ON c.id = cgr."callId"
      JOIN "CampaignGoal" cg ON cg.id = cgr."campaignGoalId"
      WHERE cg."campaignId" = ${campaignId}
        AND c."campaignId" = ${campaignId}
        AND c."tenantId" = ${tenantId}
        AND c."isDeleted" = false
        ${callBatchSql}
      GROUP BY cgr."campaignGoalId"
    `;

    const countMap = new Map<string, number>();
    for (const group of goalGroupCounts) {
      countMap.set(group.campaignGoalId, group.reachedLeads);
    }

    const goals: CampaignGoalMetricItem[] = campaignGoals.map((goal) => {
      const reachedCalls = countMap.get(goal.id) ?? 0;

      return {
        goalId: goal.id,
        displayName: goal.displayName,
        outputVariableName: goal.outputVariableName,
        expectedValue: goal.expectedValue,
        reachedCalls,
        totalCalls,
        achievementRate: toCompletedLeadRate(reachedCalls),
      };
    });

    return {
      campaignId,
      batchId: batchId ?? null,
      totalCalls,
      completedCalls,
      anyGoalPassedCalls,
      overallGoalRate,
      goals,
    };
  }

  async findAssistantWithAgent(
    tenantId: string,
    assistantId: string,
  ): Promise<AssistantWithAgentData | null> {
    const assistant = await prisma.assistant.findFirst({
      where: { id: assistantId, tenantId, isDeleted: false },
      select: {
        id: true,
        name: true,
        platformAgent: {
          select: {
            id: true,
            bolnaId: true,
            requiredVariables: true,
          },
        },
      },
    });

    if (!assistant) return null;

    return {
      id: assistant.id,
      name: assistant.name,
      platformAgent: {
        id: assistant.platformAgent.id,
        bolnaId: assistant.platformAgent.bolnaId,
        requiredVariables: assistant.platformAgent.requiredVariables as
          RequiredVariable[] | null,
      },
    };
  }

  async findSarvamAgentWithApiKey(
    tenantId: string,
    sarvamAgentId: string,
  ): Promise<SarvamAgentWithApiKeyData | null> {
    const agent = await prisma.sarvamAgent.findFirst({
      where: {
        id: sarvamAgentId,
        status: "ACTIVE",
        allowTenantVisible: true,
        apiKey: {
          tenantId,
          isActive: true,
        },
      },
      include: {
        apiKey: true,
        goals: {
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        },
        overrides: {
          where: { tenantId },
        },
      },
    });

    if (!agent) return null;

    return {
      id: agent.id,
      name: agent.name,
      appId: agent.appId,
      appVersion: agent.appVersion,
      attemptsPerSecond: agent.attemptsPerSecond,
      welcomeMessage: agent.welcomeMessage,
      agentVariables: agent.agentVariables,
      connectionConfigs: agent.connectionConfigs,
      retryConfig: agent.retryConfig,
      allowedSchedule: agent.allowedSchedule,
      allowTenantVisible: agent.allowTenantVisible,
      status: agent.status,
      apiKey: {
        id: agent.apiKey.id,
        tenantId: agent.apiKey.tenantId,
        apiKeyEncrypted: agent.apiKey.apiKeyEncrypted,
        workspaceId: agent.apiKey.workspaceId,
        organizationId: agent.apiKey.organizationId,
        isActive: agent.apiKey.isActive,
      },
      overrides: agent.overrides,
      goals: (agent.goals || []).map((g) => ({
        id: g.id,
        outputVariableName: g.outputVariableName,
        expectedValue: g.expectedValue,
        displayName: g.displayName,
      })),
    };
  }

  async resolveAssistantForPlatformAgent(
    tenantId: string,
    platformAgentId: string,
  ): Promise<AssistantWithAgentData | null> {
    const existing = await prisma.assistant.findFirst({
      where: {
        tenantId,
        platformAgentId,
        isDeleted: false,
      },
      include: {
        platformAgent: {
          select: {
            id: true,
            bolnaId: true,
            requiredVariables: true,
          },
        },
      },
    });

    if (existing) {
      return {
        id: existing.id,
        name: existing.name,
        platformAgent: {
          id: existing.platformAgent.id,
          bolnaId: existing.platformAgent.bolnaId,
          requiredVariables: existing.platformAgent.requiredVariables as
            RequiredVariable[] | null,
        },
      };
    }

    const platformAgent = await prisma.platformAgent.findFirst({
      where: {
        id: platformAgentId,
        isActive: true,
      },
    });

    if (!platformAgent) {
      return null;
    }

    const created = await prisma.assistant.create({
      data: {
        tenantId,
        platformAgentId,
        name: platformAgent.name,
        config: platformAgent.defaultConfig as any,
      },
      include: {
        platformAgent: {
          select: {
            id: true,
            bolnaId: true,
            requiredVariables: true,
          },
        },
      },
    });

    return {
      id: created.id,
      name: created.name,
      platformAgent: {
        id: created.platformAgent.id,
        bolnaId: created.platformAgent.bolnaId,
        requiredVariables: created.platformAgent.requiredVariables as
          RequiredVariable[] | null,
      },
    };
  }

  async softDelete(
    tenantId: string,
    campaignId: string,
  ): Promise<{
    archivedCalls: number;
    archivedLeads: number;
    archivedBatches: number;
  }> {
    const now = new Date();

    const [, batchResult, leadResult, callResult] = await prisma.$transaction([
      // 1. Archive campaign
      prisma.campaign.update({
        where: { id: campaignId, tenantId },
        data: { isDeleted: true, deletedAt: now },
      }),
      // 2. Cascade to batches
      prisma.leadBatch.updateMany({
        where: { campaignId, tenantId, isDeleted: false },
        data: { isDeleted: true, deletedAt: now },
      }),
      // 3. Cascade to leads
      prisma.lead.updateMany({
        where: { campaignId, tenantId, isDeleted: false },
        data: { isDeleted: true, deletedAt: now },
      }),
      // 4. Cascade to calls
      prisma.call.updateMany({
        where: { campaignId, tenantId, isDeleted: false },
        data: { isDeleted: true, deletedAt: now },
      }),
    ]);

    return {
      archivedBatches: batchResult.count,
      archivedLeads: leadResult.count,
      archivedCalls: callResult.count,
    };
  }

  async restore(
    tenantId: string,
    campaignId: string,
  ): Promise<{
    restoredCalls: number;
    restoredLeads: number;
    restoredBatches: number;
  }> {
    const [, batchResult, leadResult, callResult] = await prisma.$transaction([
      // 1. Restore campaign
      prisma.campaign.update({
        where: { id: campaignId, tenantId },
        data: { isDeleted: false, deletedAt: null },
      }),
      // 2. Cascade restore batches
      prisma.leadBatch.updateMany({
        where: { campaignId, tenantId, isDeleted: true },
        data: { isDeleted: false, deletedAt: null },
      }),
      // 3. Cascade restore leads
      prisma.lead.updateMany({
        where: { campaignId, tenantId, isDeleted: true },
        data: { isDeleted: false, deletedAt: null },
      }),
      // 4. Cascade restore calls
      prisma.call.updateMany({
        where: { campaignId, tenantId, isDeleted: true },
        data: { isDeleted: false, deletedAt: null },
      }),
    ]);

    return {
      restoredBatches: batchResult.count,
      restoredLeads: leadResult.count,
      restoredCalls: callResult.count,
    };
  }

  private toEntityData(
    campaign: {
      id: string;
      name: string;
      description: string | null;
      imageUrl?: string | null;
      status: string;
      tenantId: string;
      assistantId?: string | null;
      sarvamAgentId?: string | null;
      provider?: string | null;
      sarvamCampaignId?: string | null;
      sarvamStatus?: string | null;
      startTimestamp?: Date | null;
      endTimestamp?: Date | null;
      allowedSchedule?: unknown;
      variables: unknown;
      defaultRetryConfig: unknown;
      startedAt: Date | null;
      completedAt: Date | null;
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
  ): CampaignEntityData {
    return {
      id: campaign.id,
      name: campaign.name,
      description: campaign.description,
      imageUrl: campaign.imageUrl ?? null,
      status: campaign.status as CampaignStatus,
      tenantId: campaign.tenantId,
      assistantId: campaign.assistantId ?? null,
      sarvamAgentId: campaign.sarvamAgentId ?? null,
      provider: (campaign.provider as VoiceProvider) ?? "BOLNA",
      sarvamCampaignId: campaign.sarvamCampaignId ?? null,
      startTimestamp: campaign.startTimestamp ?? null,
      endTimestamp: campaign.endTimestamp ?? null,
      allowedSchedule: campaign.allowedSchedule as Record<string, unknown> | null,
      variables: campaign.variables as Record<string, string> | null,
      defaultRetryConfig: campaign.defaultRetryConfig as Record<
        string,
        unknown
      > | null,
      totalLeads: counts?.totalLeads ?? 0,
      calledLeads: counts?.calledLeads ?? 0,
      completedLeads: counts?.completedLeads ?? 0,
      failedLeads: counts?.failedLeads ?? 0,
      startedAt: campaign.startedAt,
      completedAt: campaign.completedAt,
      createdAt: campaign.createdAt,
      updatedAt: campaign.updatedAt,
      isDeleted: campaign.isDeleted,
      deletedAt: campaign.deletedAt,
    };
  }
}
