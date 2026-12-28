// modules/campaigns/__tests__/admin-campaign-update.spec.ts

import { describe, it, expect, vi, beforeEach } from "vitest";
import { UpdateCampaignUseCase } from "../application/use-cases/update-campaign.use-case";
import { AdminCampaignController } from "../presentation/admin-campaign.controller";
import {
  CampaignNotFoundError,
  CampaignAlreadyDeletedError,
  MissingRequiredVariablesError,
  CampaignRetryConfigImmutableAfterStartError,
  RetryConfigNotAllowedError,
} from "../domain/errors/campaign.errors";
import { PlatformAgentNotFoundError } from "../../platform-agents/domain/errors/platform-agent.errors";
import { ValidationError } from "../../../shared/errors/validation.error";
import type { CampaignRepository } from "../application/interfaces/campaign-repository.interface";
import type { Request, Response } from "express";

describe("Admin Campaign Update UseCase & Controller", () => {
  let mockCampaignRepo: Partial<CampaignRepository>;
  let updateCampaignUseCase: UpdateCampaignUseCase;

  const sampleCampaign = {
    id: "campaign-123",
    tenantId: "tenant-abc",
    name: "Old Campaign Name",
    description: "Old description",
    status: "DRAFT" as const,
    provider: "BOLNA" as const,
    assistantId: "assistant-1",
    variables: { company_name: "Acme Corp" },
    defaultRetryConfig: null,
    createdAt: new Date(),
    updatedAt: new Date(),
    startedAt: null,
    completedAt: null,
    isDeleted: false,
    deletedAt: null,
  };

  beforeEach(() => {
    vi.clearAllMocks();

    mockCampaignRepo = {
      findById: vi.fn(),
      findByIdGlobal: vi.fn(),
      findAssistantWithAgent: vi.fn(),
      resolveAssistantForPlatformAgent: vi.fn(),
      update: vi.fn(),
    };

    updateCampaignUseCase = new UpdateCampaignUseCase(
      mockCampaignRepo as CampaignRepository,
    );
  });

  describe("UpdateCampaignUseCase across different statuses", () => {
    it("should update campaign details successfully when status is DRAFT", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sampleCampaign,
        status: "DRAFT",
      });
      mockCampaignRepo.update = vi.fn().mockImplementation((_t, _c, data) =>
        Promise.resolve({
          ...sampleCampaign,
          status: "DRAFT",
          ...data,
        }),
      );

      const result = await updateCampaignUseCase.execute({
        tenantId: "tenant-abc",
        campaignId: "campaign-123",
        name: "New Name Draft",
        description: "New Description",
      });

      expect(result.name).toBe("New Name Draft");
      expect(result.description).toBe("New Description");
      expect(mockCampaignRepo.update).toHaveBeenCalledWith(
        "tenant-abc",
        "campaign-123",
        expect.objectContaining({
          name: "New Name Draft",
          description: "New Description",
        }),
      );
    });

    it("should update campaign details successfully when status is RUNNING", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sampleCampaign,
        status: "RUNNING",
      });
      mockCampaignRepo.update = vi.fn().mockImplementation((_t, _c, data) =>
        Promise.resolve({
          ...sampleCampaign,
          status: "RUNNING",
          ...data,
        }),
      );

      const result = await updateCampaignUseCase.execute({
        tenantId: "tenant-abc",
        campaignId: "campaign-123",
        name: "Running Campaign Updated",
        defaultRetryConfig: {
          enabled: true,
          max_retries: 3,
        },
      });

      expect(result.name).toBe("Running Campaign Updated");
      expect(mockCampaignRepo.update).toHaveBeenCalledWith(
        "tenant-abc",
        "campaign-123",
        expect.objectContaining({
          name: "Running Campaign Updated",
          defaultRetryConfig: { enabled: true, max_retries: 3 },
        }),
      );
    });

    it("should update campaign details successfully when status is COMPLETED", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sampleCampaign,
        status: "COMPLETED",
      });
      mockCampaignRepo.update = vi.fn().mockImplementation((_t, _c, data) =>
        Promise.resolve({
          ...sampleCampaign,
          status: "COMPLETED",
          ...data,
        }),
      );

      const result = await updateCampaignUseCase.execute({
        tenantId: "tenant-abc",
        campaignId: "campaign-123",
        description: "Updated notes after completion",
      });

      expect(result.description).toBe("Updated notes after completion");
      expect(mockCampaignRepo.update).toHaveBeenCalled();
    });

    it("should update campaign details successfully when status is FAILED", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sampleCampaign,
        status: "FAILED",
      });
      mockCampaignRepo.update = vi.fn().mockImplementation((_t, _c, data) =>
        Promise.resolve({
          ...sampleCampaign,
          status: "FAILED",
          ...data,
        }),
      );

      const result = await updateCampaignUseCase.execute({
        tenantId: "tenant-abc",
        campaignId: "campaign-123",
        name: "Failed Campaign Renamed",
      });

      expect(result.name).toBe("Failed Campaign Renamed");
      expect(mockCampaignRepo.update).toHaveBeenCalled();
    });

    it("should throw CampaignNotFoundError when campaign does not exist", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue(null);

      await expect(
        updateCampaignUseCase.execute({
          tenantId: "tenant-abc",
          campaignId: "non-existent",
          name: "Name",
        }),
      ).rejects.toThrow(CampaignNotFoundError);
    });

    it("should throw CampaignAlreadyDeletedError when campaign is archived/deleted", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sampleCampaign,
        isDeleted: true,
      });

      await expect(
        updateCampaignUseCase.execute({
          tenantId: "tenant-abc",
          campaignId: "campaign-123",
          name: "Should Fail",
        }),
      ).rejects.toThrow(CampaignAlreadyDeletedError);
    });

    it("should validate and clean required variables when variables are updated", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sampleCampaign,
        status: "RUNNING",
        variables: { company_name: "Acme Corp" },
      });
      mockCampaignRepo.findAssistantWithAgent = vi.fn().mockResolvedValue({
        id: "assistant-1",
        name: "Test Agent",
        platformAgent: {
          id: "pa-1",
          bolnaId: "bolna-agent-1",
          requiredVariables: [
            { name: "company_name", label: "Company", required: true, isEditable: true },
            { name: "rep_name", label: "Rep Name", required: true, isEditable: true },
          ],
        },
      });

      // Missing rep_name and isAgentChanged: true
      await expect(
        updateCampaignUseCase.execute({
          tenantId: "tenant-abc",
          campaignId: "campaign-123",
          assistantId: "assistant-2",
          variables: { company_name: "Acme Corp" },
        }),
      ).rejects.toThrow(MissingRequiredVariablesError);
    });

    it("should resolve assistant when platformAgentId is provided", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sampleCampaign,
        status: "RUNNING",
      });
      mockCampaignRepo.resolveAssistantForPlatformAgent = vi
        .fn()
        .mockResolvedValue(null);

      await expect(
        updateCampaignUseCase.execute({
          tenantId: "tenant-abc",
          campaignId: "campaign-123",
          platformAgentId: "pa-missing",
        }),
      ).rejects.toThrow(PlatformAgentNotFoundError);
    });
  });

  describe("Sarvam Campaign Retry Configuration Update & Synchronization", () => {
    let mockSarvamClient: any;
    let mockEncryptionService: any;
    let mockPlanRepo: any;
    let sarvamUpdateUseCase: UpdateCampaignUseCase;

    const sarvamCampaign = {
      ...sampleCampaign,
      provider: "SARVAM" as const,
      sarvamAgentId: "agent-123",
      sarvamCampaignId: "sarvam-camp-999",
      status: "DRAFT" as const,
    };

    const mockSarvamAgent = {
      id: "agent-123",
      appId: "app-1",
      appVersion: 2,
      attemptsPerSecond: 5,
      connectionConfigs: [
        {
          connection_id: "conn-1",
          agent_phone_number: "+919876543210",
        },
      ],
      apiKey: {
        organizationId: "org-1",
        workspaceId: "ws-1",
        apiKeyEncrypted: "enc:test",
      },
      retryConfig: { max_retries: 2 },
    };

    beforeEach(() => {
      mockSarvamClient = {
        getCampaign: vi.fn().mockResolvedValue({
          campaign_id: "sarvam-camp-999",
          status: "scheduled",
        }),
        updateCampaign: vi.fn().mockResolvedValue({ campaign_id: "sarvam-camp-999" }),
        updateStatus: vi.fn().mockResolvedValue({ campaign_id: "sarvam-camp-999" }),
      };
      mockEncryptionService = {
        decrypt: vi.fn().mockReturnValue("decrypted-api-key"),
      };
      mockPlanRepo = {
        getActivePlanForTenant: vi.fn().mockResolvedValue({
          id: "plan-pro",
          retryAutomation: true,
        }),
      };

      mockCampaignRepo.findSarvamAgentWithApiKey = vi
        .fn()
        .mockResolvedValue(mockSarvamAgent);

      sarvamUpdateUseCase = new UpdateCampaignUseCase(
        mockCampaignRepo as CampaignRepository,
        undefined,
        mockSarvamClient,
        mockEncryptionService,
        mockPlanRepo,
      );
    });

    it("should reject updating retryConfig on Sarvam campaign if status is COMPLETED", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sarvamCampaign,
        status: "COMPLETED",
      });

      await expect(
        sarvamUpdateUseCase.execute({
          tenantId: "tenant-abc",
          campaignId: "campaign-123",
          defaultRetryConfig: { enabled: true, max_retries: 3 },
        }),
      ).rejects.toThrow(CampaignRetryConfigImmutableAfterStartError);
    });

    it("should pause, patch full app_config, and resume when updating retryConfig on a RUNNING Sarvam campaign", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sarvamCampaign,
        status: "RUNNING",
      });
      mockSarvamClient.getCampaign = vi.fn().mockResolvedValue({
        campaign_id: "sarvam-camp-999",
        status: "active",
      });
      mockCampaignRepo.update = vi.fn().mockImplementation((_t, _c, data) =>
        Promise.resolve({
          ...sarvamCampaign,
          status: "RUNNING",
          ...data,
        }),
      );

      await sarvamUpdateUseCase.execute({
        tenantId: "tenant-abc",
        campaignId: "campaign-123",
        defaultRetryConfig: {
          enabled: true,
          max_retries: 3,
          retry_interval_minutes: [60, 240],
        },
      });

      expect(mockSarvamClient.updateStatus).toHaveBeenNthCalledWith(
        1,
        "org-1",
        "ws-1",
        "sarvam-camp-999",
        "decrypted-api-key",
        "pause",
      );
      expect(mockSarvamClient.updateCampaign).toHaveBeenCalledWith(
        "org-1",
        "ws-1",
        "sarvam-camp-999",
        "decrypted-api-key",
        expect.objectContaining({
          app_config: expect.objectContaining({
            retry_config: expect.objectContaining({
              max_retries: 3,
              retry_interval_minutes: [60, 240],
            }),
          }),
        }),
      );
      expect(mockSarvamClient.updateStatus).toHaveBeenNthCalledWith(
        2,
        "org-1",
        "ws-1",
        "sarvam-camp-999",
        "decrypted-api-key",
        "resume",
      );
      expect(mockCampaignRepo.update).toHaveBeenCalled();
    });

    it("should attempt best-effort resume rollback if Sarvam PATCH fails on a RUNNING campaign", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sarvamCampaign,
        status: "RUNNING",
      });
      mockSarvamClient.getCampaign = vi.fn().mockResolvedValue({
        campaign_id: "sarvam-camp-999",
        status: "active",
      });
      mockSarvamClient.updateCampaign = vi
        .fn()
        .mockRejectedValue(new Error("Sarvam PATCH error"));

      await expect(
        sarvamUpdateUseCase.execute({
          tenantId: "tenant-abc",
          campaignId: "campaign-123",
          defaultRetryConfig: { enabled: true, max_retries: 3 },
        }),
      ).rejects.toThrow("Sarvam PATCH error");

      expect(mockSarvamClient.updateStatus).toHaveBeenNthCalledWith(
        1,
        "org-1",
        "ws-1",
        "sarvam-camp-999",
        "decrypted-api-key",
        "pause",
      );
      expect(mockSarvamClient.updateStatus).toHaveBeenNthCalledWith(
        2,
        "org-1",
        "ws-1",
        "sarvam-camp-999",
        "decrypted-api-key",
        "resume",
      );
      expect(mockCampaignRepo.update).not.toHaveBeenCalled();
    });

    it("should reject updating retryConfig on Sarvam campaign if plan forbids retries", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sarvamCampaign,
        status: "DRAFT",
      });
      mockPlanRepo.getActivePlanForTenant = vi.fn().mockResolvedValue({
        id: "plan-basic",
        retryAutomation: false,
      });

      await expect(
        sarvamUpdateUseCase.execute({
          tenantId: "tenant-abc",
          campaignId: "campaign-123",
          defaultRetryConfig: { enabled: true, max_retries: 3 },
        }),
      ).rejects.toThrow(RetryConfigNotAllowedError);
    });

    it("should sync retryConfig with Sarvam API and update DB when status is DRAFT", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sarvamCampaign,
        status: "DRAFT",
      });
      mockCampaignRepo.update = vi.fn().mockImplementation((_t, _c, data) =>
        Promise.resolve({
          ...sarvamCampaign,
          ...data,
        }),
      );

      await sarvamUpdateUseCase.execute({
        tenantId: "tenant-abc",
        campaignId: "campaign-123",
        defaultRetryConfig: {
          enabled: true,
          max_retries: 4,
          retry_interval_minutes: 15,
        },
      });

      expect(mockSarvamClient.updateCampaign).toHaveBeenCalledWith(
        "org-1",
        "ws-1",
        "sarvam-camp-999",
        "decrypted-api-key",
        expect.objectContaining({
          app_config: expect.objectContaining({
            retry_config: expect.objectContaining({
              max_retries: 4,
              retry_interval_minutes: 15,
            }),
          }),
        }),
      );

      expect(mockCampaignRepo.update).toHaveBeenCalledWith(
        "tenant-abc",
        "campaign-123",
        expect.objectContaining({
          defaultRetryConfig: expect.objectContaining({
            enabled: true,
            max_retries: 4,
          }),
        }),
      );
    });

    it("should fail local update if remote Sarvam PATCH fails", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sarvamCampaign,
        status: "DRAFT",
      });
      mockSarvamClient.updateCampaign = vi
        .fn()
        .mockRejectedValue(new Error("Sarvam 500 error"));

      await expect(
        sarvamUpdateUseCase.execute({
          tenantId: "tenant-abc",
          campaignId: "campaign-123",
          defaultRetryConfig: { enabled: true, max_retries: 3 },
        }),
      ).rejects.toThrow("Sarvam 500 error");

      expect(mockCampaignRepo.update).not.toHaveBeenCalled();
    });

    it("should allow updating retryConfig and full app_config when Sarvam campaign is PAUSED", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sarvamCampaign,
        status: "PAUSED",
      });
      mockCampaignRepo.update = vi.fn().mockImplementation((_t, _c, data) =>
        Promise.resolve({
          ...sarvamCampaign,
          status: "PAUSED",
          ...data,
        }),
      );

      await sarvamUpdateUseCase.execute({
        tenantId: "tenant-abc",
        campaignId: "campaign-123",
        defaultRetryConfig: {
          enabled: true,
          max_retries: 3,
          retry_interval_minutes: 10,
        },
      });

      expect(mockSarvamClient.updateCampaign).toHaveBeenCalledWith(
        "org-1",
        "ws-1",
        "sarvam-camp-999",
        "decrypted-api-key",
        expect.objectContaining({
          app_config: expect.objectContaining({
            app_id: "app-1",
            app_version: 2,
            attempts_per_second: 5,
            connection_configs: [
              expect.objectContaining({
                connection_id: "conn-1",
                agent_phone_number: "+919876543210",
              }),
            ],
            retry_config: expect.objectContaining({
              max_retries: 3,
              retry_interval_minutes: 10,
            }),
          }),
        }),
      );
      expect(mockCampaignRepo.update).toHaveBeenCalled();
    });

    it("should allow updating variables and name on RUNNING Sarvam campaign when defaultRetryConfig is unchanged", async () => {
      const existingRetry = {
        enabled: true,
        max_retries: 2,
        retry_interval_minutes: 15,
      };
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sarvamCampaign,
        status: "RUNNING",
        defaultRetryConfig: existingRetry,
        variables: { project_name: "Old Project" },
      });
      mockCampaignRepo.findSarvamAgentWithApiKey = vi.fn().mockResolvedValue({
        ...mockSarvamAgent,
        agentVariables: [
          {
            key: "project_name",
            dataType: "string",
            inputType: "text",
            required: true,
            defaultValue: "",
            description: null,
            isTenantVisible: true,
            isTenantEditable: true,
          },
        ],
        overrides: [],
      });
      mockCampaignRepo.update = vi.fn().mockImplementation((_t, _c, data) =>
        Promise.resolve({
          ...sarvamCampaign,
          status: "RUNNING",
          ...data,
        }),
      );

      const result = await sarvamUpdateUseCase.execute({
        tenantId: "tenant-abc",
        campaignId: "campaign-123",
        name: "Updated Running Name",
        variables: { project_name: "New Project" },
        defaultRetryConfig: {
          enabled: true,
          max_retries: 2,
          retry_interval_minutes: 15,
        },
      });

      expect(result.name).toBe("Updated Running Name");
      expect(result.variables).toEqual({ project_name: "New Project" });
      expect(mockSarvamClient.updateCampaign).not.toHaveBeenCalled();
      expect(mockCampaignRepo.update).toHaveBeenCalledWith(
        "tenant-abc",
        "campaign-123",
        expect.not.objectContaining({
          defaultRetryConfig: expect.anything(),
        }),
      );
    });

    it("should sync endTimestamp and allowedSchedule to Sarvam when campaign is SCHEDULED", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sarvamCampaign,
        status: "SCHEDULED",
        startTimestamp: new Date("2026-05-01T09:00:00.000Z"),
        endTimestamp: new Date("2026-05-10T18:00:00.000Z"),
      });
      mockCampaignRepo.update = vi.fn().mockImplementation((_t, _c, data) =>
        Promise.resolve({
          ...sarvamCampaign,
          status: "SCHEDULED",
          ...data,
        }),
      );

      const newSchedule = {
        allowed_start_time: "09:00",
        allowed_end_time: "19:00",
        allowed_days: ["Monday", "Tuesday"],
        timezone: "Asia/Kolkata",
      };

      await sarvamUpdateUseCase.execute({
        tenantId: "tenant-abc",
        campaignId: "campaign-123",
        endTimestamp: "2026-05-20T18:00:00.000Z",
        allowedSchedule: newSchedule,
      });

      expect(mockSarvamClient.updateCampaign).toHaveBeenCalledWith(
        "org-1",
        "ws-1",
        "sarvam-camp-999",
        "decrypted-api-key",
        expect.objectContaining({
          end_timestamp: "2026-05-20T18:00:00.000Z",
          allowed_schedule: newSchedule,
        }),
      );
    });

    it("should reject Sarvam name over 50 chars, invalid chars, or description over 150 chars", async () => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sarvamCampaign,
        status: "DRAFT",
      });

      await expect(
        sarvamUpdateUseCase.execute({
          tenantId: "tenant-abc",
          campaignId: "campaign-123",
          name: "Lead Outreach image test - 27 Dec 2026 - 28 Dec 2026",
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      await expect(
        sarvamUpdateUseCase.execute({
          tenantId: "tenant-abc",
          campaignId: "campaign-123",
          name: "Invalid @ Name!",
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      await expect(
        sarvamUpdateUseCase.execute({
          tenantId: "tenant-abc",
          campaignId: "campaign-123",
          description: "x".repeat(151),
        }),
      ).rejects.toBeInstanceOf(ValidationError);

      expect(mockSarvamClient.updateCampaign).not.toHaveBeenCalled();
      expect(mockCampaignRepo.update).not.toHaveBeenCalled();
    });
  });

  describe("Sarvam Campaign Variable Updates", () => {
    const sarvamAgentId = "00000000-0000-4000-8000-000000000001";

    const sarvamAgentWithVariables = {
      id: sarvamAgentId,
      name: "Sarvam Sales Agent",
      appId: "app-1",
      appVersion: 1,
      attemptsPerSecond: 10,
      agentVariables: [
        {
          key: "project_name",
          dataType: "string",
          inputType: "text",
          required: true,
          defaultValue: "",
          description: null,
          isTenantVisible: true,
          isTenantEditable: true,
        },
        {
          key: "budget",
          dataType: "string",
          inputType: "text",
          required: true,
          defaultValue: "",
          description: null,
          isTenantVisible: true,
          isTenantEditable: true,
        },
      ],
      connectionConfigs: {},
      retryConfig: { max_retries: 0 },
      allowTenantVisible: true,
      status: "ACTIVE",
      apiKey: {
        id: "key-1",
        tenantId: "tenant-abc",
        apiKeyEncrypted: "enc:test",
        workspaceId: "ws-1",
        organizationId: "org-1",
        isActive: true,
      },
      overrides: [{ variableOverrides: { budget: "₹50L" } }],
    };

    beforeEach(() => {
      mockCampaignRepo.findById = vi.fn().mockResolvedValue({
        ...sampleCampaign,
        provider: "SARVAM",
        sarvamAgentId,
        assistantId: undefined,
        variables: {
          project_name: "Old Project",
          custom_note: "old custom value",
        },
      });
      mockCampaignRepo.findSarvamAgentWithApiKey = vi
        .fn()
        .mockResolvedValue(sarvamAgentWithVariables);
      mockCampaignRepo.update = vi.fn().mockImplementation((_t, _c, data) =>
        Promise.resolve({
          ...sampleCampaign,
          provider: "SARVAM",
          sarvamAgentId,
          ...data,
        }),
      );
    });

    it("should persist tenant-created variables and applied overrides for Sarvam campaigns", async () => {
      await updateCampaignUseCase.execute({
        tenantId: "tenant-abc",
        campaignId: "campaign-123",
        variables: {
          project_name: "New Project",
          custom_note: "new custom value",
        },
      });

      expect(mockCampaignRepo.update).toHaveBeenCalledWith(
        "tenant-abc",
        "campaign-123",
        expect.objectContaining({
          variables: {
            project_name: "New Project",
            custom_note: "new custom value",
            budget: "₹50L",
          },
        }),
      );
    });

    it("should reject Sarvam variable updates when a required variable is missing", async () => {
      mockCampaignRepo.findSarvamAgentWithApiKey = vi.fn().mockResolvedValue({
        ...sarvamAgentWithVariables,
        overrides: [],
      });

      await expect(
        updateCampaignUseCase.execute({
          tenantId: "tenant-abc",
          campaignId: "campaign-123",
          variables: {
            project_name: "New Project",
          },
        }),
      ).rejects.toThrow(MissingRequiredVariablesError);

      expect(mockCampaignRepo.update).not.toHaveBeenCalled();
    });
  });

  describe("AdminCampaignController.update presentation handling", () => {
    it("should return HTTP 200 with 'Campaign updated successfully' message", async () => {
      const mockUseCase = {
        execute: vi.fn().mockResolvedValue({
          ...sampleCampaign,
          status: "RUNNING",
          name: "Updated via Controller",
        }),
      };

      const controller = new AdminCampaignController(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        mockUseCase as any,
      );

      const req = {
        params: { id: "campaign-123" },
        query: { tenantId: "tenant-abc" },
        body: {
          name: "Updated via Controller",
        },
      } as unknown as Request;

      const res = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      } as unknown as Response;

      const next = vi.fn();

      await controller.update(req, res, next);

      expect(res.status).toHaveBeenCalledWith(200);
      expect(res.json).toHaveBeenCalledWith(
        expect.objectContaining({
          success: true,
          message: "Campaign updated successfully",
          data: expect.objectContaining({
            name: "Updated via Controller",
          }),
        }),
      );

      // Verify updateDraft alias delegates to update
      expect(controller.updateDraft).toBe(controller.update);
    });

    it("should forward sarvamAgentId to the update use case", async () => {
      const sarvamAgentId = "00000000-0000-4000-8000-000000000001";
      const mockUseCase = {
        execute: vi.fn().mockResolvedValue({
          ...sampleCampaign,
          provider: "SARVAM",
          sarvamAgentId,
        }),
      };

      const controller = new AdminCampaignController(
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        {} as any,
        mockUseCase as any,
      );

      const req = {
        params: { id: "campaign-123" },
        query: { tenantId: "tenant-abc" },
        body: {
          sarvamAgentId,
          variables: { project_name: "New Project" },
        },
      } as unknown as Request;

      const res = {
        status: vi.fn().mockReturnThis(),
        json: vi.fn(),
      } as unknown as Response;

      await controller.update(req, res, vi.fn());

      expect(mockUseCase.execute).toHaveBeenCalledWith(
        expect.objectContaining({
          tenantId: "tenant-abc",
          campaignId: "campaign-123",
          sarvamAgentId,
          variables: { project_name: "New Project" },
        }),
      );
    });
  });
});
