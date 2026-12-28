// modules/campaigns/application/use-cases/update-campaign.use-case.ts

import type {
  CampaignRepository,
  UpdateCampaignData,
  AssistantWithAgentData,
} from "../interfaces/campaign-repository.interface";
import type { Logger } from "../../../../shared/logging/logger.interface";
import type {
  ISarvamCampaignClient,
  SarvamAllowedSchedule,
  SarvamCampaignAppConfig,
  CreateSarvamCampaignPayload,
} from "../../infrastructure/clients/sarvam-campaign.client";
import type { ISarvamApiKeyEncryptionService } from "../../../sarvam-api-keys/application/interfaces/sarvam-api-key-encryption.interface";
import type { PlanRepository } from "../../../plans/application/interfaces/plan-repository.interface";
import {
  CampaignNotFoundError,
  CampaignAlreadyDeletedError,
  CampaignAssistantNotFoundError,
  CampaignScheduleRequiredError,
  MissingRequiredVariablesError,
  InvalidCampaignVariableValueError,
  CampaignRetryConfigImmutableAfterStartError,
  RetryConfigNotAllowedError,
} from "../../domain/errors/campaign.errors";
import { AppError } from "../../../../shared/errors/app.error";
import { ValidationError } from "../../../../shared/errors/validation.error";
import { HttpStatus } from "../../../../shared/constants/http-status";
import { env } from "../../../../shared/config/env";
import { PlatformAgentNotFoundError } from "../../../platform-agents/domain/errors/platform-agent.errors";
import { validateAndCleanVariables } from "../../domain/rules/campaign-variable.rules";
import { validateSarvamCampaignMetadata } from "../../domain/rules/sarvam-campaign-validation.rules";
import { validateSarvamCampaignVariables } from "../../../sarvam-agents/domain/rules/sarvam-variable.rules";
import { SarvamAgentMapper } from "../../../sarvam-agents/application/mappers/sarvam-agent.mapper";
import {
  resolveSarvamCampaignRetry,
  areSarvamRetryConfigsEqual,
} from "../../../sarvam-agents/domain/rules/sarvam-retry-config.rules";
import type { CampaignEntityData } from "../../domain/entities/campaign.entity";

const SARVAM_CONFIG_MUTABLE_STATUSES = new Set([
  "DRAFT",
  "SCHEDULED",
  "PAUSED",
  "RUNNING",
]);
const MAX_SARVAM_DURATION_DAYS = 90;
const MAX_SARVAM_DURATION_MS = MAX_SARVAM_DURATION_DAYS * 24 * 60 * 60 * 1000;

export interface UpdateCampaignParams {
  tenantId?: string;
  campaignId: string;
  name?: string;
  description?: string | null;
  platformAgentId?: string;
  assistantId?: string;
  sarvamAgentId?: string;
  startTimestamp?: string | null;
  endTimestamp?: string | null;
  allowedSchedule?: Record<string, unknown> | null;
  variables?: Record<string, string>;
  defaultRetryConfig?: Record<string, unknown> | null;
}

export class UpdateCampaignUseCase {
  constructor(
    private readonly campaignRepo: CampaignRepository,
    private readonly logger?: Logger,
    private readonly sarvamCampaignClient?: ISarvamCampaignClient,
    private readonly sarvamEncryptionService?: ISarvamApiKeyEncryptionService,
    private readonly planRepo?: PlanRepository,
  ) {}

