import type {
  SarvamAgent,
  SarvamAgentTenantOverride,
  SarvamTelephonyConnectionBilling,
} from "@prisma/client";
import type {
  SarvamAgentWithApiKeyAndTenant,
  SarvamAgentWithGoals,
} from "../interfaces/sarvam-agent-repository.interface";
import { normalizeVariableOptions } from "../../../../shared/utils/variable-options";
import type {
  SarvamAgentVariable,
  SarvamVariableInputType,
  WelcomeMessageConfig,
  SarvamOutputVariable,
  EffectiveSarvamVariable,
  SarvamConnectionConfig,
  SarvamConnectionBillingInfo,
  SarvamRetryConfig,
  SarvamAllowedSchedule,
  SarvamAudioRecording,
  SarvamAgentGoal,
} from "../../domain/types/sarvam-agent.types";
import { validateSarvamRetryConfig } from "../../domain/rules/sarvam-retry-config.rules";
import type {
  SarvamAgentAdminResponseDTO,
  TenantSarvamAgentSummaryDTO,
  TenantSarvamAgentDetailDTO,
} from "../dto/sarvam-agent.dto";

export class SarvamAgentMapper {
  parseAgentVariables(data: unknown): SarvamAgentVariable[] {
    if (!data) return [];
    let items: unknown[] = [];
    if (Array.isArray(data)) {
      items = data;
    } else if (typeof data === "string") {
      try {
        const parsed = JSON.parse(data);
        if (Array.isArray(parsed)) items = parsed;
      } catch {
        return [];
      }
    } else {
      return [];
    }

    return items
      .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
      .map((item) => {
        const key = String(item.key ?? "").trim();
        const dataType = "string" as const;
        const inputType: SarvamVariableInputType =
          item.inputType === "textarea" || item.inputType === "select"
            ? item.inputType
            : "text";
        const options = normalizeVariableOptions(item.options);
        const description =
          typeof item.description === "string" ? item.description.trim() : null;

        return {
          key,
          dataType,
          inputType,
          ...(inputType === "select" && options.length > 0 && { options }),
          required: Boolean(item.required ?? false),
          defaultValue: String(item.defaultValue ?? ""),
          description,
          isTenantVisible:
            item.isTenantVisible !== undefined ? Boolean(item.isTenantVisible) : true,
          isTenantEditable:
            item.isTenantEditable !== undefined ? Boolean(item.isTenantEditable) : true,
        };
      });
  }

