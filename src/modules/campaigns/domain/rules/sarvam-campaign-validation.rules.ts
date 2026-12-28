// modules/campaigns/domain/rules/sarvam-campaign-validation.rules.ts

import type { ValidationErrorDetail } from "../../../../shared/errors/validation.error";

export const SARVAM_CAMPAIGN_NAME_MAX_LENGTH = 50;
export const SARVAM_CAMPAIGN_DESCRIPTION_MAX_LENGTH = 150;
export const SARVAM_CAMPAIGN_NAME_REGEX = /^[A-Za-z0-9 _-]+$/;

export function validateSarvamCampaignMetadata(input: {
  name?: string;
  description?: string | null;
}): ValidationErrorDetail[] {
  const issues: ValidationErrorDetail[] = [];

  if (input.name !== undefined) {
    const trimmedName = input.name.trim();
    if (!trimmedName) {
      issues.push({
        field: "name",
        message: "Campaign name is required",
      });
    } else {
      if (trimmedName.length > SARVAM_CAMPAIGN_NAME_MAX_LENGTH) {
        issues.push({
          field: "name",
          message: `Sarvam campaign name must be at most ${SARVAM_CAMPAIGN_NAME_MAX_LENGTH} characters`,
        });
      }
      if (!SARVAM_CAMPAIGN_NAME_REGEX.test(trimmedName)) {
        issues.push({
          field: "name",
          message:
            "Sarvam campaign name can only contain letters, numbers, spaces, hyphens, and underscores",
        });
      }
    }
  }

  if (input.description !== undefined && input.description !== null) {
    if (input.description.length > SARVAM_CAMPAIGN_DESCRIPTION_MAX_LENGTH) {
      issues.push({
        field: "description",
        message: `Sarvam campaign description must be at most ${SARVAM_CAMPAIGN_DESCRIPTION_MAX_LENGTH} characters`,
      });
    }
  }

  return issues;
}
