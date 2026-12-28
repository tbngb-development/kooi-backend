import type {
  ReviewEventSource,
  ReviewStatus,
  TenantRole,
} from "@prisma/client";
import type {
  CallReviewRepository,
  CallReviewSnapshot,
} from "../../interfaces/call-review-repository.interface";
import {
  CallReviewNotFoundError,
  ReviewConflictError,
  ReviewPermissionDeniedError,
} from "../../../domain/errors/call-review.errors";
import {
  canActorAssign,
  resolveAssignmentAction,
} from "../../../domain/rules/call-review.rules";

export interface AssignCallReviewInput {
  tenantId: string;
  callId: string;
  actorId: string;
  actorRole: TenantRole;
  assignedToId: string | null;
  expectedStatus: ReviewStatus;
  expectedAssignedToId: string | null;
  source?: ReviewEventSource;
}

export class AssignCallReviewUseCase {
  constructor(private readonly reviewRepo: CallReviewRepository) {}

  async execute(input: AssignCallReviewInput): Promise<CallReviewSnapshot> {
    if (!canActorAssign(input.actorRole)) {
      throw new ReviewPermissionDeniedError(
        "Only workspace owners and admins can assign or unassign calls",
      );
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

    const transition = resolveAssignmentAction(
      call.reviewStatus,
      call.assignedToId,
      input.assignedToId,
    );

    return this.reviewRepo.applyAssignmentTransition({
      tenantId: input.tenantId,
      callId: input.callId,
      actorId: input.actorId,
      expectedStatus: input.expectedStatus,
      expectedAssignedToId: input.expectedAssignedToId,
      nextAssignedToId: input.assignedToId,
      toStatus: transition.toStatus,
      eventType: transition.eventType,
      source: input.source ?? "SINGLE",
    });
  }
}
