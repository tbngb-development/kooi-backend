import type {
  ReviewEventSource,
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
  canActorRequestReReview,
  normalizeReviewNotes,
  resolveReReviewTransition,
} from "../../../domain/rules/call-review.rules";

export interface RequestCallReReviewInput {
  tenantId: string;
  callId: string;
  actorId: string;
  actorRole: TenantRole;
  notes?: string | null;
  expectedStatus: ReviewStatus;
  expectedAssignedToId: string | null;
  source?: ReviewEventSource;
}

export class RequestCallReReviewUseCase {
  constructor(private readonly reviewRepo: CallReviewRepository) {}

  async execute(input: RequestCallReReviewInput): Promise<CallReviewSnapshot> {
    if (!canActorRequestReReview(input.actorRole)) {
      throw new ReviewPermissionDeniedError(
        "Only workspace owners and admins can request a re-review",
      );
    }

    const normalizedNotes = normalizeReviewNotes(input.notes);
    if (normalizedNotes && normalizedNotes.length > MAX_REVIEW_NOTES_LENGTH) {
      throw new ValidationError([
        {
          field: "notes",
          message: `Notes cannot exceed ${MAX_REVIEW_NOTES_LENGTH} characters`,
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

    resolveReReviewTransition(call.reviewStatus);

    return this.reviewRepo.applyReReviewTransition({
      tenantId: input.tenantId,
      callId: input.callId,
      actorId: input.actorId,
      expectedAssignedToId: input.expectedAssignedToId,
      notes: normalizedNotes,
      source: input.source ?? "SINGLE",
    });
  }
}
