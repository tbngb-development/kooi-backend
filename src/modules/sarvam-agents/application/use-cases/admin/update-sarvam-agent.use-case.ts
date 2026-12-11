import type { ISarvamAgentRepository } from "../../interfaces/sarvam-agent-repository.interface";
import type { ISarvamApiKeyRepository } from "../../../../sarvam-api-keys/application/interfaces/sarvam-api-key-repository.interface";
import type { SarvamAgentMapper } from "../../mappers/sarvam-agent.mapper";
import type {
  UpdateSarvamAgentDTO,
  SarvamAgentAdminResponseDTO,
} from "../../dto/sarvam-agent.dto";
import {
  SarvamAgentNotFoundError,
  SarvamAgentDuplicateAppIdError,
  SarvamAgentInvalidOverrideError,
  SarvamAgentInvalidApiKeyError,
  SarvamAgentInactiveApiKeyError,
} from "../../../domain/errors/sarvam-agent.errors";
import { ValidationError } from "../../../../../shared/errors/validation.error";
import type { Logger } from "../../../../../shared/logging/logger.interface";
import {
  type DiscordEvent,
  type IDiscordEventsPublisher,
  noopDiscordEventsPublisher,
} from "../../../../../shared/config/external/notifications/discordevents-publisher";
import {
  validateConnectionConfigs,
  validateRetryConfig,
  validateSarvamAgentVariables,
} from "../../../domain/rules/sarvam-agent-config.rules";
import type {
  SarvamAgentVariable,
  SarvamConnectionConfig,
  SarvamRetryConfig,
  SarvamOutputVariable,
} from "../../../domain/types/sarvam-agent.types";
import type { ISarvamConnectionBillingRepository } from "../../interfaces/sarvam-connection-billing-repository.interface";
import type { SyncTenantTelephonyConnectionsUseCase } from "../billing/sync-tenant-telephony-connections.use-case";
import { assertNoSharedConnectionRentalConflicts } from "../billing/shared-connection-validation.helper";

export class UpdateSarvamAgentUseCase {
  constructor(
    private readonly repository: ISarvamAgentRepository,
    private readonly apiKeyRepository: ISarvamApiKeyRepository,
    private readonly mapper: SarvamAgentMapper,
    private readonly logger?: Logger,
    private readonly notifications: IDiscordEventsPublisher = noopDiscordEventsPublisher,
    private readonly syncTelephonyConnections?: SyncTenantTelephonyConnectionsUseCase,
    private readonly billingRepo?: ISarvamConnectionBillingRepository,
  ) {}

