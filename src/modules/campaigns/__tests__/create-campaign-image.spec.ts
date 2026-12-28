import { describe, it, expect, vi, beforeEach } from "vitest";
import { CreateCampaignUseCase } from "../application/use-cases/create-campaign.use-case";
import type { CampaignRepository } from "../application/interfaces/campaign-repository.interface";
import type { PlanRepository } from "../../plans/application/interfaces/plan-repository.interface";
import type { ITenantVoiceProviderService } from "../../tenants/application/services/tenant-voice-provider.service";
import type { ISarvamCampaignClient } from "../infrastructure/clients/sarvam-campaign.client";
import type { ISarvamApiKeyEncryptionService } from "../../sarvam-api-keys/application/interfaces/sarvam-api-key-encryption.interface";
import type { FileStorageProvider } from "../../../shared/config/external/storage/file-storage.interface";
import {
  CampaignImageUploadFailedError,
  ExternalCampaignCreationFailedError,
  ExternalCampaignValidationError,
  MissingRequiredVariablesError,
  SarvamActiveCampaignLimitReachedError,
} from "../domain/errors/campaign.errors";
import { AppError } from "../../../shared/errors/app.error";
import { ValidationError } from "../../../shared/errors/validation.error";

vi.mock("../../../shared/utils/tenant-freeze.guard", () => ({
  assertTenantNotFrozen: vi.fn().mockResolvedValue(undefined),
}));

