import { describe, it, expect, vi, beforeEach } from "vitest";
import { GetCampaignGoalMetricsUseCase } from "../application/use-cases/get-campaign-goal-metrics.use-case";
import type { CampaignRepository } from "../application/interfaces/campaign-repository.interface";
import type { CampaignGoalMetricsResult } from "../application/dto/campaign.dto";
import { PrismaCampaignRepository } from "../infrastructure/repositories/prisma-campaign.repository";
import { BatchNotFoundError } from "../../batches/domain/errors/batch.errors";
import { CampaignNotFoundError } from "../domain/errors/campaign.errors";
import prisma from "../../../shared/config/database/prisma";

vi.mock("../../../shared/config/database/prisma", () => ({
  default: {
    campaign: {
      findFirst: vi.fn(),
    },
    leadBatch: {
      findFirst: vi.fn(),
    },
    campaignGoal: {
      findMany: vi.fn(),
    },
    call: {
      count: vi.fn(),
    },
    $queryRaw: vi.fn(),
  },
}));

describe("Phase 5: Campaign Goal Analytics API Suite", () => {
  let useCase: GetCampaignGoalMetricsUseCase;
  let mockCampaignRepo: CampaignRepository;

  const tenantId = "tenant-uuid-1";
  const campaignId = "campaign-uuid-1";
  const batchId = "batch-uuid-1";

  const expectedResult: CampaignGoalMetricsResult = {
    campaignId,
    batchId,
    totalCalls: 100,
    completedCalls: 80,
    anyGoalPassedCalls: 45,
    overallGoalRate: 56.3,
    goals: [
      {
        goalId: "goal-uuid-1",
        displayName: "is_qualified",
        outputVariableName: "is_qualified",
        expectedValue: "yes",
        reachedCalls: 36,
        totalCalls: 100,
        achievementRate: 45.0,
      },
      {
        goalId: "goal-uuid-2",
        displayName: "Site Visit Requested",
        outputVariableName: "site_visit",
        expectedValue: "yes",
        reachedCalls: 20,
        totalCalls: 100,
        achievementRate: 25.0,
      },
    ],
  };

  beforeEach(() => {
    vi.clearAllMocks();
    mockCampaignRepo = {
      getCampaignGoalMetrics: vi.fn().mockResolvedValue(expectedResult),
    } as unknown as CampaignRepository;

    useCase = new GetCampaignGoalMetricsUseCase(mockCampaignRepo);
  });

  it("delegates to campaignRepo with tenantId, campaignId, and optional batchId", async () => {
    const result = await useCase.execute({
      tenantId,
      campaignId,
      batchId,
    });

    expect(mockCampaignRepo.getCampaignGoalMetrics).toHaveBeenCalledWith(
      tenantId,
      campaignId,
      batchId,
    );
    expect(result).toEqual(expectedResult);
    expect(result.goals).toHaveLength(2);
    expect(result.completedCalls).toBe(80);
    expect(result.overallGoalRate).toBe(56.3);
  });

  it("handles empty goals gracefully without error", async () => {
    const emptyResult: CampaignGoalMetricsResult = {
      campaignId,
      batchId: null,
      totalCalls: 50,
      completedCalls: 40,
      anyGoalPassedCalls: 0,
      overallGoalRate: 0,
      goals: [],
    };

    vi.mocked(mockCampaignRepo.getCampaignGoalMetrics).mockResolvedValue(emptyResult);

    const result = await useCase.execute({
      tenantId,
      campaignId,
    });

    expect(result.goals).toHaveLength(0);
    expect(result.completedCalls).toBe(40);
    expect(result.overallGoalRate).toBe(0);
  });
});