  parseWelcomeMessage(data: unknown): WelcomeMessageConfig {
    if (!data) return { defaultMessage: "" };
    let parsedObj: Record<string, unknown> | null = null;
    if (typeof data === "object" && data !== null && !Array.isArray(data)) {
      parsedObj = data as Record<string, unknown>;
    } else if (typeof data === "string") {
      try {
        const parsed = JSON.parse(data);
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          parsedObj = parsed;
        } else {
          return { defaultMessage: data };
        }
      } catch {
        return { defaultMessage: data };
      }
    }
    if (parsedObj) {
      return {
        defaultMessage: typeof parsedObj.defaultMessage === "string" ? parsedObj.defaultMessage : "",
        customTemplate:
          typeof parsedObj.customTemplate === "string" ? parsedObj.customTemplate : null,
        interpolationVariables: Array.isArray(parsedObj.interpolationVariables)
          ? parsedObj.interpolationVariables.map((v) => String(v).trim()).filter(Boolean)
          : [],
      };
    }
    return { defaultMessage: "" };
  }

  parseOutputVariables(data: unknown): SarvamOutputVariable[] {
    if (!data) return [];
    let items: unknown[] = [];
    if (Array.isArray(data)) {
      items = data;
    } else if (typeof data === "string") {
      try {
        const parsed = JSON.parse(data);
        if (Array.isArray(parsed)) items = parsed;
      } catch {
        return [];
      }
    } else {
      return [];
    }

    return items
      .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
      .map((item) => ({
        name: String(item.name ?? "").trim(),
        description: String(item.description ?? "").trim(),
        type: item.type === "enum" ? "enum" : "string",
        options: Array.isArray(item.options)
          ? item.options.map((opt) => String(opt).trim()).filter(Boolean)
          : [],
      }));
  }

  parseVariableOverrides(data: unknown): Record<string, string> {
    if (!data) return {};
    if (typeof data === "object" && data !== null && !Array.isArray(data)) {
      return data as Record<string, string>;
    }
    if (typeof data === "string") {
      try {
        const parsed = JSON.parse(data);
        return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
          ? (parsed as Record<string, string>)
          : {};
      } catch {
        return {};
      }
    }
    return {};
  }

  parseConnectionConfigs(data: unknown): SarvamConnectionConfig[] {
    let items = data;
    if (typeof items === "string") {
      try {
        items = JSON.parse(items);
      } catch {
        return [];
      }
    }
    if (!Array.isArray(items)) return [];
    return items
      .filter((item): item is SarvamConnectionConfig => {
        return (
          typeof item === "object" &&
          item !== null &&
          typeof (item as any).connection_id === "string" &&
          typeof (item as any).agent_phone_number === "string"
        );
      })
      .map((item) => {
        const rawRental = (item as { monthly_rental_paisa?: unknown })
          .monthly_rental_paisa;
        const monthly_rental_paisa =
          typeof rawRental === "number" && Number.isFinite(rawRental)
            ? Math.max(0, Math.floor(rawRental))
            : 0;
        return {
          connection_id: item.connection_id.trim(),
          agent_phone_number: item.agent_phone_number?.trim() || "",
          phone_numbers:
            (item as any).phone_numbers ||
            (item.agent_phone_number ? [item.agent_phone_number.trim()] : []),
          monthly_rental_paisa,
        };
      });
  }

  parseRetryConfig(data: unknown): SarvamRetryConfig {
    if (!data) return { max_retries: 0 };
    let raw = data;
    if (typeof raw === "string") {
      try {
        raw = JSON.parse(raw);
      } catch {
        return { max_retries: 0 };
      }
    }
    try {
      return validateSarvamRetryConfig(raw);
    } catch {
      if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
        return { max_retries: 0 };
      }
      const rawObj = raw as Record<string, unknown>;
      const max_retries =
        typeof rawObj.max_retries === "number" && !isNaN(rawObj.max_retries)
          ? Math.max(0, Math.min(20, Math.floor(rawObj.max_retries)))
          : 0;
      return { max_retries };
    }
  }

  parseAllowedSchedule(data: unknown): SarvamAllowedSchedule | undefined {
    if (!data) return undefined;
    let obj: Record<string, unknown> | null = null;
    if (typeof data === "object" && data !== null && !Array.isArray(data)) {
      obj = data as Record<string, unknown>;
    } else if (typeof data === "string") {
      try {
        const parsed = JSON.parse(data);
        if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
          obj = parsed;
        }
      } catch {
        return undefined;
      }
    }
    if (!obj) return undefined;

    const timeRegex = /^([01]\d|2[0-3]):([0-5]\d)$/;
    const validDays = new Set([
      "Monday",
      "Tuesday",
      "Wednesday",
      "Thursday",
      "Friday",
      "Saturday",
      "Sunday",
    ]);

    if (
      typeof obj.allowed_start_time !== "string" ||
      !timeRegex.test(obj.allowed_start_time) ||
      typeof obj.allowed_end_time !== "string" ||
      !timeRegex.test(obj.allowed_end_time) ||
      !Array.isArray(obj.allowed_days) ||
      obj.allowed_days.length === 0
    ) {
      return undefined;
    }

    const days = obj.allowed_days.map((d) => String(d));
    if (days.some((d) => !validDays.has(d))) {
      return undefined;
    }

    const rawTimezone =
      typeof obj.timezone === "string" && obj.timezone.trim().length > 0
        ? obj.timezone.trim()
        : "Asia/Kolkata";
    try {
      new Intl.DateTimeFormat("en-US", { timeZone: rawTimezone });
    } catch {
      return undefined;
    }

    return {
      allowed_start_time: obj.allowed_start_time,
      allowed_end_time: obj.allowed_end_time,
      allowed_days: days,
      timezone: rawTimezone,
    };
  }

  parseAudioRecordings(
    data: unknown,
    fallbackAudioUrl?: string | null,
  ): SarvamAudioRecording[] {
    let items: unknown[] = [];
    if (Array.isArray(data)) {
      items = data;
    } else if (typeof data === "string") {
      try {
        const parsed = JSON.parse(data);
        if (Array.isArray(parsed)) items = parsed;
      } catch {
        items = [];
      }
    }

    const recordings: SarvamAudioRecording[] = items
      .filter((item): item is Record<string, unknown> => typeof item === "object" && item !== null)
      .map((item) => ({
        language: String(item.language ?? "").trim(),
        audioUrl: String(item.audioUrl ?? "").trim(),
      }))
      .filter((r) => r.language.length > 0 && r.audioUrl.length > 0);

    if (recordings.length === 0 && fallbackAudioUrl && fallbackAudioUrl.trim().length > 0) {
      return [{ language: "Default", audioUrl: fallbackAudioUrl.trim() }];
    }

    return recordings;
  }

  private mapGoals(goals?: SarvamAgentGoal[]): SarvamAgentGoal[] {
    return [...(goals || [])]
      .sort((a, b) => (a.sortOrder ?? 0) - (b.sortOrder ?? 0))
      .map((g) => ({
        id: g.id,
        agentId: g.agentId,
        outputVariableName: g.outputVariableName,
        expectedValue: g.expectedValue,
        displayName: g.displayName,
        sortOrder: g.sortOrder ?? 0,
        createdAt: g.createdAt,
        updatedAt: g.updatedAt,
      }));
  }

  toAdminDTO(
    agent: SarvamAgentWithApiKeyAndTenant,
    billings?: SarvamTelephonyConnectionBilling[],
  ): SarvamAgentAdminResponseDTO {
    const audioRecordings = this.parseAudioRecordings(
      agent.audioRecordings,
      agent.audioUrl,
    );
    const audioUrl = audioRecordings[0]?.audioUrl ?? agent.audioUrl ?? null;
    const connectionConfigs = this.parseConnectionConfigs(agent.connectionConfigs);

    let connectionBillings: SarvamConnectionBillingInfo[] | undefined;
    if (billings) {
      const billingByKey = new Map(
        billings.map((b) => [
          `${b.connectionId}::${b.agentPhoneNumber}`,
          b,
        ]),
      );
      connectionBillings = connectionConfigs
        .map((cfg) => {
          const phone = cfg.agent_phone_number ?? "";
          const match = billingByKey.get(`${cfg.connection_id}::${phone}`);
          if (!match) return null;
          return {
            connectionId: match.connectionId,
            agentPhoneNumber: match.agentPhoneNumber,
            monthlyRentalPaisa: match.monthlyRentalPaisa,
            isActive: match.isActive,
            nextDueDate: match.nextDueDate
              ? match.nextDueDate.toISOString()
              : null,
            lastBilledAt: match.lastBilledAt
              ? match.lastBilledAt.toISOString()
              : null,
          };
        })
        .filter((b): b is SarvamConnectionBillingInfo => b !== null);
    }

    return {
      id: agent.id,
      name: agent.name,
      apiKeyId: agent.apiKeyId,
      appId: agent.appId,
      appVersion: agent.appVersion,
      attemptsPerSecond: agent.attemptsPerSecond,
      gender: agent.gender ?? null,
      type: agent.type,
      audioUrl,
      audioRecordings,
      agentVariables: this.parseAgentVariables(agent.agentVariables),
      welcomeMessage: this.parseWelcomeMessage(agent.welcomeMessage),
      outputVariables: this.parseOutputVariables(agent.outputVariables),
      connectionConfigs,
      ...(connectionBillings !== undefined && { connectionBillings }),
      retryConfig: this.parseRetryConfig(agent.retryConfig),
      allowedSchedule: this.parseAllowedSchedule(agent.allowedSchedule),
      allowTenantVisible: agent.allowTenantVisible,
      status: agent.status as "ACTIVE" | "ARCHIVED",
      goals: this.mapGoals(agent.goals),
      createdBy: agent.createdBy,
      createdAt: agent.createdAt.toISOString(),
      updatedAt: agent.updatedAt.toISOString(),
      apiKey: agent.apiKey
        ? {
            id: agent.apiKey.id,
            workspaceId: agent.apiKey.workspaceId,
            organizationId: agent.apiKey.organizationId,
            isActive: agent.apiKey.isActive,
            tenant: {
              id: agent.apiKey.tenant.id,
              name: agent.apiKey.tenant.name,
              email: agent.apiKey.tenant.email,
            },
          }
        : undefined,
    };
  }

  toTenantSummaryDTO(agent: SarvamAgent): TenantSarvamAgentSummaryDTO {
    const audioRecordings = this.parseAudioRecordings(
      agent.audioRecordings,
      agent.audioUrl,
    );
    const audioUrl = audioRecordings[0]?.audioUrl ?? agent.audioUrl ?? null;

    return {
      id: agent.id,
      name: agent.name,
      appId: agent.appId,
      appVersion: agent.appVersion,
      gender: agent.gender ?? null,
      type: agent.type,
      audioUrl,
      audioRecordings,
      status: "ACTIVE",
      allowTenantVisible: agent.allowTenantVisible,
      retryConfig: this.parseRetryConfig(agent.retryConfig),
      allowedSchedule: this.parseAllowedSchedule(agent.allowedSchedule),
      createdAt: agent.createdAt.toISOString(),
      updatedAt: agent.updatedAt.toISOString(),
    };
  }

  toTenantDetailDTO(
    agent: SarvamAgentWithGoals,
    override?: SarvamAgentTenantOverride | null,
  ): TenantSarvamAgentDetailDTO {
    const rawVariables = this.parseAgentVariables(agent.agentVariables);
    const overridesMap = override ? this.parseVariableOverrides(override.variableOverrides) : {};

    // Filter to only tenant-visible variables and compute effective values
    const effectiveVariables: EffectiveSarvamVariable[] = rawVariables
      .filter((v) => v.isTenantVisible)
      .map((v) => {
        const hasCustomOverride =
          v.isTenantEditable &&
          Object.prototype.hasOwnProperty.call(overridesMap, v.key) &&
          overridesMap[v.key] !== undefined &&
          overridesMap[v.key] !== null;

        const effectiveValue = hasCustomOverride
          ? overridesMap[v.key]
          : v.defaultValue;

        return {
          key: v.key,
          dataType: "string",
          inputType: v.inputType ?? "text",
          ...(v.inputType === "select" && { options: v.options ?? [] }),
          required: v.required,
          defaultValue: v.defaultValue,
          effectiveValue,
          description: v.description,
          isTenantEditable: v.isTenantEditable,
          isOverridden: hasCustomOverride,
        };
      });

    const agentWelcome = this.parseWelcomeMessage(agent.welcomeMessage);
    const customMessage =
      override?.welcomeMessage !== null && override?.welcomeMessage !== undefined
        ? override.welcomeMessage.trim()
        : null;

    const hasCustomWelcome = customMessage !== null && customMessage.length > 0;
    const effectiveWelcome = hasCustomWelcome
      ? customMessage
      : agentWelcome.defaultMessage;

    const audioRecordings = this.parseAudioRecordings(
      agent.audioRecordings,
      agent.audioUrl,
    );
    const audioUrl = audioRecordings[0]?.audioUrl ?? agent.audioUrl ?? null;

    return {
      id: agent.id,
      name: agent.name,
      appId: agent.appId,
      appVersion: agent.appVersion,
      attemptsPerSecond: agent.attemptsPerSecond,
      gender: agent.gender ?? null,
      type: agent.type,
      audioUrl,
      audioRecordings,
      status: "ACTIVE",
      retryConfig: this.parseRetryConfig(agent.retryConfig),
      allowedSchedule: this.parseAllowedSchedule(agent.allowedSchedule),
      welcomeMessage: {
        defaultMessage: agentWelcome.defaultMessage,
        customMessage,
        effectiveMessage: effectiveWelcome,
        isOverridden: hasCustomWelcome,
      },
      variables: effectiveVariables,
      goals: this.mapGoals(agent.goals),
      createdAt: agent.createdAt.toISOString(),
      updatedAt: agent.updatedAt.toISOString(),
    };
  }
}