describe("CreateCampaignUseCase — Reference Image Upload", () => {
  const tenantId = "tenant-img-001";
  const assistantId = "a11d1956-fdf9-4c80-be34-e4210e7ee61a";
  const sarvamAgentId = "b97d1956-fdf9-4c80-be34-e4210e7ee61b";
  const uploadedUrl =
    "https://res.cloudinary.com/demo/image/upload/v1/kooi/tenant-img-001/campaigns/reference-images/banner.png";

  const sampleImage = {
    buffer: Buffer.from("fake-png-bytes"),
    originalName: "Q4 Banner (1).png",
    mimeType: "image/png",
    size: 14,
  };

  let campaignRepo: CampaignRepository;
  let planRepo: PlanRepository;
  let voiceProviderService: ITenantVoiceProviderService;
  let sarvamClient: ISarvamCampaignClient;
  let encryptionService: ISarvamApiKeyEncryptionService;
  let fileStorage: FileStorageProvider;

  beforeEach(() => {
    campaignRepo = {
      findAssistantWithAgent: vi.fn().mockResolvedValue({
        id: assistantId,
        name: "Sales Bot",
        platformAgent: {
          id: "pa-1",
          bolnaId: "bolna-1",
          requiredVariables: [
            { name: "company_name", label: "Company", required: true, isEditable: true },
          ],
        },
      }),
      findSarvamAgentWithApiKey: vi.fn().mockResolvedValue({
        id: sarvamAgentId,
        name: "Support Bot",
        appId: "app-1",
        appVersion: 1,
        attemptsPerSecond: 1,
        agentVariables: [],
        connectionConfigs: [
          { connection_id: "conn-1", agent_phone_number: "+918000000000" },
        ],
        retryConfig: { max_retries: 1 },
        allowedSchedule: {
          allowed_start_time: "09:00",
          allowed_end_time: "18:00",
          allowed_days: ["Monday", "Tuesday"],
          timezone: "Asia/Kolkata",
        },
        allowTenantVisible: true,
        status: "ACTIVE",
        apiKey: {
          id: "key-1",
          tenantId,
          apiKeyEncrypted: "enc",
          workspaceId: "ws-1",
          organizationId: "org-1",
          isActive: true,
        },
      }),
      create: vi.fn().mockImplementation(async (_tid, data) => ({
        id: data.id ?? "camp-1",
        ...data,
        status: data.status ?? "DRAFT",
        tenantId,
        totalLeads: 0,
        calledLeads: 0,
        completedLeads: 0,
        failedLeads: 0,
        startedAt: null,
        completedAt: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        isDeleted: false,
        deletedAt: null,
      })),
    } as unknown as CampaignRepository;

    planRepo = {
      getActivePlanForTenant: vi.fn().mockResolvedValue({
        maxActiveCampaigns: 10,
        retryAutomation: true,
      }),
      countActiveCampaigns: vi.fn().mockResolvedValue(0),
    } as unknown as PlanRepository;

    voiceProviderService = {
      resolveActiveProvider: vi.fn().mockResolvedValue({ provider: "BOLNA" }),
    } as unknown as ITenantVoiceProviderService;

    sarvamClient = {
      createCampaign: vi.fn().mockResolvedValue({ campaign_id: "sarvam-camp-1" }),
      updateStatus: vi.fn().mockResolvedValue(undefined),
    } as unknown as ISarvamCampaignClient;

    encryptionService = {
      decrypt: vi.fn().mockReturnValue("decrypted-key"),
    } as unknown as ISarvamApiKeyEncryptionService;

    fileStorage = {
      uploadBuffer: vi.fn().mockResolvedValue(uploadedUrl),
      deleteByUrl: vi.fn().mockResolvedValue(undefined),
    };
  });

  it("uploads image for Bolna campaign and persists returned imageUrl", async () => {
    const useCase = new CreateCampaignUseCase(
      campaignRepo,
      planRepo,
      voiceProviderService,
      sarvamClient,
      encryptionService,
      undefined,
      undefined,
      fileStorage,
    );

    const result = await useCase.execute(
      tenantId,
      {
        name: "Bolna Promo",
        assistantId,
        variables: { company_name: "KOOI" },
      },
      sampleImage,
    );

    expect(fileStorage.uploadBuffer).toHaveBeenCalledWith(
      sampleImage.buffer,
      "Q4_Banner_1.png",
      `kooi/${tenantId}/campaigns/reference-images`,
      { resourceType: "image" },
    );
    expect(campaignRepo.create).toHaveBeenCalledWith(
      tenantId,
      expect.objectContaining({ imageUrl: uploadedUrl }),
    );
    expect(result.imageUrl).toBe(uploadedUrl);
  });

  it("does not upload image when required Bolna variables are missing", async () => {
    const useCase = new CreateCampaignUseCase(
      campaignRepo,
      planRepo,
      voiceProviderService,
      sarvamClient,
      encryptionService,
      undefined,
      undefined,
      fileStorage,
    );

    await expect(
      useCase.execute(
        tenantId,
        {
          name: "Bolna Missing Vars",
          assistantId,
          variables: {},
        },
        sampleImage,
      ),
    ).rejects.toBeInstanceOf(MissingRequiredVariablesError);

    expect(fileStorage.uploadBuffer).not.toHaveBeenCalled();
    expect(campaignRepo.create).not.toHaveBeenCalled();
  });

  it("creates campaign with imageUrl = null when no image is provided", async () => {
    const useCase = new CreateCampaignUseCase(
      campaignRepo,
      planRepo,
      voiceProviderService,
      sarvamClient,
      encryptionService,
      undefined,
      undefined,
      fileStorage,
    );

    const result = await useCase.execute(tenantId, {
      name: "No Image Campaign",
      assistantId,
      variables: { company_name: "KOOI" },
    });

    expect(fileStorage.uploadBuffer).not.toHaveBeenCalled();
    expect(campaignRepo.create).toHaveBeenCalledWith(
      tenantId,
      expect.objectContaining({ imageUrl: null }),
    );
    expect(result.imageUrl).toBeNull();
  });

  it("fails fast for Sarvam when image upload fails (no external call or DB row)", async () => {
    vi.mocked(voiceProviderService.resolveActiveProvider).mockResolvedValue({
      provider: "SARVAM",
    } as any);
    vi.mocked(fileStorage.uploadBuffer).mockRejectedValueOnce(
      new Error("Cloudinary timeout"),
    );

    const useCase = new CreateCampaignUseCase(
      campaignRepo,
      planRepo,
      voiceProviderService,
      sarvamClient,
      encryptionService,
      undefined,
      undefined,
      fileStorage,
    );

    await expect(
      useCase.execute(
        tenantId,
        {
          name: "Sarvam Upload Fail",
          sarvamAgentId,
        },
        sampleImage,
      ),
    ).rejects.toBeInstanceOf(CampaignImageUploadFailedError);

    expect(sarvamClient.createCampaign).not.toHaveBeenCalled();
    expect(campaignRepo.create).not.toHaveBeenCalled();
  });

  it("uploads image before calling Sarvam API and persists imageUrl", async () => {
    const callOrder: string[] = [];
    vi.mocked(voiceProviderService.resolveActiveProvider).mockResolvedValue({
      provider: "SARVAM",
    } as any);
    vi.mocked(fileStorage.uploadBuffer).mockImplementationOnce(async () => {
      callOrder.push("upload");
      return uploadedUrl;
    });
    vi.mocked(sarvamClient.createCampaign).mockImplementationOnce(async () => {
      callOrder.push("sarvam");
      return { campaign_id: "sarvam-camp-1" } as any;
    });

    const useCase = new CreateCampaignUseCase(
      campaignRepo,
      planRepo,
      voiceProviderService,
      sarvamClient,
      encryptionService,
      undefined,
      undefined,
      fileStorage,
    );

    const result = await useCase.execute(
      tenantId,
      {
        name: "Sarvam With Image",
        sarvamAgentId,
      },
      sampleImage,
    );

    expect(callOrder).toEqual(["upload", "sarvam"]);
    expect(campaignRepo.create).toHaveBeenCalledWith(
      tenantId,
      expect.objectContaining({ imageUrl: uploadedUrl }),
    );
    expect(result.imageUrl).toBe(uploadedUrl);
  });

  it("does not upload image when Sarvam name exceeds 50 characters", async () => {
    vi.mocked(voiceProviderService.resolveActiveProvider).mockResolvedValue({
      provider: "SARVAM",
    } as any);

    const useCase = new CreateCampaignUseCase(
      campaignRepo,
      planRepo,
      voiceProviderService,
      sarvamClient,
      encryptionService,
      undefined,
      undefined,
      fileStorage,
    );

    await expect(
      useCase.execute(
        tenantId,
        {
          name: "Lead Outreach image test - 27 Dec 2026 - 28 Dec 2026",
          sarvamAgentId,
        },
        sampleImage,
      ),
    ).rejects.toBeInstanceOf(ValidationError);

    expect(fileStorage.uploadBuffer).not.toHaveBeenCalled();
    expect(sarvamClient.createCampaign).not.toHaveBeenCalled();
    expect(campaignRepo.create).not.toHaveBeenCalled();
  });

  it("deletes uploaded image when Sarvam API fails with 422, 429, or 500", async () => {
    vi.mocked(voiceProviderService.resolveActiveProvider).mockResolvedValue({
      provider: "SARVAM",
    } as any);

    const cases = [
      {
        error: new AppError(
          422,
          "Failed to create campaign at Sarvam AI: bad name",
          "SARVAM_API_ERROR",
          true,
          { detail: "bad name" },
        ),
        expected: ExternalCampaignValidationError,
      },
      {
        error: new AppError(429, "Too many requests", "SARVAM_API_ERROR"),
        expected: SarvamActiveCampaignLimitReachedError,
      },
      {
        error: new AppError(500, "Upstream error", "SARVAM_API_ERROR"),
        expected: ExternalCampaignCreationFailedError,
      },
    ];

    for (const tc of cases) {
      vi.mocked(fileStorage.deleteByUrl!).mockClear();
      vi.mocked(sarvamClient.createCampaign).mockRejectedValueOnce(tc.error);

      const useCase = new CreateCampaignUseCase(
        campaignRepo,
        planRepo,
        voiceProviderService,
        sarvamClient,
        encryptionService,
        undefined,
        undefined,
        fileStorage,
      );

      await expect(
        useCase.execute(
          tenantId,
          { name: "Sarvam Valid Name", sarvamAgentId },
          sampleImage,
        ),
      ).rejects.toBeInstanceOf(tc.expected);

      expect(fileStorage.deleteByUrl).toHaveBeenCalledWith(uploadedUrl, {
        resourceType: "image",
      });
    }
  });

  it("deletes uploaded image and cancels Sarvam campaign when local DB persistence fails", async () => {
    vi.mocked(voiceProviderService.resolveActiveProvider).mockResolvedValue({
      provider: "SARVAM",
    } as any);
    vi.mocked(campaignRepo.create).mockRejectedValueOnce(
      new Error("DB write failed"),
    );

    const useCase = new CreateCampaignUseCase(
      campaignRepo,
      planRepo,
      voiceProviderService,
      sarvamClient,
      encryptionService,
      undefined,
      undefined,
      fileStorage,
    );

    await expect(
      useCase.execute(
        tenantId,
        { name: "Sarvam DB Fail", sarvamAgentId },
        sampleImage,
      ),
    ).rejects.toBeInstanceOf(ExternalCampaignCreationFailedError);

    expect(sarvamClient.updateStatus).toHaveBeenCalledWith(
      "org-1",
      "ws-1",
      "sarvam-camp-1",
      "decrypted-key",
      "cancel",
    );
    expect(fileStorage.deleteByUrl).toHaveBeenCalledWith(uploadedUrl, {
      resourceType: "image",
    });
  });

  it("deletes uploaded image when Bolna local DB persistence fails", async () => {
    const dbError = new Error("Bolna DB write failed");
    vi.mocked(campaignRepo.create).mockRejectedValueOnce(dbError);

    const useCase = new CreateCampaignUseCase(
      campaignRepo,
      planRepo,
      voiceProviderService,
      sarvamClient,
      encryptionService,
      undefined,
      undefined,
      fileStorage,
    );

    await expect(
      useCase.execute(
        tenantId,
        {
          name: "Bolna DB Fail",
          assistantId,
          variables: { company_name: "KOOI" },
        },
        sampleImage,
      ),
    ).rejects.toBe(dbError);

    expect(fileStorage.deleteByUrl).toHaveBeenCalledWith(uploadedUrl, {
      resourceType: "image",
    });
  });

  it("preserves original provider error even if image cleanup throws", async () => {
    vi.mocked(voiceProviderService.resolveActiveProvider).mockResolvedValue({
      provider: "SARVAM",
    } as any);
    vi.mocked(sarvamClient.createCampaign).mockRejectedValueOnce(
      new AppError(500, "Provider outage", "SARVAM_API_ERROR"),
    );
    vi.mocked(fileStorage.deleteByUrl!).mockRejectedValueOnce(
      new Error("Cloudinary delete timeout"),
    );

    const useCase = new CreateCampaignUseCase(
      campaignRepo,
      planRepo,
      voiceProviderService,
      sarvamClient,
      encryptionService,
      undefined,
      undefined,
      fileStorage,
    );

    await expect(
      useCase.execute(
        tenantId,
        { name: "Sarvam Cleanup Fail", sarvamAgentId },
        sampleImage,
      ),
    ).rejects.toBeInstanceOf(ExternalCampaignCreationFailedError);

    expect(fileStorage.deleteByUrl).toHaveBeenCalledWith(uploadedUrl, {
      resourceType: "image",
    });
  });
});
