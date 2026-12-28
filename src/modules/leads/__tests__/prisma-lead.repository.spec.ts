import { describe, it, expect, vi, beforeEach } from "vitest";
import prisma from "../../../shared/config/database/prisma";
import { PrismaLeadRepository } from "../infrastructure/repositories/prisma-lead.repository";

vi.mock("../../../shared/config/database/prisma", () => ({
  default: {
    lead: {
      findFirst: vi.fn(),
      groupBy: vi.fn(),
      count: vi.fn(),
    },
  },
}));

describe("PrismaLeadRepository.findById", () => {
  const repo = new PrismaLeadRepository();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("maps call startedAt, endedAt, provider, sarvamAttemptId, and callHistory without inventing timestamps", async () => {
    const startedAt = new Date("2026-12-20T10:15:00.000Z");
    const endedAt = new Date("2026-12-20T10:16:30.000Z");
    const createdAt = new Date("2026-12-20T10:14:00.000Z");
    const legacyHistory = [
      {
        attempt_id: "att-1",
        retry_attempt: 0,
        completion_status: "failed",
        executed_at: "2026-12-19T09:00:00.000Z",
        duration: 12,
      },
    ];

    vi.mocked(prisma.lead.findFirst).mockResolvedValueOnce({
      id: "lead-1",
      name: "Asha Rao",
      phone: "+919876543210",
      email: "asha@example.com",
      status: "CALLED",
      stoppedReason: null,
      tenantId: "tenant-1",
      campaignId: "camp-1",
      batchId: "batch-1",
      assistantId: null,
      type: "OUTBOUND",
      source: "CAMPAIGN",
      metadata: { city: "Bengaluru" },
      createdAt,
      updatedAt: createdAt,
      isDeleted: false,
      deletedAt: null,
      contact: { id: "contact-1", doNotCall: false },
      campaign: { id: "camp-1", name: "Winter", description: null, status: "RUNNING" },
      assistant: null,
      batch: { id: "batch-1", fileName: "leads.csv", status: "COMPLETED" },
      calls: [
        {
          id: "call-with-time",
          provider: "SARVAM",
          bolnaCallId: null,
          sarvamAttemptId: "att-2",
          status: "COMPLETED",
          duration: 90,
          cost: 1.5,
          recording: "https://example.com/rec.wav",
          transcript: "Hello",
          summary: "Summary",
          callHistory: legacyHistory,
          startedAt,
          endedAt,
          createdAt,
          callAnalysis: { id: "analysis-1" },
        },
        {
          id: "call-without-time",
          provider: "BOLNA",
          bolnaCallId: "bolna-1",
          sarvamAttemptId: null,
          status: "NO_ANSWER",
          duration: null,
          cost: null,
          recording: null,
          transcript: null,
          summary: null,
          callHistory: null,
          startedAt: null,
          endedAt: null,
          createdAt,
          callAnalysis: null,
        },
      ],
    } as never);

    const result = await repo.findById("tenant-1", "lead-1");

    expect(result).not.toBeNull();
    expect(result?.calls[0]).toMatchObject({
      id: "call-with-time",
      provider: "SARVAM",
      sarvamAttemptId: "att-2",
      startedAt,
      endedAt,
      callHistory: legacyHistory,
      callAnalysis: { id: "analysis-1" },
    });
    expect(result?.calls[1]).toMatchObject({
      id: "call-without-time",
      provider: "BOLNA",
      bolnaCallId: "bolna-1",
      startedAt: null,
      endedAt: null,
      callHistory: null,
      callAnalysis: null,
    });
  });
});

describe("PrismaLeadRepository.getStats", () => {
  const repo = new PrismaLeadRepository();

  beforeEach(() => {
    vi.clearAllMocks();
  });

  it("aggregates grouped Lead.status counts into LeadStatsResult including non-listed statuses in total", async () => {
    vi.mocked(prisma.lead.groupBy).mockResolvedValueOnce([
      { status: "PENDING", _count: 4 },
      { status: "CALLING", _count: 2 },
      { status: "CALLED", _count: 10 },
      { status: "FAILED", _count: 3 },
      { status: "NO_ANSWER", _count: 5 },
      { status: "BUSY", _count: 1 },
      { status: "STOPPED", _count: 2 },
    ] as never);
    vi.mocked(prisma.lead.count).mockResolvedValueOnce(6);

    const stats = await repo.getStats("tenant-1", "camp-1");

    expect(stats).toEqual({
      total: 27,
      pending: 4,
      calling: 2,
      called: 10,
      failed: 3,
      noAnswer: 5,
      doNotCall: 6,
    });

    const expectedWhere = {
      tenantId: "tenant-1",
      isDeleted: false,
      campaignId: "camp-1",
    };

    expect(prisma.lead.groupBy).toHaveBeenCalledTimes(1);
    expect(prisma.lead.groupBy).toHaveBeenCalledWith({
      by: ["status"],
      where: expectedWhere,
      _count: true,
    });
    expect(prisma.lead.count).toHaveBeenCalledTimes(1);
    expect(prisma.lead.count).toHaveBeenCalledWith({
      where: { ...expectedWhere, contact: { doNotCall: true } },
    });
  });

  it("omits campaignId filter when not provided and defaults missing statuses to zero", async () => {
    vi.mocked(prisma.lead.groupBy).mockResolvedValueOnce([
      { status: "PENDING", _count: 3 },
    ] as never);
    vi.mocked(prisma.lead.count).mockResolvedValueOnce(0);

    const stats = await repo.getStats("tenant-1");

    expect(stats).toEqual({
      total: 3,
      pending: 3,
      calling: 0,
      called: 0,
      failed: 0,
      noAnswer: 0,
      doNotCall: 0,
    });

    const expectedWhere = {
      tenantId: "tenant-1",
      isDeleted: false,
    };

    expect(prisma.lead.groupBy).toHaveBeenCalledWith({
      by: ["status"],
      where: expectedWhere,
      _count: true,
    });
    expect(prisma.lead.count).toHaveBeenCalledWith({
      where: { ...expectedWhere, contact: { doNotCall: true } },
    });
  });

  it("returns all zeros when no leads match (e.g. empty or foreign-tenant campaign)", async () => {
    vi.mocked(prisma.lead.groupBy).mockResolvedValueOnce([] as never);
    vi.mocked(prisma.lead.count).mockResolvedValueOnce(0);

    const stats = await repo.getStats("tenant-1", "other-tenant-camp");

    expect(stats).toEqual({
      total: 0,
      pending: 0,
      calling: 0,
      called: 0,
      failed: 0,
      noAnswer: 0,
      doNotCall: 0,
    });
  });
});