  async execute(input: UpdateCampaignParams): Promise<CampaignEntityData> {
    const { campaignId } = input;

    // 1. Fetch campaign and verify existence
    const campaign = input.tenantId
      ? await this.campaignRepo.findById(input.tenantId, campaignId)
      : await this.campaignRepo.findByIdGlobal(campaignId);

    if (!campaign) {
      throw new CampaignNotFoundError();
    }

    const tenantId = campaign.tenantId;

    if (campaign.isDeleted) {
      throw new CampaignAlreadyDeletedError();
    }

    if (
      campaign.provider === "SARVAM" &&
      (input.name !== undefined || input.description !== undefined)
    ) {
      const sarvamMetadataIssues = validateSarvamCampaignMetadata({
        name: input.name,
        description: input.description,
      });
      if (sarvamMetadataIssues.length > 0) {
        throw new ValidationError(sarvamMetadataIssues);
      }
    }

    // 2. Resolve assistant / platform agent if provided
    let targetAssistantId = campaign.assistantId;
    let isAgentChanged = false;
    let targetAssistant: AssistantWithAgentData | null = null;
    const targetSarvamAgentId = input.sarvamAgentId ?? campaign.sarvamAgentId;
    const isSarvamAgentChanged = Boolean(
      input.sarvamAgentId && input.sarvamAgentId !== campaign.sarvamAgentId,
    );

    if (input.assistantId && input.assistantId !== campaign.assistantId) {
      targetAssistant = await this.campaignRepo.findAssistantWithAgent(
        tenantId,
        input.assistantId,
      );
      if (!targetAssistant) {
        throw new CampaignAssistantNotFoundError();
      }
      targetAssistantId = targetAssistant.id;
      isAgentChanged = true;
    } else if (input.platformAgentId) {
      targetAssistant = await this.campaignRepo.resolveAssistantForPlatformAgent(
        tenantId,
        input.platformAgentId,
      );
      if (!targetAssistant) {
        throw new PlatformAgentNotFoundError(input.platformAgentId);
      }
      if (targetAssistant.id !== campaign.assistantId) {
        targetAssistantId = targetAssistant.id;
        isAgentChanged = true;
      }
    }

    // 3. Validate and clean variables if variables provided or agent changed
    let cleanedVariables: Record<string, string> | undefined = undefined;

    if (input.variables !== undefined || isAgentChanged || isSarvamAgentChanged) {
      if (!targetAssistant && targetAssistantId) {
        targetAssistant = await this.campaignRepo.findAssistantWithAgent(
          tenantId,
          targetAssistantId,
        );
      }

      const currentVariables =
        (campaign.variables as Record<string, string> | null) ?? {};
      const variablesToValidate =
        input.variables !== undefined
          ? isAgentChanged || isSarvamAgentChanged
            ? input.variables
            : { ...currentVariables, ...input.variables }
          : currentVariables;

      if (targetAssistant) {
        const { cleaned, missing } = validateAndCleanVariables(
          targetAssistant.platformAgent.requiredVariables,
          variablesToValidate,
        );

        if (missing.length > 0) {
          throw new MissingRequiredVariablesError(missing);
        }

        cleanedVariables = cleaned;
      } else if (targetSarvamAgentId) {
        const sarvamAgent = await this.campaignRepo.findSarvamAgentWithApiKey(
          tenantId,
          targetSarvamAgentId,
        );

        if (sarvamAgent) {
          const sarvamMapper = new SarvamAgentMapper();
          const tenantOverrides =
            (sarvamAgent.overrides?.[0]?.variableOverrides as Record<
              string,
              string
            >) ?? {};

          const { cleaned, missing, invalidValues } =
            validateSarvamCampaignVariables(
              sarvamMapper.parseAgentVariables(sarvamAgent.agentVariables),
              variablesToValidate,
              tenantOverrides,
            );

          if (missing.length > 0) {
            throw new MissingRequiredVariablesError(missing);
          }

          if (invalidValues.length > 0) {
            throw new InvalidCampaignVariableValueError(invalidValues);
          }

          cleanedVariables = cleaned;
        }
      }
    }

    // 4. Handle defaultRetryConfig, schedule updates & Sarvam synchronization
    let resolvedDefaultRetryConfig = input.defaultRetryConfig;
    const isSarvam = campaign.provider === "SARVAM";
    const isSarvamConfigMutable = SARVAM_CONFIG_MUTABLE_STATUSES.has(campaign.status);

    const isRetryConfigChanged =
      input.defaultRetryConfig !== undefined &&
      (isSarvam
        ? !areSarvamRetryConfigsEqual(
            campaign.defaultRetryConfig as any,
            input.defaultRetryConfig as any,
          )
        : true);

    const normalizeIso = (val: Date | string | null | undefined): string | null => {
      if (!val) return null;
      const d = val instanceof Date ? val : new Date(val);
      return Number.isNaN(d.getTime()) ? null : d.toISOString();
    };

    const isEndTimestampChanged =
      input.endTimestamp !== undefined &&
      normalizeIso(input.endTimestamp) !== normalizeIso(campaign.endTimestamp);

    const isAllowedScheduleChanged =
      input.allowedSchedule !== undefined &&
      JSON.stringify(input.allowedSchedule ?? null) !==
        JSON.stringify(campaign.allowedSchedule ?? null);

    let sarvamProviderRetryConfig: ReturnType<typeof resolveSarvamCampaignRetry>["providerConfig"] | undefined;

    if (isRetryConfigChanged) {
      if (isSarvam) {
        if (!isSarvamConfigMutable) {
          throw new CampaignRetryConfigImmutableAfterStartError(campaign.status);
        }

        const activePlan = this.planRepo
          ? await this.planRepo.getActivePlanForTenant(tenantId)
          : null;
        const retryAllowed = activePlan ? activePlan.retryAutomation : true;

        if (
          input.defaultRetryConfig &&
          (input.defaultRetryConfig as any).enabled &&
          !retryAllowed
        ) {
          throw new RetryConfigNotAllowedError();
        }

        const resolved = resolveSarvamCampaignRetry(
          (campaign.defaultRetryConfig as any) ?? { max_retries: 0 },
          (input.defaultRetryConfig as any) ?? undefined,
          retryAllowed,
        );

        sarvamProviderRetryConfig = resolved.providerConfig;
        resolvedDefaultRetryConfig =
          resolved.persistedConfig as unknown as Record<string, unknown>;
      } else if (campaign.provider === "BOLNA" && input.defaultRetryConfig) {
        const activePlan = this.planRepo
          ? await this.planRepo.getActivePlanForTenant(tenantId)
          : null;
        const retryAllowed = activePlan ? activePlan.retryAutomation : true;

        if ((input.defaultRetryConfig as any).enabled && !retryAllowed) {
          throw new RetryConfigNotAllowedError();
        }
      }
    }

    if (isSarvam && (isEndTimestampChanged || isAllowedScheduleChanged)) {
      if (!isSarvamConfigMutable) {
        throw new AppError(
          HttpStatus.CONFLICT,
          `Campaign schedule cannot be modified when status is '${campaign.status}'.`,
          "CAMPAIGN_SCHEDULE_IMMUTABLE",
        );
      }

      const effectiveStart =
        input.startTimestamp !== undefined
          ? input.startTimestamp
            ? new Date(input.startTimestamp)
            : null
          : campaign.startTimestamp ?? null;
      const effectiveEnd =
        input.endTimestamp !== undefined
          ? input.endTimestamp
            ? new Date(input.endTimestamp)
            : null
          : campaign.endTimestamp ?? null;

      if (effectiveStart && effectiveEnd) {
        if (effectiveEnd <= effectiveStart) {
          throw new CampaignScheduleRequiredError(
            "endTimestamp must be after startTimestamp",
          );
        }
        if (effectiveEnd.getTime() - effectiveStart.getTime() > MAX_SARVAM_DURATION_MS) {
          throw new CampaignScheduleRequiredError(
            `Campaign duration cannot exceed ${MAX_SARVAM_DURATION_DAYS} days from start date`,
          );
        }
      }
    }

    if (
      isSarvam &&
      isSarvamConfigMutable &&
      campaign.sarvamCampaignId &&
      this.sarvamCampaignClient &&
      this.sarvamEncryptionService &&
      targetSarvamAgentId
    ) {
      const sarvamPatch: Partial<CreateSarvamCampaignPayload> = {};

      if (input.name !== undefined && input.name.trim() !== campaign.name) {
        sarvamPatch.name = input.name.trim();
      }
      if (
        input.description !== undefined &&
        input.description !== campaign.description
      ) {
        sarvamPatch.description = input.description;
      }
      if (isEndTimestampChanged && input.endTimestamp) {
        sarvamPatch.end_timestamp = new Date(input.endTimestamp).toISOString();
      }
      if (isAllowedScheduleChanged && input.allowedSchedule) {
        sarvamPatch.allowed_schedule =
          input.allowedSchedule as unknown as SarvamAllowedSchedule;
      }

      const requiresSarvamSyncOnRunning =
        Boolean(sarvamProviderRetryConfig) ||
        isEndTimestampChanged ||
        isAllowedScheduleChanged;

      const shouldSyncSarvam =
        campaign.status !== "RUNNING"
          ? Boolean(sarvamProviderRetryConfig) || Object.keys(sarvamPatch).length > 0
          : requiresSarvamSyncOnRunning;

      if (shouldSyncSarvam) {
        const sarvamAgent = await this.campaignRepo.findSarvamAgentWithApiKey(
          tenantId,
          targetSarvamAgentId,
        );

        if (sarvamAgent) {
          if (sarvamProviderRetryConfig) {
            const webhookSecret = env.sarvam.webhookSecret;
            const baseWebhookUrl = env.webhook.baseUrl
              ? `${env.webhook.baseUrl}/api/webhooks/sarvam`
              : "https://api.kooi.in/api/webhooks/sarvam";
            const webhookUrl = webhookSecret
              ? `${baseWebhookUrl}?secret=${encodeURIComponent(webhookSecret)}`
              : baseWebhookUrl;

            const appConfig: SarvamCampaignAppConfig = {
              app_id: sarvamAgent.appId,
              app_type: "agent",
              app_version: sarvamAgent.appVersion,
              attempts_per_second: sarvamAgent.attemptsPerSecond ?? 1,
              connection_configs: (
                (sarvamAgent.connectionConfigs as Array<{
                  connection_id: string;
                  agent_phone_number?: string;
                  phone_numbers?: string[];
                }>) ?? []
              ).map((cfg) => ({
                connection_id: cfg.connection_id,
                agent_phone_number:
                  cfg.agent_phone_number || cfg.phone_numbers?.[0] || "",
                phone_numbers:
                  Array.isArray(cfg.phone_numbers) && cfg.phone_numbers.length > 0
                    ? cfg.phone_numbers
                    : cfg.agent_phone_number
                      ? [cfg.agent_phone_number]
                      : [],
              })),
              retry_config: sarvamProviderRetryConfig,
              webhook_config: {
                url: webhookUrl,
                metadata: {
                  tenantId,
                  campaignId,
                  secret: webhookSecret,
                },
              },
            };

            sarvamPatch.app_config = appConfig;
          }

          const decryptedApiKey = this.sarvamEncryptionService.decrypt(
            sarvamAgent.apiKey.apiKeyEncrypted,
          );
          const orgId = sarvamAgent.apiKey.organizationId;
          const workspaceId = sarvamAgent.apiKey.workspaceId;

          const liveCampaign =
            typeof this.sarvamCampaignClient.getCampaign === "function"
              ? await this.sarvamCampaignClient.getCampaign(
                  orgId,
                  workspaceId,
                  campaign.sarvamCampaignId,
                  decryptedApiKey,
                )
              : null;
          const liveStatus = liveCampaign?.status?.toLowerCase();

          if (liveStatus === "ended" || liveStatus === "cancelled") {
            throw new CampaignRetryConfigImmutableAfterStartError(campaign.status);
          }

          const needsPauseResume =
            liveStatus === "active" ||
            (!liveStatus && campaign.status === "RUNNING");

          if (needsPauseResume) {
            await this.sarvamCampaignClient.updateStatus(
              orgId,
              workspaceId,
              campaign.sarvamCampaignId,
              decryptedApiKey,
              "pause",
            );

            try {
              await this.sarvamCampaignClient.updateCampaign(
                orgId,
                workspaceId,
                campaign.sarvamCampaignId,
                decryptedApiKey,
                sarvamPatch,
              );
            } catch (patchErr) {
              this.logger?.error(
                "Sarvam updateCampaign failed after pause; attempting best-effort resume",
                patchErr,
                {
                  action: "campaign.admin_update.sarvam_patch_failed",
                  tenantId,
                  campaignId,
                  sarvamCampaignId: campaign.sarvamCampaignId,
                },
              );
              await this.sarvamCampaignClient
                .updateStatus(
                  orgId,
                  workspaceId,
                  campaign.sarvamCampaignId,
                  decryptedApiKey,
                  "resume",
                )
                .catch((resumeErr) => {
                  this.logger?.error(
                    "Best-effort Sarvam campaign resume failed after patch error",
                    resumeErr,
                    {
                      action: "campaign.admin_update.sarvam_rollback_resume_failed",
                      tenantId,
                      campaignId,
                      sarvamCampaignId: campaign.sarvamCampaignId,
                    },
                  );
                });
              throw patchErr;
            }

            await this.sarvamCampaignClient.updateStatus(
              orgId,
              workspaceId,
              campaign.sarvamCampaignId,
              decryptedApiKey,
              "resume",
            );
          } else {
            await this.sarvamCampaignClient.updateCampaign(
              orgId,
              workspaceId,
              campaign.sarvamCampaignId,
              decryptedApiKey,
              sarvamPatch,
            );
          }
        }
      }
    }

    // 5. Construct update payload
    const updateData: UpdateCampaignData = {
      ...(input.name !== undefined && { name: input.name.trim() }),
      ...(input.description !== undefined && { description: input.description }),
      ...(isAgentChanged && { assistantId: targetAssistantId }),
      ...(isSarvamAgentChanged && { sarvamAgentId: targetSarvamAgentId }),
      ...(input.startTimestamp !== undefined && {
        startTimestamp: input.startTimestamp,
      }),
      ...(input.endTimestamp !== undefined && {
        endTimestamp: input.endTimestamp,
      }),
      ...(input.allowedSchedule !== undefined && {
        allowedSchedule: input.allowedSchedule,
      }),
      ...(cleanedVariables !== undefined && { variables: cleanedVariables }),
      ...(isRetryConfigChanged && {
        defaultRetryConfig: resolvedDefaultRetryConfig,
      }),
    };

    const updated = await this.campaignRepo.update(
      tenantId,
      campaignId,
      updateData,
    );

    this.logger?.info("Campaign updated by Platform Admin", {
      action: "campaign.admin_update",
      tenantId,
      campaignId,
      status: campaign.status,
      isAgentChanged,
      updatedFields: Object.keys(updateData),
    });

    return updated;
  }
}

// Backward-compatibility aliases
export { UpdateCampaignUseCase as UpdateDraftCampaignUseCase };
export type { UpdateCampaignParams as UpdateDraftCampaignParams };
