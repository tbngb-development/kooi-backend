import { ValidationError } from "../../../../shared/errors/validation.error";
import {
  getSelectVariableOptionIssues,
  normalizeVariableOptions,
} from "../../../../shared/utils/variable-options";
import { SarvamAgentInvalidOverrideError } from "../errors/sarvam-agent.errors";
import type {
  SarvamAgentVariable,
  SarvamConnectionConfig,
  SarvamRetryConfig,
  SarvamVariableDataType,
  SarvamVariableInputType,
} from "../types/sarvam-agent.types";

export const MAX_MONTHLY_RENTAL_PAISA = 100_000_000; // ₹10,00,000 / month

export function validateConnectionConfigs(
  configs: unknown,
): SarvamConnectionConfig[] {
  if (!Array.isArray(configs) || configs.length === 0) {
    throw new ValidationError([
      {
        field: "connectionConfigs",
        message: "At least one telephony connection configuration is required.",
      },
    ]);
  }

  const cleaned: SarvamConnectionConfig[] = [];
  const seenPairs = new Set<string>();
  for (let i = 0; i < configs.length; i++) {
    const entry = configs[i];
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) {
      throw new ValidationError([
        {
          field: `connectionConfigs[${i}]`,
          message: "Connection configuration must be a valid object.",
        },
      ]);
    }

    const {
      connection_id,
      agent_phone_number,
      phone_numbers,
      monthly_rental_paisa,
      ...extra
    } = entry as Record<string, unknown>;

    if (Object.keys(extra).length > 0) {
      throw new ValidationError([
        {
          field: `connectionConfigs[${i}]`,
          message: "Unrecognized properties in connection configuration.",
        },
      ]);
    }

    if (typeof connection_id !== "string" || !connection_id.trim()) {
      throw new ValidationError([
        {
          field: `connectionConfigs[${i}].connection_id`,
          message: "connection_id is required and cannot be empty.",
        },
      ]);
    }

    if (typeof agent_phone_number !== "string" || !agent_phone_number.trim()) {
      throw new ValidationError([
        {
          field: `connectionConfigs[${i}].agent_phone_number`,
          message: "agent_phone_number is required and cannot be empty.",
        },
      ]);
    }

    let resolvedRentalPaisa: number | undefined;
    if (monthly_rental_paisa !== undefined && monthly_rental_paisa !== null) {
      if (
        typeof monthly_rental_paisa !== "number" ||
        !Number.isInteger(monthly_rental_paisa) ||
        monthly_rental_paisa < 0 ||
        monthly_rental_paisa > MAX_MONTHLY_RENTAL_PAISA
      ) {
        throw new ValidationError([
          {
            field: `connectionConfigs[${i}].monthly_rental_paisa`,
            message: `monthly_rental_paisa must be an integer between 0 and ${MAX_MONTHLY_RENTAL_PAISA} paisa.`,
          },
        ]);
      }
      resolvedRentalPaisa = monthly_rental_paisa;
    }

    const trimmedConnId = connection_id.trim();
    const trimmedPhone = agent_phone_number.trim();
    const pairKey = `${trimmedConnId}::${trimmedPhone}`;
    if (seenPairs.has(pairKey)) {
      throw new ValidationError([
        {
          field: `connectionConfigs[${i}]`,
          message: `Duplicate connection configuration for connection_id '${trimmedConnId}' and phone '${trimmedPhone}'.`,
        },
      ]);
    }
    seenPairs.add(pairKey);

    const resolvedPhoneNumbers: string[] =
      Array.isArray(phone_numbers) && phone_numbers.length > 0
        ? phone_numbers.map((p) => String(p).trim()).filter(Boolean)
        : [trimmedPhone];

    cleaned.push({
      connection_id: trimmedConnId,
      agent_phone_number: trimmedPhone,
      phone_numbers: resolvedPhoneNumbers,
      ...(resolvedRentalPaisa !== undefined && {
        monthly_rental_paisa: resolvedRentalPaisa,
      }),
    });
  }

  return cleaned;
}

export { validateSarvamRetryConfig as validateRetryConfig } from "./sarvam-retry-config.rules";

export function validateSarvamAgentVariables(
  variables: unknown,
): SarvamAgentVariable[] {
  if (variables === undefined || variables === null) {
    return [];
  }
  if (!Array.isArray(variables)) {
    throw new ValidationError([
      {
        field: "agentVariables",
        message: "agentVariables must be an array.",
      },
    ]);
  }

  const cleaned: SarvamAgentVariable[] = [];
  const seenKeys = new Set<string>();

  for (let i = 0; i < variables.length; i++) {
    const v = variables[i];
    if (typeof v !== "object" || v === null || Array.isArray(v)) {
      throw new ValidationError([
        {
          field: `agentVariables[${i}]`,
          message: "Variable definition must be an object.",
        },
      ]);
    }

    const raw = v as Record<string, unknown>;
    const rawKey = typeof raw.key === "string" ? raw.key.trim() : "";
    if (!rawKey) {
      throw new ValidationError([
        {
          field: `agentVariables[${i}].key`,
          message: "Variable key is required and cannot be empty.",
        },
      ]);
    }

    if (!/^[a-zA-Z0-9_-]+$/.test(rawKey)) {
      throw new ValidationError([
        {
          field: `agentVariables[${i}].key`,
          message: `Variable key '${rawKey}' contains invalid characters. Only alphanumeric, underscores, and hyphens are allowed.`,
        },
      ]);
    }

    if (seenKeys.has(rawKey)) {
      throw new SarvamAgentInvalidOverrideError(
        `Duplicate variable key '${rawKey}' defined in agent variables.`,
        `agentVariables[${i}].key`,
      );
    }
    seenKeys.add(rawKey);

    const rawDataType = raw.dataType ?? "string";
    if (rawDataType !== "string") {
      throw new ValidationError([
        {
          field: `agentVariables[${i}].dataType`,
          message: `Supported data type is 'string'. Received '${rawDataType}'.`,
        },
      ]);
    }
    const dataType: SarvamVariableDataType = "string";

    const rawInputType = raw.inputType ?? "text";
    if (
      rawInputType !== "text" &&
      rawInputType !== "textarea" &&
      rawInputType !== "select"
    ) {
      throw new ValidationError([
        {
          field: `agentVariables[${i}].inputType`,
          message: `Supported input types are 'text', 'textarea' and 'select'. Received '${rawInputType}'.`,
        },
      ]);
    }
    const inputType: SarvamVariableInputType = rawInputType;

    const defaultValue =
      typeof raw.defaultValue === "string" ? raw.defaultValue : "";
    const options = normalizeVariableOptions(raw.options);

    const optionIssues = getSelectVariableOptionIssues({
      inputType,
      options,
      defaultValue,
    });
    if (optionIssues.length > 0) {
      throw new ValidationError(
        optionIssues.map((issue) => ({
          field: `agentVariables[${i}].${issue.path.join(".")}`,
          message: issue.message,
        })),
      );
    }

    cleaned.push({
      key: rawKey,
      dataType,
      inputType,
      ...(inputType === "select" && { options }),
      required: Boolean(raw.required ?? false),
      defaultValue,
      description:
        typeof raw.description === "string" ? raw.description.trim() : null,
      isTenantVisible:
        raw.isTenantVisible !== undefined ? Boolean(raw.isTenantVisible) : true,
      isTenantEditable:
        raw.isTenantEditable !== undefined ? Boolean(raw.isTenantEditable) : true,
    });
  }

  return cleaned;
}