describe("PrismaCampaignRepository.getCampaignGoalMetrics", () => {
  const repo = new PrismaCampaignRepository();
  const tenantId = "tenant-uuid-1";
  const campaignId = "campaign-uuid-1";
  const batchId = "batch-uuid-1";

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("computes goal rates using unique completed leads while keeping totalCalls and completedCalls per attempt", async () => {
    vi.mocked(prisma.campaign.findFirst).mockResolvedValueOnce({ id: campaignId } as never);
    vi.mocked(prisma.leadBatch.findFirst).mockResolvedValueOnce({ id: batchId } as never);
    vi.mocked(prisma.campaignGoal.findMany).mockResolvedValueOnce([
      {
        id: "goal-qualified",
        displayName: "is_qualified",
        outputVariableName: "is_qualified",
        expectedValue: "true",
        agentGoal: { sortOrder: 0 },
      } as never,
    ]);
    vi.mocked(prisma.call.count)
      .mockResolvedValueOnce(120) // totalCalls (per attempt)
      .mockResolvedValueOnce(60); // completedCalls (per attempt)
    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce([{ completedLeads: 40, anyGoalPassedLeads: 10 }] as never)
      .mockResolvedValueOnce([
        { campaignGoalId: "goal-qualified", reachedLeads: 10 },
      ] as never);

    const result = await repo.getCampaignGoalMetrics(
      tenantId,
      campaignId,
      batchId,
    );

    expect(prisma.leadBatch.findFirst).toHaveBeenCalledWith({
      where: { id: batchId, campaignId, tenantId, isDeleted: false },
      select: { id: true },
    });
    expect(prisma.call.count).toHaveBeenNthCalledWith(1, {
      where: { campaignId, tenantId, isDeleted: false, batchId },
    });
    expect(prisma.call.count).toHaveBeenNthCalledWith(2, {
      where: {
        campaignId,
        tenantId,
        isDeleted: false,
        batchId,
        status: "COMPLETED",
      },
    });
    expect(result).toEqual({
      campaignId,
      batchId,
      totalCalls: 120,
      completedCalls: 60,
      anyGoalPassedCalls: 10,
      overallGoalRate: 25.0,
      goals: [
        {
          goalId: "goal-qualified",
          displayName: "is_qualified",
          outputVariableName: "is_qualified",
          expectedValue: "true",
          reachedCalls: 10,
          totalCalls: 120,
          achievementRate: 25.0,
        },
      ],
    });
  });

  it("returns zero rates when unique completed leads is zero", async () => {
    vi.mocked(prisma.campaign.findFirst).mockResolvedValueOnce({ id: campaignId } as never);
    vi.mocked(prisma.campaignGoal.findMany).mockResolvedValueOnce([
      {
        id: "goal-qualified",
        displayName: "is_qualified",
        outputVariableName: "is_qualified",
        expectedValue: "true",
        agentGoal: { sortOrder: 0 },
      } as never,
    ]);
    vi.mocked(prisma.call.count)
      .mockResolvedValueOnce(25)
      .mockResolvedValueOnce(0);
    vi.mocked(prisma.$queryRaw)
      .mockResolvedValueOnce([{ completedLeads: 0, anyGoalPassedLeads: 0 }] as never)
      .mockResolvedValueOnce([] as never);

    const result = await repo.getCampaignGoalMetrics(tenantId, campaignId);

    expect(result.totalCalls).toBe(25);
    expect(result.completedCalls).toBe(0);
    expect(result.overallGoalRate).toBe(0);
    expect(result.goals[0].achievementRate).toBe(0);
  });

  it("throws CampaignNotFoundError when campaign does not exist", async () => {
    vi.mocked(prisma.campaign.findFirst).mockResolvedValueOnce(null);

    await expect(
      repo.getCampaignGoalMetrics(tenantId, campaignId),
    ).rejects.toThrow(CampaignNotFoundError);
  });

  it("throws BatchNotFoundError when batchId does not belong to the campaign", async () => {
    vi.mocked(prisma.campaign.findFirst).mockResolvedValueOnce({ id: campaignId } as never);
    vi.mocked(prisma.leadBatch.findFirst).mockResolvedValueOnce(null);

    await expect(
      repo.getCampaignGoalMetrics(tenantId, campaignId, "foreign-batch-id"),
    ).rejects.toThrow(BatchNotFoundError);
  });
});
