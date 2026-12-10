import { describe, it, expect, vi, beforeEach } from "vitest";
import { EnqueueBatchUploadUseCase } from "../application/use-cases/enqueue-batch-upload.use-case";
import {
  CampaignNotEligibleForUploadError,
  CampaignNotFoundError,
  CampaignStoppedForLowBalanceError,
  RetryConfigNotAllowedError,
} from "../../campaigns/domain/errors/campaign.errors";
import type { BatchRepository } from "../application/interfaces/batch-repository.interface";
import type { CampaignRepository } from "../../campaigns/application/interfaces/campaign-repository.interface";
import type { PlanRepository } from "../../plans/application/interfaces/plan-repository.interface";
import type { FileStorageProvider } from "../../../shared/config/external/storage/file-storage.interface";
import { getQueue } from "../../../shared/config/external/queue/queue.factory";

vi.mock("../../../shared/config/external/queue/queue.factory", () => ({
  getQueue: vi.fn().mockReturnValue({
    add: vi.fn().mockResolvedValue({ id: "job-1" }),
    getJobs: vi.fn().mockResolvedValue([]),
    getActiveCount: vi.fn().mockResolvedValue(0),
    getWaitingCount: vi.fn().mockResolvedValue(0),
  }),
}));

describe("EnqueueBatchUploadUseCase (Phase 1 Lifecycle Guards)", () => {
  let useCase: EnqueueBatchUploadUseCase;
  let mockBatchRepo: any;
  let mockCampaignRepo: any;
  let mockPlanRepo: any;
  let mockStorage: any;

  const tenantId = "tenant-1";
  const campaignId = "camp-sarvam-1";

  beforeEach(() => {
    vi.clearAllMocks();

    mockBatchRepo = {
      create: vi.fn().mockResolvedValue({ id: "batch-1", status: "PROCESSING" }),
      updateRawFileUrl: vi.fn().mockResolvedValue(undefined),
      delete: vi.fn().mockResolvedValue(undefined),
      getBatchSequenceNumber: vi.fn().mockResolvedValue(1),
      update: vi.fn().mockResolvedValue({ id: "batch-1", status: "PROCESSING" }),
    };

    mockCampaignRepo = {
      findByIdWithRelations: vi.fn(),
      hasLowBalanceStoppedLeads: vi.fn().mockResolvedValue(false),
      reopenCampaignForNewBatch: vi.fn().mockResolvedValue(true),
      countActiveCampaignsAtTime: vi.fn().mockResolvedValue(0),
      countActiveCampaigns: vi.fn().mockResolvedValue(0),
      updateStatus: vi.fn().mockResolvedValue({ id: campaignId }),
    };

    mockPlanRepo = {
      getActivePlanForTenant: vi.fn().mockResolvedValue({
        id: "plan-1",
        status: "ACTIVE",
        isTrial: false,
        maxActiveCampaigns: 5,
        maxLeadsPerBatch: 1000,
      }),
      countRunningCampaigns: vi.fn().mockResolvedValue(0),
    };

    mockStorage = {
      uploadBuffer: vi.fn().mockResolvedValue("https://storage.example.com/raw.csv"),
    };

    useCase = new EnqueueBatchUploadUseCase(
      mockBatchRepo as unknown as BatchRepository,
      mockCampaignRepo as unknown as CampaignRepository,
      mockPlanRepo as unknown as PlanRepository,
      mockStorage as unknown as FileStorageProvider,
    );
  });

  it("allows upload when Sarvam campaign is COMPLETED but endTimestamp is in the future, and reactivates campaign", async () => {
    mockCampaignRepo.findByIdWithRelations.mockResolvedValue({
      id: campaignId,
      tenantId,
      provider: "SARVAM",
      status: "COMPLETED",
      sarvamStatus: "paused",
      sarvamAgentId: "agent-1",
      endTimestamp: new Date(Date.now() + 86400000), // 1 day in future
    });

    const input = {
      tenantId,
      campaignId,
      fileBuffer: Buffer.from("Contact Number\n+919876543210"),
      fileName: "leads.csv",
      termsAccepted: true,
      termsVersion: "1.0",
      runImmediately: true,
    };

    const result = await useCase.execute(input);

    expect(result).toEqual({
      batchId: "batch-1",
      status: "PROCESSING",
      message: "Your file is being processed. You'll see the leads appear shortly.",
    });
    expect(mockCampaignRepo.reopenCampaignForNewBatch).toHaveBeenCalledWith(
      campaignId,
      { startedAt: expect.any(Date) },
    );
    expect(mockCampaignRepo.updateStatus).not.toHaveBeenCalled();
  });

  it("throws CampaignNotEligibleForUploadError when Sarvam campaign is CANCELLED", async () => {
    mockCampaignRepo.findByIdWithRelations.mockResolvedValue({
      id: campaignId,
      tenantId,
      provider: "SARVAM",
      status: "CANCELLED",
      sarvamAgentId: "agent-1",
    });

    const input = {
      tenantId,
      campaignId,
      fileBuffer: Buffer.from("Contact Number\n+919876543210"),
      fileName: "leads.csv",
      termsAccepted: true,
      termsVersion: "1.0",
    };

    await expect(useCase.execute(input)).rejects.toThrow(
      CampaignNotEligibleForUploadError,
    );
    await expect(useCase.execute(input)).rejects.toThrow(
      "Cannot upload batches to a cancelled campaign.",
    );
  });

  it("throws CampaignNotEligibleForUploadError with 'Cannot upload batches to an ended campaign.' when Sarvam campaign endTimestamp is in the past", async () => {
    mockCampaignRepo.findByIdWithRelations.mockResolvedValue({
      id: campaignId,
      tenantId,
      provider: "SARVAM",
      status: "RUNNING",
      sarvamAgentId: "agent-1",
      endTimestamp: new Date(Date.now() - 60000), // 1 minute ago
    });

    const input = {
      tenantId,
      campaignId,
      fileBuffer: Buffer.from("Contact Number\n+919876543210"),
      fileName: "leads.csv",
      termsAccepted: true,
      termsVersion: "1.0",
    };

    await expect(useCase.execute(input)).rejects.toThrow(
      CampaignNotEligibleForUploadError,
    );
    await expect(useCase.execute(input)).rejects.toThrow(
      "Cannot upload batches to an ended campaign.",
    );
  });

  it("throws CampaignNotEligibleForUploadError with 'Cannot upload batches to an ended campaign.' when Sarvam sarvamStatus is ended", async () => {
    mockCampaignRepo.findByIdWithRelations.mockResolvedValue({
      id: campaignId,
      tenantId,
      provider: "SARVAM",
      status: "COMPLETED",
      sarvamStatus: "ended",
      sarvamAgentId: "agent-1",
      endTimestamp: new Date(Date.now() + 86400000),
    });

    const input = {
      tenantId,
      campaignId,
      fileBuffer: Buffer.from("Contact Number\n+919876543210"),
      fileName: "leads.csv",
      termsAccepted: true,
      termsVersion: "1.0",
    };

    await expect(useCase.execute(input)).rejects.toThrow(
      CampaignNotEligibleForUploadError,
    );
    await expect(useCase.execute(input)).rejects.toThrow(
      "Cannot upload batches to an ended campaign.",
    );
  });

  it("allows upload when Sarvam campaign is active and not expired", async () => {
    mockCampaignRepo.findByIdWithRelations.mockResolvedValue({
      id: campaignId,
      tenantId,
      provider: "SARVAM",
      status: "RUNNING",
      sarvamAgentId: "agent-1",
      endTimestamp: new Date(Date.now() + 86400000), // 1 day in the future
    });

    const input = {
      tenantId,
      campaignId,
      fileBuffer: Buffer.from("Contact Number\n+919876543210"),
      fileName: "leads.csv",
      termsAccepted: true,
      termsVersion: "1.0",
    };

    const result = await useCase.execute(input);

    expect(result).toEqual({
      batchId: "batch-1",
      status: "PROCESSING",
      message: "Your file is being processed. You'll see the leads appear shortly.",
    });
    expect(mockBatchRepo.create).toHaveBeenCalled();
  });

  it("does not apply Sarvam eligibility checks to Bolna campaigns", async () => {
    mockCampaignRepo.findByIdWithRelations.mockResolvedValue({
      id: "camp-bolna-1",
      tenantId,
      provider: "BOLNA",
      status: "PAUSED",
      assistant: { id: "asst-1" },
      endTimestamp: new Date(Date.now() - 60000),
    });

    const input = {
      tenantId,
      campaignId: "camp-bolna-1",
      fileBuffer: Buffer.from("Contact Number\n+919876543210"),
      fileName: "leads.csv",
      termsAccepted: true,
      termsVersion: "1.0",
    };

    const result = await useCase.execute(input);
    expect(result.status).toBe("PROCESSING");
  });

  it("reopens a normal COMPLETED Bolna campaign when a new batch is uploaded", async () => {
    mockCampaignRepo.findByIdWithRelations.mockResolvedValue({
      id: "camp-bolna-completed",
      tenantId,
      provider: "BOLNA",
      status: "COMPLETED",
      assistant: { id: "asst-1" },
      startedAt: new Date("2025-01-01T00:00:00.000Z"),
    });

    const input = {
      tenantId,
      campaignId: "camp-bolna-completed",
      fileBuffer: Buffer.from("Contact Number\n+919876543210"),
      fileName: "leads.csv",
      termsAccepted: true,
      termsVersion: "1.0",
      runImmediately: true,
    };

    await useCase.execute(input);

    expect(mockCampaignRepo.reopenCampaignForNewBatch).toHaveBeenCalledWith(
      "camp-bolna-completed",
      { startedAt: null },
    );
    expect(mockCampaignRepo.updateStatus).not.toHaveBeenCalled();
  });

  it("refuses a new batch for an enforcement-stopped campaign", async () => {
    mockCampaignRepo.findByIdWithRelations.mockResolvedValue({
      id: "camp-bolna-completed",
      tenantId,
      provider: "BOLNA",
      status: "COMPLETED",
      assistant: { id: "asst-1" },
    });
    mockCampaignRepo.hasLowBalanceStoppedLeads.mockResolvedValue(true);

    const input = {
      tenantId,
      campaignId: "camp-bolna-completed",
      fileBuffer: Buffer.from("Contact Number\n+919876543210"),
      fileName: "leads.csv",
      termsAccepted: true,
      termsVersion: "1.0",
      runImmediately: true,
    };

    await expect(useCase.execute(input)).rejects.toThrow(
      CampaignStoppedForLowBalanceError,
    );
    expect(mockBatchRepo.create).not.toHaveBeenCalled();
    expect(mockCampaignRepo.reopenCampaignForNewBatch).not.toHaveBeenCalled();
  });

  it("Upload + Run now reopens a completed campaign and queues the new batch for execution", async () => {
    mockCampaignRepo.findByIdWithRelations.mockResolvedValue({
      id: "camp-bolna-completed",
      tenantId,
      provider: "BOLNA",
      status: "COMPLETED",
      assistant: { id: "asst-1" },
      startedAt: new Date("2025-01-01T00:00:00.000Z"),
    });

    await useCase.execute({
      tenantId,
      campaignId: "camp-bolna-completed",
      fileBuffer: Buffer.from("Contact Number\n+919876543210"),
      fileName: "leads.csv",
      termsAccepted: true,
      termsVersion: "1.0",
      runImmediately: true,
    });

    expect(mockBatchRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        tenantId,
        campaignId: "camp-bolna-completed",
        fileName: "leads.csv",
      }),
    );
    expect(mockCampaignRepo.reopenCampaignForNewBatch).toHaveBeenCalledWith(
      "camp-bolna-completed",
      { startedAt: null },
    );
    expect(mockCampaignRepo.updateStatus).not.toHaveBeenCalled();

    const queue = vi.mocked(getQueue)("batch-processing");
    expect(queue.add).toHaveBeenCalledWith(
      "process-batch",
      expect.objectContaining({
        batchId: "batch-1",
        tenantId,
        campaignId: "camp-bolna-completed",
        runImmediately: true,
        scheduledAt: expect.any(String),
      }),
      expect.objectContaining({ jobId: "batch:batch-1" }),
    );
  });

  it("persists resolved Sarvam retryConfig on LeadBatch and enqueues it in job when retryAutomation is enabled", async () => {
    mockPlanRepo.getActivePlanForTenant.mockResolvedValue({
      id: "plan-1",
      status: "ACTIVE",
      isTrial: false,
      maxActiveCampaigns: 5,
      maxLeadsPerBatch: 1000,
      retryAutomation: true,
    });
    mockCampaignRepo.findByIdWithRelations.mockResolvedValue({
      id: campaignId,
      tenantId,
      provider: "SARVAM",
      status: "RUNNING",
      sarvamStatus: "active",
      sarvamAgentId: "agent-1",
      defaultRetryConfig: { enabled: false, max_retries: 0 },
    });

    const batchRetryConfig = {
      enabled: true,
      max_retries: 3,
      retry_interval_minutes: 15,
      retry_on: {
        busy: { enabled: true },
        no_answer: { enabled: true },
      },
    };

    await useCase.execute({
      tenantId,
      campaignId,
      fileBuffer: Buffer.from("Contact Number\n+919876543210"),
      fileName: "leads.csv",
      termsAccepted: true,
      termsVersion: "1.0",
      retryConfig: batchRetryConfig,
    });

    expect(mockBatchRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        provider: "SARVAM",
        retryConfig: expect.objectContaining({
          enabled: true,
          max_retries: 3,
          retry_interval_minutes: 15,
        }),
      }),
    );

    const queue = vi.mocked(getQueue)("batch-processing");
    expect(queue.add).toHaveBeenCalledWith(
      "process-batch",
      expect.objectContaining({
        retryConfig: expect.objectContaining({
          enabled: true,
          max_retries: 3,
        }),
      }),
      expect.any(Object),
    );
  });

  it("throws RetryConfigNotAllowedError when Sarvam batch enables retries on a plan without retryAutomation", async () => {
    mockPlanRepo.getActivePlanForTenant.mockResolvedValue({
      id: "plan-1",
      status: "ACTIVE",
      isTrial: false,
      maxActiveCampaigns: 5,
      maxLeadsPerBatch: 1000,
      retryAutomation: false,
    });
    mockCampaignRepo.findByIdWithRelations.mockResolvedValue({
      id: campaignId,
      tenantId,
      provider: "SARVAM",
      status: "RUNNING",
      sarvamStatus: "active",
      sarvamAgentId: "agent-1",
    });

    await expect(
      useCase.execute({
        tenantId,
        campaignId,
        fileBuffer: Buffer.from("Contact Number\n+919876543210"),
        fileName: "leads.csv",
        termsAccepted: true,
        termsVersion: "1.0",
        retryConfig: {
          enabled: true,
          max_retries: 2,
        },
      }),
    ).rejects.toThrow(RetryConfigNotAllowedError);
    expect(mockStorage.uploadBuffer).not.toHaveBeenCalled();
    expect(mockBatchRepo.create).not.toHaveBeenCalled();
  });

  it("inherits campaign defaultRetryConfig onto LeadBatch but enqueues retryConfig: null when omitted on Sarvam batch upload", async () => {
    const campaignDefault = {
      enabled: true,
      max_retries: 2,
      retry_interval_minutes: 10,
      retry_on: { busy: { enabled: true } },
    };
    mockPlanRepo.getActivePlanForTenant.mockResolvedValue({
      id: "plan-1",
      status: "ACTIVE",
      isTrial: false,
      maxActiveCampaigns: 5,
      maxLeadsPerBatch: 1000,
      retryAutomation: true,
    });
    mockCampaignRepo.findByIdWithRelations.mockResolvedValue({
      id: campaignId,
      tenantId,
      provider: "SARVAM",
      status: "RUNNING",
      sarvamStatus: "active",
      sarvamAgentId: "agent-1",
      defaultRetryConfig: campaignDefault,
    });

    await useCase.execute({
      tenantId,
      campaignId,
      fileBuffer: Buffer.from("Contact Number\n+919876543210"),
      fileName: "leads.csv",
      termsAccepted: true,
      termsVersion: "1.0",
    });

    expect(mockBatchRepo.create).toHaveBeenCalledWith(
      expect.objectContaining({
        retryConfig: campaignDefault,
      }),
    );

    const queue = vi.mocked(getQueue)("batch-processing");
    expect(queue.add).toHaveBeenCalledWith(
      "process-batch",
      expect.objectContaining({
        retryConfig: null,
      }),
      expect.any(Object),
    );
  });
});
