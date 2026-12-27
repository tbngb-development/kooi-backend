import type { ReviewStatus, TenantRole } from "@prisma/client";
import { AppError } from "../../../../../shared/errors/app.error";
import { ValidationError } from "../../../../../shared/errors/validation.error";
import type { Logger } from "../../../../../shared/logging/logger.interface";
import {
  MAX_BULK_REVIEW_ITEMS,
  canActorAssign,
} from "../../../domain/rules/call-review.rules";
import { ReviewPermissionDeniedError } from "../../../domain/errors/call-review.errors";
import type { CallReviewSnapshot } from "../../interfaces/call-review-repository.interface";
import type { AssignCallReviewUseCase } from "./assign-call-review.use-case";

export interface ExpectedCallReviewState {
  status: ReviewStatus;
  assignedToId: string | null;
}

export interface BulkAssignCallReviewsInput {
  tenantId: string;
  actorId: string;
  actorRole: TenantRole;
  callIds: string[];
  assignedToId: string | null;
  expectedStates: Record<string, ExpectedCallReviewState>;
}

export interface BulkCallReviewItemResult {
  callId: string;
  success: boolean;
  call?: CallReviewSnapshot;
  error?: {
    code: string;
    message: string;
    statusCode: number;
  };
}

export interface BulkCallReviewResponse {
  summary: {
    total: number;
    succeeded: number;
    failed: number;
  };
  results: BulkCallReviewItemResult[];
}

export class BulkAssignCallReviewsUseCase {
  constructor(
    private readonly assignCallReview: AssignCallReviewUseCase,
    private readonly logger?: Logger,
  ) {}

  async execute(
    input: BulkAssignCallReviewsInput,
  ): Promise<BulkCallReviewResponse> {
    if (!canActorAssign(input.actorRole)) {
      throw new ReviewPermissionDeniedError(
        "Only workspace owners and admins can assign or unassign calls",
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
          message: `Bulk assign supports at most ${MAX_BULK_REVIEW_ITEMS} calls per request`,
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
        const call = await this.assignCallReview.execute({
          tenantId: input.tenantId,
          callId,
          actorId: input.actorId,
          actorRole: input.actorRole,
          assignedToId: input.assignedToId,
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
          this.logger?.error("Unexpected error in bulk call assignment", err, {
            action: "call_review.bulk_assign_error",
            tenantId: input.tenantId,
            callId,
          });
          results.push({
            callId,
            success: false,
            error: {
              code: "INTERNAL_ERROR",
              message: "Unexpected error updating call assignment",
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