  async execute(
    dto: UpdateSarvamAgentDTO,
  ): Promise<SarvamAgentAdminResponseDTO> {
    const existing = await this.repository.findById(dto.id);
    if (!existing) {
      throw new SarvamAgentNotFoundError(dto.id);
    }

    const isApiKeyChanged =
      dto.apiKeyId !== undefined &&
      dto.apiKeyId.trim() !== "" &&
      dto.apiKeyId !== existing.apiKeyId;

    const targetApiKeyId = isApiKeyChanged ? dto.apiKeyId! : existing.apiKeyId;
    let targetTenantId = existing.apiKey?.tenantId;

    if (isApiKeyChanged) {
      const apiKey = await this.apiKeyRepository.findById(targetApiKeyId);
      if (!apiKey) {
        throw new SarvamAgentInvalidApiKeyError(targetApiKeyId);
      }
      if (!apiKey.isActive) {
        throw new SarvamAgentInactiveApiKeyError(targetApiKeyId);
      }
      targetTenantId = apiKey.tenantId;
    }

    const effectiveAppId =
      dto.appId !== undefined ? dto.appId.trim() : existing.appId;
    if (!effectiveAppId) {
      throw new SarvamAgentInvalidOverrideError("appId cannot be empty.");
    }

    if (isApiKeyChanged || dto.appId !== undefined) {
      const duplicateExists = await this.repository.existsForApiKeyAndAppId(
        targetApiKeyId,
        effectiveAppId,
        isApiKeyChanged ? undefined : existing.id,
      );
      if (duplicateExists) {
        throw new SarvamAgentDuplicateAppIdError(
          targetApiKeyId,
          effectiveAppId,
        );
      }
    }

    // Validate variables if provided
    let validatedVariables: SarvamAgentVariable[] | undefined = undefined;
    const effectiveVarKeys = new Set<string>();
    if (dto.agentVariables !== undefined) {
      validatedVariables = validateSarvamAgentVariables(dto.agentVariables);
      for (const v of validatedVariables) {
        effectiveVarKeys.add(v.key);
      }
    } else {
      const existingVars = this.mapper.parseAgentVariables(existing.agentVariables);
      for (const v of existingVars) {
        effectiveVarKeys.add(v.key);
      }
    }

    // Validate output variables if provided
    let validatedOutputVariables: SarvamOutputVariable[] | undefined = undefined;
    if (dto.outputVariables !== undefined) {
      const outNames = new Set<string>();
      validatedOutputVariables = [];
      for (const out of dto.outputVariables) {
        const name = out.name.trim();
        if (!name) {
          throw new SarvamAgentInvalidOverrideError(
            "Output variable name cannot be empty.",
          );
        }
        if (outNames.has(name)) {
          throw new SarvamAgentInvalidOverrideError(
            `Duplicate output variable name '${name}' defined.`,
          );
        }
        outNames.add(name);

        const type = out.type === "enum" ? "enum" : "string";
        let options: string[] | undefined = undefined;

        if (type === "enum") {
          const rawOptions = Array.isArray(out.options) ? out.options : [];
          const cleanOptions = rawOptions
            .map((o) => String(o).trim())
            .filter(Boolean);

          if (cleanOptions.length === 0) {
            throw new SarvamAgentInvalidOverrideError(
              `Enum output variable '${name}' must have at least one valid option.`,
            );
          }

          const uniqueOptions = new Set(cleanOptions.map((o) => o.toLowerCase()));
          if (uniqueOptions.size !== cleanOptions.length) {
            throw new SarvamAgentInvalidOverrideError(
              `Enum output variable '${name}' has duplicate options.`,
            );
          }
          options = cleanOptions;
        }

        validatedOutputVariables.push({
          name,
          description: out.description.trim(),
          type,
          options: options ?? [],
        });
      }
    }

    // Validate welcome message template
    if (
      dto.outputVariables !== undefined &&
      dto.goals === undefined &&
      existing.goals &&
      existing.goals.length > 0
    ) {
      for (const goal of existing.goals) {
        const outVar = validatedOutputVariables?.find(
          (v) => v.name.trim() === goal.outputVariableName.trim(),
        );
        if (
          !outVar ||
          outVar.type !== "enum" ||
          !outVar.options?.includes(goal.expectedValue)
        ) {
          throw new SarvamAgentInvalidOverrideError(
            `Cannot modify or remove output variable '${goal.outputVariableName}' because goal '${goal.displayName}' depends on it. Update or remove the goal first.`,
          );
        }
      }
    }

    const validatedWelcomeMessage = dto.welcomeMessage;
    if (validatedWelcomeMessage !== undefined) {
      if (
        validatedWelcomeMessage.customTemplate &&
        validatedWelcomeMessage.customTemplate.trim()
      ) {
        const matches =
          validatedWelcomeMessage.customTemplate.match(/\{\{([^}]+)\}\}/g) || [];
        const referencedKeys = matches.map((m) => m.slice(2, -2).trim());

        for (const refKey of referencedKeys) {
          if (!effectiveVarKeys.has(refKey)) {
            throw new SarvamAgentInvalidOverrideError(
              `Welcome message references undefined variable '{{${refKey}}}'. Please define it in agent variables first.`,
            );
          }
        }
        validatedWelcomeMessage.interpolationVariables = referencedKeys;
      }
    }

