import type { ReviewEventSource, TenantRole } from "@prisma/client";
import type {
  CallReviewRepository,
  CallReviewSnapshot,
} from "../../interfaces/call-review-repository.interface";
import {
  CallReviewNotFoundError,
  InvalidReviewTransitionError,
  ReviewConflictError,
  ReviewPermissionDeniedError,
} from "../../../domain/errors/call-review.errors";
import {
  canActorAddToReview,
  isCallEligibleToAddToReview,
} from "../../../domain/rules/call-review.rules";

export interface AddCallToReviewInput {
  tenantId: string;
  callId: string;
  actorId: string;
  actorRole: TenantRole;
  source?: ReviewEventSource;
}

export class AddCallToReviewUseCase {
  constructor(private readonly reviewRepo: CallReviewRepository) {}

  async execute(input: AddCallToReviewInput): Promise<CallReviewSnapshot> {
    if (!canActorAddToReview(input.actorRole)) {
      throw new ReviewPermissionDeniedError(
        "Only workspace owners and admins can add calls to review",
      );
    }

    const call = await this.reviewRepo.findCallReviewSnapshot(
      input.tenantId,
      input.callId,
    );
    if (!call) {
      throw new CallReviewNotFoundError();
    }

    if (call.reviewStatus !== null) {
      throw new ReviewConflictError("Call is already in the review queue");
    }

    if (!isCallEligibleToAddToReview(call)) {
      throw new InvalidReviewTransitionError(
        "Only completed and connected campaign calls can be added to review",
      );
    }

    return this.reviewRepo.addCallToReview({
      tenantId: input.tenantId,
      callId: input.callId,
      actorId: input.actorId,
      source: input.source ?? "SINGLE",
    });
  }
}
