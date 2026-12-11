import { describe, it, expect, vi, beforeEach } from "vitest";
import { BatchProcessingWorker } from "../infrastructure/jobs/batch-processing.worker";
import { AppError } from "../../../shared/errors/app.error";
import { env } from "../../../shared/config/env";
import type { BatchRepository } from "../application/interfaces/batch-repository.interface";
import type { CampaignRepository } from "../../campaigns/application/interfaces/campaign-repository.interface";
import type { PlanRepository } from "../../plans/application/interfaces/plan-repository.interface";
import type { BolnaBatchProvider } from "../application/interfaces/bolna-batch-provider.interface";
import type { IPhoneNumberRepository } from "../../phone-numbers/application/interfaces/phone-number-repository.interface";
import type { ISarvamCohortClient } from "../application/interfaces/sarvam-cohort-client.interface";
import type { ISarvamApiKeyEncryptionService } from "../../sarvam-api-keys/application/interfaces/sarvam-api-key-encryption.interface";
import type { FileStorageProvider } from "../../../shared/config/external/storage/file-storage.interface";
import axios from "axios";

vi.mock("axios");
vi.mock("../../../shared/utils/tenant-freeze.guard", () => ({
  assertTenantNotFrozen: vi.fn().mockResolvedValue(undefined),
}));

