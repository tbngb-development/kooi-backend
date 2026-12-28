import type {
  ReviewEventSource,
  ReviewOutcome,
  ReviewStatus,
  TenantRole,
} from "@prisma/client";
import type {
  CallReviewRepository,
  CallReviewSnapshot,
} from "../../interfaces/call-review-repository.interface";
import { ValidationError } from "../../../../../shared/errors/validation.error";
import {
  CallReviewNotFoundError,
  ReviewConflictError,
  ReviewPermissionDeniedError,
} from "../../../domain/errors/call-review.errors";
import {
  MAX_REVIEW_NOTES_LENGTH,
  canActorReview,
  normalizeReviewNotes,
  resolveReviewTransition,
} from "../../../domain/rules/call-review.rules";

export interface SubmitCallReviewInput {
  tenantId: string;
  callId: string;
  actorId: string;
  actorRole: TenantRole;
  outcomes: ReviewOutcome[];
  notes?: string | null;
  expectedStatus: ReviewStatus;
  expectedAssignedToId: string | null;
  source?: ReviewEventSource;
}

export class SubmitCallReviewUseCase {
  constructor(private readonly reviewRepo: CallReviewRepository) {}

  async execute(input: SubmitCallReviewInput): Promise<CallReviewSnapshot> {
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

    const call = await this.reviewRepo.findCallReviewSnapshot(
      input.tenantId,
      input.callId,
    );
    if (!call) {
      throw new CallReviewNotFoundError();
    }

    if (
      call.reviewStatus !== input.expectedStatus ||
      call.assignedToId !== input.expectedAssignedToId
    ) {
      throw new ReviewConflictError();
    }

    resolveReviewTransition(call.reviewStatus);

    if (!canActorReview(input.actorRole, input.actorId, call.assignedToId)) {
      throw new ReviewPermissionDeniedError(
        "Members can only review calls assigned to them or unassigned",
      );
    }

    return this.reviewRepo.applyReviewTransition({
      tenantId: input.tenantId,
      callId: input.callId,
      actorId: input.actorId,
      expectedStatus: input.expectedStatus,
      expectedAssignedToId: input.expectedAssignedToId,
      outcomes: uniqueOutcomes,
      notes: normalizedNotes,
      source: input.source ?? "SINGLE",
    });
  }
}