    // Validate connectionConfigs (preserving omitted monthly_rental_paisa for existing pairs)
    const existingConfigs = this.mapper.parseConnectionConfigs(
      existing.connectionConfigs,
    );
    let validatedConnectionConfigs: SarvamConnectionConfig[] | undefined;
    if (dto.connectionConfigs !== undefined) {
      const existingRentals = new Map(
        existingConfigs.map((c) => [
          `${c.connection_id}::${c.agent_phone_number ?? ""}`,
          c.monthly_rental_paisa ?? 0,
        ]),
      );
      validatedConnectionConfigs = validateConnectionConfigs(
        dto.connectionConfigs,
      ).map((c) => ({
        ...c,
        monthly_rental_paisa:
          c.monthly_rental_paisa ??
          existingRentals.get(
            `${c.connection_id}::${c.agent_phone_number ?? ""}`,
          ) ??
          0,
      }));
    } else if (existingConfigs.length === 0) {
      throw new ValidationError([
        {
          field: "connectionConfigs",
          message:
            "This agent currently has an incomplete configuration. At least one telephony connection configuration is required to update this agent.",
        },
      ]);
    }

    const effectiveStatus = dto.status ?? existing.status;
    const effectiveConfigs = validatedConnectionConfigs ?? existingConfigs;
    const shouldSyncConnections =
      dto.connectionConfigs !== undefined ||
      isApiKeyChanged ||
      (dto.status !== undefined && dto.status !== existing.status);

    if (
      targetTenantId &&
      effectiveStatus === "ACTIVE" &&
      (dto.connectionConfigs !== undefined ||
        isApiKeyChanged ||
        dto.status === "ACTIVE")
    ) {
      await assertNoSharedConnectionRentalConflicts({
        billingRepo: this.billingRepo,
        tenantId: targetTenantId,
        excludeAgentId: existing.id,
        configs: effectiveConfigs,
      });
    }

    // Validate retryConfig if provided
    let validatedRetryConfig: SarvamRetryConfig | undefined;
    if (dto.retryConfig !== undefined) {
      validatedRetryConfig = validateRetryConfig(dto.retryConfig);
    }