describe("BatchProcessingWorker (Sarvam Flow)", () => {
  let worker: BatchProcessingWorker;
  let mockBatchRepo: BatchRepository;
  let mockCampaignRepo: CampaignRepository;
  let mockPlanRepo: PlanRepository;
  let mockBolnaProvider: BolnaBatchProvider;
  let mockPhoneNumberRepo: IPhoneNumberRepository;
  let mockSarvamCohortClient: ISarvamCohortClient;
  let mockSarvamEncryptionService: ISarvamApiKeyEncryptionService;
  let mockStorage: FileStorageProvider;

  const tenantId = "tenant-sarvam-1";
  const campaignId = "camp-sarvam-1";
  const batchId = "batch-sarvam-1";
  const sarvamAgentId = "agent-sarvam-1";
  const sarvamCampaignId = "sarvam-camp-external-1";

  beforeEach(() => {
    vi.clearAllMocks();

    mockBatchRepo = {
      findById: vi.fn().mockResolvedValue({
        id: batchId,
        tenantId,
        campaignId,
        name: "Test Sarvam Batch",
        fileName: "leads.csv",
        provider: "SARVAM",
        status: "PROCESSING",
      } as any),
      updateProgress: vi.fn().mockResolvedValue(undefined),
      findExistingPhones: vi.fn().mockResolvedValue([]),
      reassignCampaignLeadsToBatch: vi.fn().mockResolvedValue(undefined),
      createLeads: vi.fn().mockResolvedValue(2),
      findPendingLeads: vi.fn().mockResolvedValue([
        {
          id: "lead-1",
          name: "Aarav Sharma",
          phone: "+919876543210",
          email: null,
          company: null,
          metadata: { account_number: "ACC-101" },
        },
        {
          id: "lead-2",
          name: "Diya Verma",
          phone: "+919876543211",
          email: null,
          company: null,
          metadata: { account_number: "ACC-102" },
        },
      ]),
      getBatchSequenceNumber: vi.fn().mockResolvedValue(1),
      update: vi.fn().mockResolvedValue({} as any),
      updateProcessingError: vi.fn().mockResolvedValue(undefined),
      recalculateCampaignStats: vi.fn().mockResolvedValue(undefined),
      markPendingLeadsAsStopped: vi.fn().mockResolvedValue(2),
    } as unknown as BatchRepository;

    mockCampaignRepo = {
      findByIdWithRelations: vi.fn().mockResolvedValue({
        id: campaignId,
        tenantId,
        name: "Sarvam Q1 Campaign",
        provider: "SARVAM",
        status: "SCHEDULED",
        sarvamAgentId,
        sarvamCampaignId,
        variables: {},
      } as any),
      findSarvamAgentWithApiKey: vi.fn().mockResolvedValue({
        id: sarvamAgentId,
        name: "Support Agent",
        appId: "sarvam-app-1",
        appVersion: 1,
        agentVariables: [
          {
            key: "customer_name",
            defaultValue: "",
            isTenantVisible: true,
            isTenantEditable: true,
          },
          {
            key: "account_number",
            defaultValue: "",
            isTenantVisible: true,
            isTenantEditable: true,
          },
        ],
        apiKey: {
          id: "key-1",
          tenantId,
          apiKeyEncrypted: "encrypted-key",
          workspaceId: "ws-1",
          organizationId: "org-1",
          isActive: true,
        },
        overrides: [],
      } as any),
      updateStatus: vi.fn().mockResolvedValue({} as any),
      hasLowBalanceStoppedLeads: vi.fn().mockResolvedValue(false),
      reopenCampaignForNewBatch: vi.fn().mockResolvedValue(true),
      countActiveCampaignsForAgent: vi.fn().mockResolvedValue(0),
    } as unknown as CampaignRepository;

    mockPlanRepo = {
      getActivePlanForTenant: vi.fn().mockResolvedValue({
        id: "plan-1",
        status: "ACTIVE",
        isTrial: false,
        maxLeadsPerBatch: null,
      } as any),
    } as unknown as PlanRepository;

    mockBolnaProvider = {
      createBatch: vi.fn(),
      scheduleBatch: vi.fn(),
    } as unknown as BolnaBatchProvider;

    mockPhoneNumberRepo = {
      findOutboundPhoneNumbers: vi.fn().mockResolvedValue([]),
    } as unknown as IPhoneNumberRepository;

    mockSarvamCohortClient = {
      uploadCohort: vi.fn().mockResolvedValue({
        name: "Test Sarvam Batch",
        cohort_id: "cohort-sarvam-ext-1",
        status: "processing",
        source_type: "file_upload",
        cohort_category: "cohort",
        created_by: "system@kooi.io",
        created_at: "2026-04-01T09:00:00Z",
        updated_at: "2026-04-01T09:00:00Z",
        result: {
          total_records: 2,
          valid_records: 2,
          rejected_records: 0,
        },
      }),
      getCohort: vi.fn().mockResolvedValue({
        name: "Test Sarvam Batch",
        cohort_id: "cohort-sarvam-ext-1",
        status: "completed",
        source_type: "file_upload",
        cohort_category: "cohort",
        created_by: "system@kooi.io",
        created_at: "2026-04-01T09:00:00Z",
        updated_at: "2026-04-01T09:02:00Z",
        result: {
          total_records: 2,
          valid_records: 2,
          rejected_records: 0,
        },
      }),
    };

    mockSarvamEncryptionService = {
      decrypt: vi.fn().mockReturnValue("decrypted-sarvam-key"),
      encrypt: vi.fn(),
      maskKey: vi.fn().mockReturnValue("****"),
    };

    mockStorage = {
      uploadBuffer: vi.fn().mockResolvedValue("https://storage.example.com/transformed.csv"),
      downloadBuffer: vi.fn(),
      deleteFile: vi.fn(),
    } as unknown as FileStorageProvider;

    worker = new BatchProcessingWorker(
      mockBatchRepo,
      mockCampaignRepo,
      mockPlanRepo,
      mockBolnaProvider,
      mockPhoneNumberRepo,
      mockSarvamCohortClient,
      mockSarvamEncryptionService,
      mockStorage,
    );
  });

  it("processes and uploads a Sarvam cohort, polling status until completed", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101\n+919876543211,Diya Verma,ACC-102";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        scheduledAt: null,
        runImmediately: false,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    // Verify raw file was downloaded
    expect(axios.get).toHaveBeenCalledWith(
      "https://storage.example.com/raw.csv",
      expect.anything(),
    );

    // Verify Sarvam key decryption
    expect(mockSarvamEncryptionService.decrypt).toHaveBeenCalledWith(
      "encrypted-key",
    );

    // Verify storage of transformed CSV
    expect(mockStorage.uploadBuffer).toHaveBeenCalled();

    // Verify cohort upload
    expect(mockSarvamCohortClient.uploadCohort).toHaveBeenCalledWith(
      expect.objectContaining({
        organizationId: "org-1",
        workspaceId: "ws-1",
        campaignId: sarvamCampaignId,
        apiKey: "decrypted-sarvam-key",
        cohortCategory: "cohort",
      }),
    );

    // Verify status was polled
    expect(mockSarvamCohortClient.getCohort).toHaveBeenCalledWith(
      expect.objectContaining({
        cohortId: "cohort-sarvam-ext-1",
        apiKey: "decrypted-sarvam-key",
      }),
    );

    // Verify batch was updated with cohort ID and finalized status CREATED (no scheduled execution time)
    expect(mockBatchRepo.update).toHaveBeenCalledWith(
      batchId,
      expect.objectContaining({
        sarvamCohortId: "cohort-sarvam-ext-1",
        status: "CREATED",
      }),
    );

    // Verify campaign stats recalculated
    expect(mockBatchRepo.recalculateCampaignStats).toHaveBeenCalledWith(
      campaignId,
    );
  });

  it("succeeds and uploads cohort when non-phone variables are missing from CSV", async () => {
    // CSV only has Contact Number; account_number should fall back to empty string
    const csvContent =
      "Contact Number,Customer Name\n+919876543210,Aarav Sharma";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    vi.mocked(mockBatchRepo.findPendingLeads).mockResolvedValueOnce([
      {
        id: "lead-1",
        name: "Aarav Sharma",
        phone: "+919876543210",
        email: null,
        company: null,
        metadata: {},
      },
    ]);

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        scheduledAt: null,
        runImmediately: false,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    expect(mockSarvamCohortClient.uploadCohort).toHaveBeenCalled();
    expect(mockBatchRepo.update).toHaveBeenCalledWith(
      batchId,
      expect.objectContaining({
        sarvamCohortId: "cohort-sarvam-ext-1",
      }),
    );
  });

  it("defaults scheduledAt to current timestamp when runImmediately is true", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    vi.mocked(mockCampaignRepo.findByIdWithRelations).mockResolvedValue({
      id: campaignId,
      tenantId,
      name: "Sarvam Running Campaign",
      provider: "SARVAM",
      status: "RUNNING",
      sarvamAgentId,
      sarvamCampaignId,
      variables: {},
    } as any);

    const before = Date.now();
    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        scheduledAt: null,
        runImmediately: true,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    expect(mockBatchRepo.update).toHaveBeenCalledWith(
      batchId,
      expect.objectContaining({
        sarvamCohortId: "cohort-sarvam-ext-1",
        status: "RUNNING",
        scheduledAt: expect.any(Date),
      }),
    );

    const updateCalls = vi.mocked(mockBatchRepo.update).mock.calls;
    const lastCall = updateCalls[updateCalls.length - 1];
    const savedDate = lastCall[1].scheduledAt as Date;
    expect(savedDate.getTime()).toBeGreaterThanOrEqual(before);
    expect(savedDate.getTime()).toBeLessThanOrEqual(Date.now());
  });

  it("preserves supplied future timestamp when scheduledAt is provided", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    const scheduledDateStr = "2026-06-15T10:00:00.000Z";
    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        scheduledAt: scheduledDateStr,
        runImmediately: false,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    expect(mockBatchRepo.update).toHaveBeenCalledWith(
      batchId,
      expect.objectContaining({
        sarvamCohortId: "cohort-sarvam-ext-1",
        status: "SCHEDULED",
        scheduledAt: new Date(scheduledDateStr),
      }),
    );
  });

  it("preserves PAUSED campaign status when cohort processing completes", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    vi.mocked(mockCampaignRepo.findByIdWithRelations).mockResolvedValue({
      id: campaignId,
      tenantId,
      name: "Sarvam Paused Campaign",
      provider: "SARVAM",
      status: "PAUSED",
      sarvamAgentId,
      sarvamCampaignId,
      variables: {},
    } as any);

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        runImmediately: true,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    // Should NOT call updateStatus to change campaign to RUNNING
    expect(mockCampaignRepo.updateStatus).not.toHaveBeenCalled();
    expect(mockBatchRepo.recalculateCampaignStats).toHaveBeenCalledWith(campaignId);
  });

  it("preserves SCHEDULED campaign status when cohort processing completes", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    vi.mocked(mockCampaignRepo.findByIdWithRelations).mockResolvedValue({
      id: campaignId,
      tenantId,
      name: "Sarvam Scheduled Campaign",
      provider: "SARVAM",
      status: "SCHEDULED",
      startTimestamp: new Date(Date.now() + 86400000),
      sarvamAgentId,
      sarvamCampaignId,
      variables: {},
    } as any);

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        runImmediately: true,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    expect(mockCampaignRepo.updateStatus).not.toHaveBeenCalled();
  });

  it("transitions DRAFT campaign to RUNNING when runImmediately is true and start time reached", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    vi.mocked(mockCampaignRepo.findByIdWithRelations).mockResolvedValue({
      id: campaignId,
      tenantId,
      name: "Sarvam Draft Campaign",
      provider: "SARVAM",
      status: "DRAFT",
      startTimestamp: new Date(Date.now() - 1000),
      sarvamAgentId,
      sarvamCampaignId,
      variables: {},
    } as any);

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        runImmediately: true,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    expect(mockCampaignRepo.updateStatus).toHaveBeenCalledWith(
      campaignId,
      "RUNNING",
      expect.objectContaining({ startedAt: expect.any(Date) }),
    );
  });

  it("transitions DRAFT campaign to SCHEDULED when runImmediately is false", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    vi.mocked(mockCampaignRepo.findByIdWithRelations).mockResolvedValue({
      id: campaignId,
      tenantId,
      name: "Sarvam Draft Campaign",
      provider: "SARVAM",
      status: "DRAFT",
      startTimestamp: null,
      sarvamAgentId,
      sarvamCampaignId,
      variables: {},
    } as any);

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        runImmediately: false,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    expect(mockCampaignRepo.updateStatus).toHaveBeenCalledWith(
      campaignId,
      "SCHEDULED",
      {},
    );
  });

  it("aborts upload and marks batch as STOPPED when campaign expired while waiting in queue", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    // Campaign has expired by the time worker picks it up
    vi.mocked(mockCampaignRepo.findByIdWithRelations).mockResolvedValue({
      id: campaignId,
      tenantId,
      name: "Sarvam Expired Campaign",
      provider: "SARVAM",
      status: "RUNNING",
      endTimestamp: new Date(Date.now() - 60000), // 1 minute ago
      sarvamAgentId,
      sarvamCampaignId,
      variables: {},
    } as any);

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        runImmediately: true,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    // Should NOT upload to Sarvam
    expect(mockSarvamCohortClient.uploadCohort).not.toHaveBeenCalled();
    // Pending leads should be marked as STOPPED
    expect(mockBatchRepo.markPendingLeadsAsStopped).toHaveBeenCalledWith(
      batchId,
      "MANUAL",
    );
    // Batch should be marked as STOPPED
    expect(mockBatchRepo.update).toHaveBeenCalledWith(
      batchId,
      expect.objectContaining({ status: "STOPPED" }),
    );
    expect(mockBatchRepo.recalculateCampaignStats).toHaveBeenCalledWith(campaignId);
  });

  it("aborts upload and marks batch as STOPPED when campaign was CANCELLED while waiting in queue", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    vi.mocked(mockCampaignRepo.findByIdWithRelations).mockResolvedValue({
      id: campaignId,
      tenantId,
      name: "Sarvam Cancelled Campaign",
      provider: "SARVAM",
      status: "CANCELLED",
      sarvamAgentId,
      sarvamCampaignId,
      variables: {},
    } as any);

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        runImmediately: true,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    expect(mockSarvamCohortClient.uploadCohort).not.toHaveBeenCalled();
    expect(mockBatchRepo.markPendingLeadsAsStopped).toHaveBeenCalledWith(
      batchId,
      "MANUAL",
    );
    expect(mockBatchRepo.update).toHaveBeenCalledWith(
      batchId,
      expect.objectContaining({ status: "STOPPED" }),
    );
  });

  it("marks batch as CREATED (not SCHEDULED) when runImmediately is false and no scheduledAt provided", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    vi.mocked(mockCampaignRepo.findByIdWithRelations).mockResolvedValue({
      id: campaignId,
      tenantId,
      name: "Sarvam Active Campaign",
      provider: "SARVAM",
      status: "RUNNING",
      sarvamAgentId,
      sarvamCampaignId,
      variables: {},
    } as any);

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        runImmediately: false,
        scheduledAt: null,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    expect(mockBatchRepo.update).toHaveBeenCalledWith(
      batchId,
      expect.objectContaining({
        status: "CREATED",
        scheduledAt: null,
      }),
    );
  });

  it("defers DRAFT campaign activation to SCHEDULED when Sarvam agent capacity is full (5/5)", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    (mockCampaignRepo.findByIdWithRelations as any).mockResolvedValue({
      id: campaignId,
      tenantId,
      name: "Sarvam Q1 Campaign",
      provider: "SARVAM",
      status: "DRAFT",
      sarvamAgentId,
      sarvamCampaignId,
      startTimestamp: null,
      endTimestamp: null,
      variables: {},
    } as any);

    // Agent has 5 active running campaigns
    (mockCampaignRepo.countActiveCampaignsForAgent as any).mockResolvedValue(5);

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        runImmediately: true,
        scheduledAt: null,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    // Batch must be SCHEDULED, not RUNNING
    expect(mockBatchRepo.update).toHaveBeenCalledWith(
      batchId,
      expect.objectContaining({
        status: "SCHEDULED",
        scheduledAt: expect.any(Date),
      }),
    );

    // Campaign must transition to SCHEDULED, NOT RUNNING
    expect(mockCampaignRepo.updateStatus).toHaveBeenCalledWith(
      campaignId,
      "SCHEDULED",
      {},
    );
  });

  it("marks batch as CREATED when uploaded into a PAUSED campaign even with runImmediately true", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    vi.mocked(mockCampaignRepo.findByIdWithRelations).mockResolvedValue({
      id: campaignId,
      tenantId,
      name: "Sarvam Paused Campaign",
      provider: "SARVAM",
      status: "PAUSED",
      sarvamAgentId,
      sarvamCampaignId,
      variables: {},
    } as any);

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        runImmediately: true,
        scheduledAt: null,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    expect(mockBatchRepo.update).toHaveBeenCalledWith(
      batchId,
      expect.objectContaining({
        status: "CREATED",
        scheduledAt: null,
      }),
    );
  });

  it("reopens a completed Sarvam campaign and runs a new batch immediately", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    vi.mocked(mockCampaignRepo.findByIdWithRelations).mockResolvedValue({
      id: campaignId,
      tenantId,
      name: "Sarvam Completed Campaign",
      provider: "SARVAM",
      status: "COMPLETED",
      startedAt: new Date("2025-01-01T00:00:00.000Z"),
      sarvamAgentId,
      sarvamCampaignId,
      variables: {},
    } as any);

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        runImmediately: true,
        scheduledAt: null,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    expect(mockBatchRepo.update).toHaveBeenCalledWith(
      batchId,
      expect.objectContaining({ status: "RUNNING" }),
    );
    expect(mockCampaignRepo.reopenCampaignForNewBatch).toHaveBeenCalledWith(
      campaignId,
      { startedAt: null },
    );
    expect(mockCampaignRepo.updateStatus).not.toHaveBeenCalled();
  });

  it("aborts Sarvam cohort upload before provider calls for a credit-enforcement-stopped campaign", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    vi.mocked(mockCampaignRepo.findByIdWithRelations).mockResolvedValue({
      id: campaignId,
      tenantId,
      name: "Sarvam Low Balance Campaign",
      provider: "SARVAM",
      status: "COMPLETED",
      sarvamAgentId,
      sarvamCampaignId,
      variables: {},
    } as any);
    vi.mocked(mockCampaignRepo.hasLowBalanceStoppedLeads).mockResolvedValueOnce(
      true,
    );

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        runImmediately: true,
        scheduledAt: null,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    expect(mockCampaignRepo.hasLowBalanceStoppedLeads).toHaveBeenCalledWith(
      campaignId,
    );
    expect(mockSarvamCohortClient.uploadCohort).not.toHaveBeenCalled();
    expect(mockBatchRepo.markPendingLeadsAsStopped).toHaveBeenCalledWith(
      batchId,
      "MANUAL",
    );
    expect(mockBatchRepo.update).toHaveBeenCalledWith(
      batchId,
      expect.objectContaining({ status: "STOPPED" }),
    );
    expect(mockCampaignRepo.reopenCampaignForNewBatch).not.toHaveBeenCalled();
  });

  it("rejects a foreign contact number before persisting or uploading the cohort", async () => {
    const csvContent =
      "Contact Number,Customer Name\n+919876543210,Indian User\n+6587792911,Foreign User";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        scheduledAt: null,
        runImmediately: false,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    expect(mockBatchRepo.createLeads).toHaveBeenCalledTimes(1);
    expect(mockBatchRepo.createLeads).toHaveBeenCalledWith([
      expect.objectContaining({ phone: "+919876543210" }),
    ]);
    expect(mockSarvamCohortClient.uploadCohort).toHaveBeenCalledTimes(1);
    const uploadedCsv = vi.mocked(mockSarvamCohortClient.uploadCohort).mock
      .calls[0][0].cohortFile.toString("utf-8");
    expect(uploadedCsv).toContain("+919876543210");
    expect(uploadedCsv).not.toContain("+6587792911");
  });

  it("retries safely after Attempt 1 uploadCohort 500 without false cross-batch duplicate failure", async () => {
    const prevSkip = env.skipCrossBatchDedup;
    (env as { skipCrossBatchDedup: boolean }).skipCrossBatchDedup = false;

    try {
      const csvContent =
        "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

      vi.mocked(axios.get).mockResolvedValue({
        data: Buffer.from(csvContent, "utf-8"),
      });

      const persistedPhones = new Set<string>();
      vi.mocked(mockBatchRepo.createLeads).mockImplementation(async (leads) => {
        for (const l of leads) persistedPhones.add(l.phone);
        return leads.length;
      });
      (mockBatchRepo as any).findPhonesInBatch = vi.fn(async () => new Set(persistedPhones));
      vi.mocked(mockBatchRepo.findExistingPhones).mockImplementation(
        async (_cid, _phones, excludeBatchId) => {
          // Simulates Attempt 1 having persisted into the same batchId, but OTHER batches have none
          return excludeBatchId === batchId ? new Set() : new Set(persistedPhones);
        },
      );

      vi.mocked(mockSarvamCohortClient.uploadCohort)
        .mockRejectedValueOnce(
          new AppError(500, "Failed to upload cohort to Sarvam AI: upstream timeout", "SARVAM_COHORT_API_ERROR"),
        )
        .mockResolvedValueOnce({
          name: "Test Sarvam Batch",
          cohort_id: "cohort-sarvam-retry-ok",
          status: "completed",
          source_type: "file_upload",
          cohort_category: "cohort",
          created_by: "system@kooi.io",
          created_at: "2026-04-01T09:00:00Z",
          updated_at: "2026-04-01T09:00:00Z",
          result: { total_records: 1, valid_records: 1, rejected_records: 0 },
        });

      // Attempt 1 throws retryable 500
      await expect(
        worker.process({
          data: {
            batchId,
            tenantId,
            campaignId,
            rawFileUrl: "https://storage.example.com/raw.csv",
            fileName: "leads.csv",
            scheduledAt: null,
            runImmediately: false,
            retryConfig: null,
            termsVersion: "1.0",
          },
          opts: { attempts: 3 },
          attemptsMade: 0,
        } as any),
      ).rejects.toThrow("upstream timeout");

      expect(mockBatchRepo.updateProcessingError).not.toHaveBeenCalled();

      // Attempt 2 succeeds without treating Attempt 1 leads as duplicates or re-inserting them
      await worker.process({
        data: {
          batchId,
          tenantId,
          campaignId,
          rawFileUrl: "https://storage.example.com/raw.csv",
          fileName: "leads.csv",
          scheduledAt: null,
          runImmediately: false,
          retryConfig: null,
          termsVersion: "1.0",
        },
        opts: { attempts: 3 },
        attemptsMade: 1,
      } as any);

      expect(mockBatchRepo.findExistingPhones).toHaveBeenCalledWith(
        campaignId,
        ["+919876543210"],
        batchId,
      );
      expect(mockBatchRepo.createLeads).toHaveBeenCalledTimes(1);
      expect(mockBatchRepo.update).toHaveBeenCalledWith(
        batchId,
        expect.objectContaining({
          sarvamCohortId: "cohort-sarvam-retry-ok",
          status: "CREATED",
        }),
      );
    } finally {
      (env as { skipCrossBatchDedup: boolean }).skipCrossBatchDedup = prevSkip;
    }
  });

  it("fails fast on non-retryable 422 Sarvam cohort error without triggering Bull retry", async () => {
    const csvContent =
      "Contact Number,Customer Name,account_number\n+919876543210,Aarav Sharma,ACC-101";

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    vi.mocked(mockSarvamCohortClient.uploadCohort).mockRejectedValueOnce(
      new AppError(
        422,
        "Failed to upload cohort to Sarvam AI: app_variables schema mismatch for app_id",
        "SARVAM_COHORT_API_ERROR",
      ),
    );

    await expect(
      worker.process({
        data: {
          batchId,
          tenantId,
          campaignId,
          rawFileUrl: "https://storage.example.com/raw.csv",
          fileName: "leads.csv",
          scheduledAt: null,
          runImmediately: false,
          retryConfig: null,
          termsVersion: "1.0",
        },
        opts: { attempts: 3 },
        attemptsMade: 0,
      } as any),
    ).resolves.toBeUndefined();

    expect(mockBatchRepo.updateProcessingError).toHaveBeenCalledWith(
      batchId,
      expect.stringContaining("Sarvam"),
    );
  });

  it("formats first, middle, and last names before uploading Sarvam cohort CSV when CSV uses customer_name or name headers", async () => {
    const csvContent = [
      "contact_number,customer_name,account_number",
      "+919876543210,Md. Abbas Firdous,ACC-101",
      "+919876543211,Dr. K. Priya Nair,ACC-102",
    ].join("\n");

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    const createdLeads: any[] = [];
    vi.mocked(mockBatchRepo.createLeads).mockImplementationOnce(async (leads) => {
      createdLeads.push(...leads);
      return leads.length;
    });
    vi.mocked(mockBatchRepo.findPendingLeads).mockImplementationOnce(async () =>
      createdLeads.map((l, idx) => ({
        id: `lead-${idx + 1}`,
        name: l.name,
        phone: l.phone,
        email: l.email ?? null,
        company: l.company ?? null,
        metadata: l.metadata ?? {},
      })),
    );

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        scheduledAt: null,
        runImmediately: false,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    expect(mockSarvamCohortClient.uploadCohort).toHaveBeenCalledTimes(1);
    const uploadedCsv = vi
      .mocked(mockSarvamCohortClient.uploadCohort)
      .mock.calls[0][0].cohortFile.toString("utf-8");

    const lines = uploadedCsv.trim().split("\n");
    expect(lines[0]).toBe("contact_number,customer_name,account_number");
    expect(lines[1]).toBe("+919876543210,Abbas,ACC-101");
    expect(lines[2]).toBe("+919876543211,Priya,ACC-102");
  });

  it("cleans lead.name in leadParser even when the uploaded CSV column header is literally 'name'", async () => {
    const csvContent = [
      "phone,name,account_number",
      "+919876543210,Rahul Kumar Sharma,ACC-201",
    ].join("\n");

    vi.mocked(axios.get).mockResolvedValueOnce({
      data: Buffer.from(csvContent, "utf-8"),
    });

    const createdLeads: any[] = [];
    vi.mocked(mockBatchRepo.createLeads).mockImplementationOnce(async (leads) => {
      createdLeads.push(...leads);
      return leads.length;
    });
    vi.mocked(mockBatchRepo.findPendingLeads).mockImplementationOnce(async () =>
      createdLeads.map((l, idx) => ({
        id: `lead-${idx + 1}`,
        name: l.name,
        phone: l.phone,
        email: l.email ?? null,
        company: l.company ?? null,
        metadata: l.metadata ?? {},
      })),
    );

    const job = {
      data: {
        batchId,
        tenantId,
        campaignId,
        rawFileUrl: "https://storage.example.com/raw.csv",
        fileName: "leads.csv",
        scheduledAt: null,
        runImmediately: false,
        retryConfig: null,
        termsVersion: "1.0",
      },
      opts: { attempts: 1 },
      attemptsMade: 0,
    } as any;

    await worker.process(job);

    expect(createdLeads[0].name).toBe("Rahul");
    const uploadedCsv = vi
      .mocked(mockSarvamCohortClient.uploadCohort)
      .mock.calls[0][0].cohortFile.toString("utf-8");
    const lines = uploadedCsv.trim().split("\n");
    expect(lines[1]).toBe("+919876543210,Rahul,ACC-201");
  });

  describe("Sarvam Batch-Wise Retry Configuration Sync", () => {
    const createMockCampaignClient = () => ({
      createCampaign: vi.fn(),
      getCampaign: vi.fn().mockResolvedValue({
        campaign_id: sarvamCampaignId,
        status: "active",
      }),
      updateCampaign: vi.fn().mockResolvedValue({
        campaign_id: sarvamCampaignId,
        status: "paused",
      }),
      updateStatus: vi.fn().mockImplementation(async (_o, _w, _c, _k, action) => ({
        campaign_id: sarvamCampaignId,
        status: action === "pause" ? "paused" : "active",
      })),
    });

    const createMockLockProvider = () => ({
      acquire: vi.fn().mockResolvedValue(true),
      release: vi.fn().mockResolvedValue(undefined),
    });

    const makeSarvamJob = (retryConfig: any) =>
      ({
        data: {
          batchId,
          tenantId,
          campaignId,
          rawFileUrl: "https://storage.example.com/raw.csv",
          fileName: "leads.csv",
          scheduledAt: null,
          runImmediately: false,
          retryConfig,
          termsVersion: "1.0",
        },
        opts: { attempts: 1 },
        attemptsMade: 0,
      }) as any;

    beforeEach(() => {
      vi.mocked(axios.get).mockResolvedValue({
        data: Buffer.from(
          "phone,customer_name,account_number\n+919876543210,Aarav,ACC-101\n+919876543211,Diya,ACC-102",
          "utf-8",
        ),
      });
      (mockCampaignRepo as any).update = vi.fn().mockResolvedValue({});
      (mockCampaignRepo as any).updateSarvamStatus = vi.fn().mockResolvedValue({});
    });

    it("pauses active Sarvam campaign, updates retry_config with full app_config, resumes, and uploads cohort", async () => {
      const mockCampaignClient = createMockCampaignClient();
      const mockLock = createMockLockProvider();
      const syncWorker = new BatchProcessingWorker(
        mockBatchRepo,
        mockCampaignRepo,
        mockPlanRepo,
        mockBolnaProvider,
        mockPhoneNumberRepo,
        mockSarvamCohortClient,
        mockSarvamEncryptionService,
        mockStorage,
        undefined,
        undefined,
        undefined,
        undefined,
        mockCampaignClient as any,
        mockLock,
      );

      vi.mocked(mockCampaignRepo.findByIdWithRelations).mockResolvedValue({
        id: campaignId,
        tenantId,
        name: "Sarvam Q1 Campaign",
        provider: "SARVAM",
        status: "RUNNING",
        sarvamAgentId,
        sarvamCampaignId,
        defaultRetryConfig: { enabled: false, max_retries: 0 },
        variables: {},
      } as any);

      vi.mocked(mockCampaignRepo.findSarvamAgentWithApiKey).mockResolvedValue({
        id: sarvamAgentId,
        name: "Support Agent",
        appId: "sarvam-app-1",
        appVersion: 2,
        attemptsPerSecond: 3,
        connectionConfigs: [
          { connection_id: "conn-1", agent_phone_number: "+918012345678" },
        ],
        agentVariables: [
          { key: "customer_name", defaultValue: "", isTenantVisible: true, isTenantEditable: true },
          { key: "account_number", defaultValue: "", isTenantVisible: true, isTenantEditable: true },
        ],
        apiKey: {
          id: "key-1",
          tenantId,
          apiKeyEncrypted: "encrypted-key",
          workspaceId: "ws-1",
          organizationId: "org-1",
          isActive: true,
        },
        overrides: [],
      } as any);

      const newRetryConfig = {
        enabled: true,
        max_retries: 3,
        retry_interval_minutes: 15,
        retry_on: { busy: { enabled: true }, no_answer: { enabled: true } },
      };

      await syncWorker.process(makeSarvamJob(newRetryConfig));

      expect(mockLock.acquire).toHaveBeenCalledWith(
        `sarvam:campaign:retry-lock:${campaignId}`,
        batchId,
        60_000,
      );
      expect(mockCampaignClient.getCampaign).toHaveBeenCalledWith(
        "org-1",
        "ws-1",
        sarvamCampaignId,
        expect.any(String),
      );
      expect(mockCampaignClient.updateStatus).toHaveBeenNthCalledWith(
        1,
        "org-1",
        "ws-1",
        sarvamCampaignId,
        expect.any(String),
        "pause",
      );
      expect(mockCampaignClient.updateCampaign).toHaveBeenCalledWith(
        "org-1",
        "ws-1",
        sarvamCampaignId,
        expect.any(String),
        expect.objectContaining({
          app_config: expect.objectContaining({
            app_id: "sarvam-app-1",
            app_version: 2,
            attempts_per_second: 3,
            retry_config: expect.objectContaining({
              max_retries: 3,
              retry_interval_minutes: 15,
            }),
          }),
        }),
      );
      expect(mockCampaignClient.updateStatus).toHaveBeenNthCalledWith(
        2,
        "org-1",
        "ws-1",
        sarvamCampaignId,
        expect.any(String),
        "resume",
      );
      expect(mockSarvamCohortClient.uploadCohort).toHaveBeenCalledTimes(1);
      expect(mockCampaignRepo.update).toHaveBeenCalledWith(
        tenantId,
        campaignId,
        { defaultRetryConfig: newRetryConfig },
      );
      expect(mockLock.release).toHaveBeenCalledWith(
        `sarvam:campaign:retry-lock:${campaignId}`,
        batchId,
      );
    });

    it("updates scheduled Sarvam campaign directly without pause/resume", async () => {
      const mockCampaignClient = createMockCampaignClient();
      mockCampaignClient.getCampaign.mockResolvedValue({
        campaign_id: sarvamCampaignId,
        status: "scheduled",
      });
      mockCampaignClient.updateCampaign.mockResolvedValue({
        campaign_id: sarvamCampaignId,
        status: "scheduled",
      });
      const mockLock = createMockLockProvider();
      const syncWorker = new BatchProcessingWorker(
        mockBatchRepo,
        mockCampaignRepo,
        mockPlanRepo,
        mockBolnaProvider,
        mockPhoneNumberRepo,
        mockSarvamCohortClient,
        mockSarvamEncryptionService,
        mockStorage,
        undefined,
        undefined,
        undefined,
        undefined,
        mockCampaignClient as any,
        mockLock,
      );

      await syncWorker.process(
        makeSarvamJob({ enabled: true, max_retries: 2, retry_interval_minutes: 10 }),
      );

      expect(mockCampaignClient.updateStatus).not.toHaveBeenCalled();
      expect(mockCampaignClient.updateCampaign).toHaveBeenCalledTimes(1);
      expect(mockSarvamCohortClient.uploadCohort).toHaveBeenCalledTimes(1);
    });

    it("updates already-paused Sarvam campaign and leaves it paused", async () => {
      const mockCampaignClient = createMockCampaignClient();
      mockCampaignClient.getCampaign.mockResolvedValue({
        campaign_id: sarvamCampaignId,
        status: "paused",
      });
      mockCampaignClient.updateCampaign.mockResolvedValue({
        campaign_id: sarvamCampaignId,
        status: "paused",
      });
      const mockLock = createMockLockProvider();
      const syncWorker = new BatchProcessingWorker(
        mockBatchRepo,
        mockCampaignRepo,
        mockPlanRepo,
        mockBolnaProvider,
        mockPhoneNumberRepo,
        mockSarvamCohortClient,
        mockSarvamEncryptionService,
        mockStorage,
        undefined,
        undefined,
        undefined,
        undefined,
        mockCampaignClient as any,
        mockLock,
      );

      await syncWorker.process(
        makeSarvamJob({ enabled: true, max_retries: 1, retry_interval_minutes: 5 }),
      );

      expect(mockCampaignClient.updateStatus).not.toHaveBeenCalled();
      expect(mockCampaignClient.updateCampaign).toHaveBeenCalledTimes(1);
      expect(mockSarvamCohortClient.uploadCohort).toHaveBeenCalledTimes(1);
    });

    it("skips Sarvam campaign pause/update/resume when batch retryConfig matches campaign defaultRetryConfig", async () => {
      const mockCampaignClient = createMockCampaignClient();
      const mockLock = createMockLockProvider();
      const syncWorker = new BatchProcessingWorker(
        mockBatchRepo,
        mockCampaignRepo,
        mockPlanRepo,
        mockBolnaProvider,
        mockPhoneNumberRepo,
        mockSarvamCohortClient,
        mockSarvamEncryptionService,
        mockStorage,
        undefined,
        undefined,
        undefined,
        undefined,
        mockCampaignClient as any,
        mockLock,
      );

      const sameConfig = {
        enabled: true,
        max_retries: 2,
        retry_interval_minutes: 10,
        retry_on: { busy: { enabled: true } },
      };

      vi.mocked(mockCampaignRepo.findByIdWithRelations).mockResolvedValue({
        id: campaignId,
        tenantId,
        name: "Sarvam Q1 Campaign",
        provider: "SARVAM",
        status: "RUNNING",
        sarvamAgentId,
        sarvamCampaignId,
        defaultRetryConfig: sameConfig,
        variables: {},
      } as any);

      await syncWorker.process(makeSarvamJob({ ...sameConfig }));

      expect(mockLock.acquire).not.toHaveBeenCalled();
      expect(mockCampaignClient.getCampaign).not.toHaveBeenCalled();
      expect(mockCampaignClient.updateCampaign).not.toHaveBeenCalled();
      expect(mockSarvamCohortClient.uploadCohort).toHaveBeenCalledTimes(1);
    });

    it("attempts best-effort resume if updateCampaign fails after pausing active campaign", async () => {
      const mockCampaignClient = createMockCampaignClient();
      mockCampaignClient.updateCampaign.mockRejectedValueOnce(
        new AppError(422, "Invalid retry config", "SARVAM_VALIDATION_ERROR"),
      );
      const mockLock = createMockLockProvider();
      const syncWorker = new BatchProcessingWorker(
        mockBatchRepo,
        mockCampaignRepo,
        mockPlanRepo,
        mockBolnaProvider,
        mockPhoneNumberRepo,
        mockSarvamCohortClient,
        mockSarvamEncryptionService,
        mockStorage,
        undefined,
        undefined,
        undefined,
        undefined,
        mockCampaignClient as any,
        mockLock,
      );

      await syncWorker.process(
        makeSarvamJob({ enabled: true, max_retries: 4, retry_interval_minutes: 20 }),
      );

      expect(mockBatchRepo.updateProcessingError).toHaveBeenCalledWith(
        batchId,
        expect.any(String),
      );

      expect(mockCampaignClient.updateStatus).toHaveBeenNthCalledWith(
        1,
        "org-1",
        "ws-1",
        sarvamCampaignId,
        expect.any(String),
        "pause",
      );
      expect(mockCampaignClient.updateStatus).toHaveBeenNthCalledWith(
        2,
        "org-1",
        "ws-1",
        sarvamCampaignId,
        expect.any(String),
        "resume",
      );
      expect(mockSarvamCohortClient.uploadCohort).not.toHaveBeenCalled();
      expect(mockLock.release).toHaveBeenCalled();
    });
  });
});
