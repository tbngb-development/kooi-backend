import type { ReviewOutcome, TenantRole } from "@prisma/client";
import { AppError } from "../../../../../shared/errors/app.error";
import { ValidationError } from "../../../../../shared/errors/validation.error";
import type { Logger } from "../../../../../shared/logging/logger.interface";
import {
  MAX_BULK_REVIEW_ITEMS,
  MAX_REVIEW_NOTES_LENGTH,
  normalizeReviewNotes,
} from "../../../domain/rules/call-review.rules";
import type {
  BulkCallReviewItemResult,
  BulkCallReviewResponse,
  ExpectedCallReviewState,
} from "./bulk-assign-call-reviews.use-case";
import type { SubmitCallReviewUseCase } from "./submit-call-review.use-case";

export interface BulkReviewCallsInput {
  tenantId: string;
  actorId: string;
  actorRole: TenantRole;
  callIds: string[];
  outcomes: ReviewOutcome[];
  notes?: string | null;
  expectedStates: Record<string, ExpectedCallReviewState>;
}

export class BulkReviewCallsUseCase {
  constructor(
    private readonly submitCallReview: SubmitCallReviewUseCase,
    private readonly logger?: Logger,
  ) {}

  async execute(input: BulkReviewCallsInput): Promise<BulkCallReviewResponse> {
    if (input.callIds.length === 0) {
      throw new ValidationError([
        { field: "callIds", message: "At least one call ID is required" },
      ]);
    }
    if (input.callIds.length > MAX_BULK_REVIEW_ITEMS) {
      throw new ValidationError([
        {
          field: "callIds",
          message: `Bulk review supports at most ${MAX_BULK_REVIEW_ITEMS} calls per request`,
        },
      ]);
    }

    const uniqueOutcomes = [...new Set(input.outcomes)];
    if (uniqueOutcomes.length === 0) {
      throw new ValidationError([
        { field: "outcomes", message: "At least one review outcome is required" },
      ]);
    }

    const normalizedNotes = normalizeReviewNotes(input.notes);
    if (normalizedNotes && normalizedNotes.length > MAX_REVIEW_NOTES_LENGTH) {
      throw new ValidationError([
        {
          field: "notes",
          message: `Review notes cannot exceed ${MAX_REVIEW_NOTES_LENGTH} characters`,
        },
      ]);
    }

    const results: BulkCallReviewItemResult[] = [];
    let succeeded = 0;

    for (const callId of input.callIds) {
      const expected = input.expectedStates[callId];
      if (!expected) {
        results.push({
          callId,
          success: false,
          error: {
            code: "VALIDATION_ERROR",
            message: `Missing expectedStates entry for call ${callId}`,
            statusCode: 400,
          },
        });
        continue;
      }

      try {
        const call = await this.submitCallReview.execute({
          tenantId: input.tenantId,
          callId,
          actorId: input.actorId,
          actorRole: input.actorRole,
          outcomes: uniqueOutcomes,
          notes: normalizedNotes,
          expectedStatus: expected.status,
          expectedAssignedToId: expected.assignedToId,
          source: "BULK",
        });
        results.push({ callId, success: true, call });
        succeeded += 1;
      } catch (err) {
        if (err instanceof AppError) {
          results.push({
            callId,
            success: false,
            error: {
              code: err.code,
              message: err.message,
              statusCode: err.statusCode,
            },
          });
        } else {
          this.logger?.error("Unexpected error in bulk call review", err, {
            action: "call_review.bulk_review_error",
            tenantId: input.tenantId,
            callId,
          });
          results.push({
            callId,
            success: false,
            error: {
              code: "INTERNAL_ERROR",
              message: "Unexpected error submitting call review",
              statusCode: 500,
            },
          });
        }
      }
    }

    return {
      summary: {
        total: input.callIds.length,
        succeeded,
        failed: input.callIds.length - succeeded,
      },
      results,
    };
  }
}