    if (isApiKeyChanged) {
      const { hasDependents, campaignCount, callCount } =
        await this.repository.hasDependentRecords(existing.id);

      if (hasDependents) {
        const newAgent = await this.repository.cloneWithNewApiKey(existing.id, {
          name: dto.name !== undefined ? dto.name.trim() : existing.name,
          apiKeyId: targetApiKeyId,
          appId: effectiveAppId,
          appVersion:
            dto.appVersion !== undefined
              ? Math.max(1, dto.appVersion)
              : existing.appVersion,
          attemptsPerSecond:
            dto.attemptsPerSecond !== undefined
              ? dto.attemptsPerSecond
              : existing.attemptsPerSecond,
          gender: dto.gender !== undefined ? dto.gender : existing.gender,
          type: dto.type ?? existing.type,
          audioUrl: dto.audioUrl !== undefined ? dto.audioUrl : existing.audioUrl,
          audioRecordings:
            dto.audioRecordings !== undefined
              ? dto.audioRecordings
              : this.mapper.parseAudioRecordings(
                  existing.audioRecordings,
                  existing.audioUrl,
                ),
          agentVariables:
            validatedVariables ??
            this.mapper.parseAgentVariables(existing.agentVariables),
          welcomeMessage:
            validatedWelcomeMessage ??
            this.mapper.parseWelcomeMessage(existing.welcomeMessage),
          outputVariables:
            validatedOutputVariables ??
            this.mapper.parseOutputVariables(existing.outputVariables),
          connectionConfigs:
            validatedConnectionConfigs ??
            this.mapper.parseConnectionConfigs(existing.connectionConfigs),
          retryConfig:
            validatedRetryConfig ??
            this.mapper.parseRetryConfig(existing.retryConfig),
          allowedSchedule:
            dto.allowedSchedule !== undefined
              ? dto.allowedSchedule
              : this.mapper.parseAllowedSchedule(existing.allowedSchedule),
          allowTenantVisible:
            dto.allowTenantVisible !== undefined
              ? dto.allowTenantVisible
              : existing.allowTenantVisible,
          status: dto.status ?? (existing.status as "ACTIVE" | "ARCHIVED"),
          goals:
            dto.goals !== undefined
              ? dto.goals.map((g) => ({
                  outputVariableName: g.outputVariableName,
                  expectedValue: g.expectedValue,
                  displayName: g.displayName,
                  sortOrder: g.sortOrder ?? 0,
                }))
              : (existing.goals || []).map((g) => ({
                  outputVariableName: g.outputVariableName,
                  expectedValue: g.expectedValue,
                  displayName: g.displayName,
                  sortOrder: g.sortOrder ?? 0,
                })),
          createdBy: dto.updatedBy ?? existing.createdBy,
        });

        this.logger?.info(
          "Sarvam Agent reassigned via Copy-on-Write due to dependent records",
          {
            action: "sarvam_agent.reassigned_cow",
            originalAgentId: existing.id,
            newAgentId: newAgent.id,
            targetApiKeyId,
            campaignCount,
            callCount,
            updatedBy: dto.updatedBy,
          },
        );

        await this.publishAppIdChangedIfNeeded({
          existing,
          agentId: newAgent.id,
          agentName: newAgent.name,
          previousAppId: existing.appId,
          newAppId: newAgent.appId,
          appVersion: newAgent.appVersion,
          variableCount: this.mapper.parseAgentVariables(
            newAgent.agentVariables,
          ).length,
          updatedVariablesInSameRequest: dto.agentVariables !== undefined,
          updatedBy: dto.updatedBy,
        });

        const billings = await this.resolveAdminBillingsAfterUpdate({
          shouldSync: shouldSyncConnections,
          previousTenantId: existing.apiKey?.tenantId,
          currentTenantId: newAgent.apiKey?.tenantId,
          triggeredBy: dto.updatedBy,
          agentId: newAgent.id,
        });

        return this.mapper.toAdminDTO(newAgent, billings);
      }
    }

    const updated = await this.repository.update(dto.id, {
      ...(dto.name !== undefined && { name: dto.name.trim() }),
      ...(isApiKeyChanged && { apiKeyId: targetApiKeyId }),
      ...(dto.appId !== undefined && { appId: dto.appId.trim() }),
      ...(dto.appVersion !== undefined && {
        appVersion: Math.max(1, dto.appVersion),
      }),
      ...(dto.attemptsPerSecond !== undefined && {
        attemptsPerSecond: dto.attemptsPerSecond,
      }),
      ...(dto.gender !== undefined && { gender: dto.gender }),
      ...(dto.type !== undefined && { type: dto.type }),
      ...(dto.audioUrl !== undefined && { audioUrl: dto.audioUrl }),
      ...(dto.audioRecordings !== undefined && {
        audioRecordings: dto.audioRecordings,
      }),
      ...(validatedVariables !== undefined && {
        agentVariables: validatedVariables,
      }),
      ...(validatedWelcomeMessage !== undefined && {
        welcomeMessage: validatedWelcomeMessage,
      }),
      ...(validatedOutputVariables !== undefined && {
        outputVariables: validatedOutputVariables,
      }),
      ...(validatedConnectionConfigs !== undefined && {
        connectionConfigs: validatedConnectionConfigs,
      }),
      ...(validatedRetryConfig !== undefined && {
        retryConfig: validatedRetryConfig,
      }),
      ...(dto.allowedSchedule !== undefined && {
        allowedSchedule: dto.allowedSchedule,
      }),
      ...(dto.allowTenantVisible !== undefined && {
        allowTenantVisible: dto.allowTenantVisible,
      }),
      ...(dto.goals !== undefined && { goals: dto.goals }),
      ...(dto.status !== undefined && { status: dto.status }),
    });

