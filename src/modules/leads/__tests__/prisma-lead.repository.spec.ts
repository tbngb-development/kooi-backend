import { describe, it, expect, vi, beforeEach } from "vitest";
import prisma from "../../../shared/config/database/prisma";
import { PrismaLeadRepository } from "../infrastructure/repositories/prisma-lead.repository";

vi.mock("../../../shared/config/database/prisma", () => ({
  default: {
    lead: {
      findFirst: vi.fn(),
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
