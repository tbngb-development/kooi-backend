import type { TenantRole } from "@prisma/client";
import { AppError } from "../../../../../shared/errors/app.error";
import { ValidationError } from "../../../../../shared/errors/validation.error";
import type { Logger } from "../../../../../shared/logging/logger.interface";
import {
  MAX_BULK_REVIEW_ITEMS,
  canActorAddToReview,
} from "../../../domain/rules/call-review.rules";
import { ReviewPermissionDeniedError } from "../../../domain/errors/call-review.errors";
import type {
  BulkCallReviewItemResult,
  BulkCallReviewResponse,
} from "./bulk-assign-call-reviews.use-case";
import type { AddCallToReviewUseCase } from "./add-call-to-review.use-case";

export interface BulkAddCallsToReviewInput {
  tenantId: string;
  actorId: string;
  actorRole: TenantRole;
  callIds: string[];
}

export class BulkAddCallsToReviewUseCase {
  constructor(
    private readonly addCallToReview: AddCallToReviewUseCase,
    private readonly logger?: Logger,
  ) {}

  async execute(
    input: BulkAddCallsToReviewInput,
  ): Promise<BulkCallReviewResponse> {
    if (!canActorAddToReview(input.actorRole)) {
      throw new ReviewPermissionDeniedError(
        "Only workspace owners and admins can add calls to review",
      );
    }

    if (input.callIds.length === 0) {
      throw new ValidationError([
        { field: "callIds", message: "At least one call ID is required" },
      ]);
    }
    if (input.callIds.length > MAX_BULK_REVIEW_ITEMS) {
      throw new ValidationError([
        {
          field: "callIds",
          message: `Bulk add to review supports at most ${MAX_BULK_REVIEW_ITEMS} calls per request`,
        },
      ]);
    }

    const results: BulkCallReviewItemResult[] = [];
    let succeeded = 0;

    for (const callId of input.callIds) {
      try {
        const call = await this.addCallToReview.execute({
          tenantId: input.tenantId,
          callId,
          actorId: input.actorId,
          actorRole: input.actorRole,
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
          this.logger?.error("Unexpected error in bulk add to review", err, {
            action: "call_review.bulk_add_error",
            tenantId: input.tenantId,
            callId,
          });
          results.push({
            callId,
            success: false,
            error: {
              code: "INTERNAL_ERROR",
              message: "Unexpected error adding call to review",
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