    this.logger?.info(
      isApiKeyChanged
        ? "Reassigned Sarvam Agent in-place (no dependent records)"
        : "Updated Sarvam Agent",
      {
        action: isApiKeyChanged
          ? "sarvam_agent.reassigned_in_place"
          : "sarvam_agent.updated",
        agentId: updated.id,
        apiKeyId: updated.apiKeyId,
        updatedBy: dto.updatedBy,
      },
    );

    await this.publishAppIdChangedIfNeeded({
      existing,
      agentId: updated.id,
      agentName: updated.name,
      previousAppId: existing.appId,
      newAppId: updated.appId,
      appVersion: updated.appVersion,
      variableCount: this.mapper.parseAgentVariables(updated.agentVariables)
        .length,
      updatedVariablesInSameRequest: dto.agentVariables !== undefined,
      updatedBy: dto.updatedBy,
    });

    const billings = await this.resolveAdminBillingsAfterUpdate({
      shouldSync: shouldSyncConnections,
      previousTenantId: existing.apiKey?.tenantId,
      currentTenantId: updated.apiKey?.tenantId,
      triggeredBy: dto.updatedBy,
      agentId: updated.id,
    });

    return this.mapper.toAdminDTO(updated, billings);
  }

  private async resolveAdminBillingsAfterUpdate(params: {
    shouldSync: boolean;
    previousTenantId: string | undefined;
    currentTenantId: string | undefined;
    triggeredBy?: string;
    agentId: string;
  }) {
    const { shouldSync, previousTenantId, currentTenantId, triggeredBy, agentId } =
      params;

    if (shouldSync && this.syncTelephonyConnections) {
      try {
        if (previousTenantId && previousTenantId !== currentTenantId) {
          await this.syncTelephonyConnections.execute({
            tenantId: previousTenantId,
            triggeredBy,
          });
        }
        if (currentTenantId) {
          return await this.syncTelephonyConnections.execute({
            tenantId: currentTenantId,
            triggeredBy,
          });
        }
      } catch (err) {
        this.logger?.error("Non-fatal telephony sync error after agent update", err, {
          action: "sarvam_agent.update_billing_sync_failed",
          agentId,
          tenantId: currentTenantId,
        });
      }
    }

    if (this.billingRepo && currentTenantId) {
      try {
        return await this.billingRepo.findActiveByTenantId(currentTenantId);
      } catch {
        return undefined;
      }
    }

    return undefined;
  }

  private async publishAppIdChangedIfNeeded(input: {
    existing: Awaited<ReturnType<ISarvamAgentRepository["findById"]>>;
    agentId: string;
    agentName: string;
    previousAppId: string;
    newAppId: string;
    appVersion: number;
    variableCount: number;
    updatedVariablesInSameRequest: boolean;
    updatedBy?: string;
  }): Promise<void> {
    if (input.previousAppId === input.newAppId) {
      return;
    }

    try {
      const tenantId =
        input.existing?.apiKey?.tenant?.id ??
        input.existing?.apiKey?.tenantId ??
        "platform";
      const tenantName = input.existing?.apiKey?.tenant?.name ?? tenantId;
      const now = new Date();

      const event: DiscordEvent = {
        eventId: `sarvam_agent.app_id_changed:${input.agentId}:${now.getTime()}`,
        eventType: "sarvam_agent.app_id_changed",
        eventVersion: 1,
        occurredAt: now.toISOString(),
        tenantId,
        source: "kooi-backend",
        ...(input.updatedBy ? { actorId: input.updatedBy } : {}),
        data: {
          tenantId,
          tenantName,
          sarvamAgentId: input.agentId,
          sarvamAgentName: input.agentName,
          previousAppId: input.previousAppId,
          newAppId: input.newAppId,
          appVersion: input.appVersion,
          variableCount: input.variableCount,
          updatedVariablesInSameRequest: input.updatedVariablesInSameRequest,
          dashboardPath: `/admin/sarvam-agents`,
        },
      };

      await this.notifications.publish(event);
    } catch (error) {
      this.logger?.error("failed to publish sarvam_agent.app_id_changed event", error, {
        action: "notification.publish_failed",
        agentId: input.agentId,
      });
    }
  }
}
