import type {
  CallSource,
  CallStatus,
  ReviewEventType,
  ReviewStatus,
  TenantRole,
  VoiceProvider,
} from "@prisma/client";
import {
  AlreadyAssignedToUserError,
  CallNotAssignedError,
  InvalidReviewTransitionError,
} from "../errors/call-review.errors";

export const MAX_REVIEW_NOTES_LENGTH = 2000;
export const MAX_BULK_REVIEW_ITEMS = 100;
export const OPEN_REVIEW_STATUSES: readonly ReviewStatus[] = [
  "ASSIGNED",
  "RE_REVIEW",
];

export interface BolnaFirstTimeReviewInput {
  source?: CallSource | null;
  campaignId?: string | null;
  prevStatus?: CallStatus | null;
  prevDuration?: number | null;
  prevReviewStatus?: ReviewStatus | null;
  nextStatus: CallStatus;
  nextDuration?: number | null;
}

/**
 * Bolna webhook & admin sync: queues reviewStatus null -> PENDING only when
 * this event moves a campaign call from NOT (COMPLETED & duration > 0) to
 * (COMPLETED & duration > 0).
 */
export function isBolnaFirstTimeReviewEligible(
  input: BolnaFirstTimeReviewInput,
): boolean {
  if (input.source !== "CAMPAIGN" || !input.campaignId) return false;
  if (input.prevReviewStatus !== null && input.prevReviewStatus !== undefined) {
    return false;
  }
  const wasEligible =
    input.prevStatus === "COMPLETED" && (input.prevDuration ?? 0) > 0;
  const nowEligible =
    input.nextStatus === "COMPLETED" && (input.nextDuration ?? 0) > 0;
  return !wasEligible && nowEligible;
}

export interface SarvamHistoryAttemptLike {
  connectivity_status?: unknown;
  completion_status?: unknown;
}

export interface SarvamFirstTimeReviewInput {
  source?: CallSource | null;
  campaignId?: string | null;
  prevStatus?: CallStatus | null;
  prevReviewStatus?: ReviewStatus | null;
  existingHistory?: ReadonlyArray<SarvamHistoryAttemptLike> | null;
  connectivityStatus?: string | null;
  completionStatus?: string | null;
}

export function isSarvamAttemptEligible(
  connectivityStatus?: unknown,
  completionStatus?: unknown,
): boolean {
  if (
    typeof connectivityStatus !== "string" ||
    typeof completionStatus !== "string"
  ) {
    return false;
  }
  const conn = connectivityStatus.toLowerCase();
  const comp = completionStatus.toLowerCase();
  return conn === "connected" && (comp === "completed" || comp === "partial");
}

/**
 * Sarvam webhook: queues reviewStatus null -> PENDING only when reviewStatus is
 * null, no earlier attempt in callHistory was connected with completed/partial,
 * and this attempt is. Legacy safeguard: if previously COMPLETED and history is
 * empty or any entry lacks connectivity_status / completion_status, do not queue.
 */
export function isSarvamFirstTimeReviewEligible(
  input: SarvamFirstTimeReviewInput,
): boolean {
  if (input.source !== "CAMPAIGN" || !input.campaignId) return false;
  if (input.prevReviewStatus !== null && input.prevReviewStatus !== undefined) {
    return false;
  }
  if (!isSarvamAttemptEligible(input.connectivityStatus, input.completionStatus)) {
    return false;
  }

  const history = Array.isArray(input.existingHistory)
    ? input.existingHistory
    : [];
  for (const entry of history) {
    if (
      isSarvamAttemptEligible(
        entry?.connectivity_status,
        entry?.completion_status,
      )
    ) {
      return false;
    }
  }

  if (input.prevStatus === "COMPLETED") {
    if (history.length === 0) return false;
    const hasMissingFields = history.some(
      (entry) =>
        typeof entry?.connectivity_status !== "string" ||
        typeof entry?.completion_status !== "string",
    );
    if (hasMissingFields) return false;
  }

  return true;
}

export interface ManualAddToReviewInput {
  provider?: VoiceProvider | null;
  source?: CallSource | null;
  campaignId?: string | null;
  status?: CallStatus | null;
  duration?: number | null;
  callHistory?: unknown;
  reviewStatus?: ReviewStatus | null;
}

/**
 * Manual "Add to review" (OWNER/ADMIN): null -> PENDING for existing
 * completed & connected campaign calls.
 * - Bolna: COMPLETED with duration > 0
 * - Sarvam: at least one callHistory attempt with string connectivity_status
 *   === "connected" and completion_status in ["completed", "partial"] (strict
 *   fail-closed; checks callHistory only).
 */
export function isCallEligibleToAddToReview(
  input: ManualAddToReviewInput,
): boolean {
  if (input.source !== "CAMPAIGN" || !input.campaignId) return false;
  if (input.reviewStatus !== null && input.reviewStatus !== undefined) {
    return false;
  }

  const provider = input.provider ?? "BOLNA";
  if (provider === "SARVAM") {
    const history = Array.isArray(input.callHistory) ? input.callHistory : [];
    return history.some((entry) =>
      isSarvamAttemptEligible(
        (entry as SarvamHistoryAttemptLike)?.connectivity_status,
        (entry as SarvamHistoryAttemptLike)?.completion_status,
      ),
    );
  }

  return input.status === "COMPLETED" && (input.duration ?? 0) > 0;
}

export function canActorAddToReview(role: TenantRole): boolean {
  return role === "OWNER" || role === "ADMIN";
}

export function canActorAssign(role: TenantRole): boolean {
  return role === "OWNER" || role === "ADMIN";
}

export function canActorRequestReReview(role: TenantRole): boolean {
  return role === "OWNER" || role === "ADMIN";
}

export function canActorReview(
  role: TenantRole,
  actorUserId: string,
  currentAssignedToId: string | null,
): boolean {
  if (role === "OWNER" || role === "ADMIN") return true;
  return currentAssignedToId === null || currentAssignedToId === actorUserId;
}

export interface AssignmentTransitionResult {
  toStatus: ReviewStatus;
  eventType: Extract<ReviewEventType, "ASSIGNED" | "REASSIGNED" | "UNASSIGNED">;
}

export function resolveAssignmentAction(
  currentStatus: ReviewStatus | null,
  currentAssignedToId: string | null,
  nextAssignedToId: string | null,
): AssignmentTransitionResult {
  if (currentStatus === "PENDING") {
    if (nextAssignedToId === null) {
      throw new CallNotAssignedError("Cannot unassign a call in PENDING status");
    }
    return { toStatus: "ASSIGNED", eventType: "ASSIGNED" };
  }

  if (currentStatus === "ASSIGNED") {
    if (nextAssignedToId === null) {
      return { toStatus: "PENDING", eventType: "UNASSIGNED" };
    }
    if (nextAssignedToId === currentAssignedToId) {
      throw new AlreadyAssignedToUserError();
    }
    return { toStatus: "ASSIGNED", eventType: "REASSIGNED" };
  }

  if (currentStatus === "RE_REVIEW") {
    if (nextAssignedToId === null) {
      if (currentAssignedToId === null) {
        throw new CallNotAssignedError(
          "Cannot unassign a RE_REVIEW call that has no assignee",
        );
      }
      return { toStatus: "RE_REVIEW", eventType: "UNASSIGNED" };
    }
    if (nextAssignedToId === currentAssignedToId) {
      throw new AlreadyAssignedToUserError();
    }
    return {
      toStatus: "RE_REVIEW",
      eventType: currentAssignedToId ? "REASSIGNED" : "ASSIGNED",
    };
  }

  throw new InvalidReviewTransitionError(
    `Cannot change assignment for a call with review status "${currentStatus ?? "null"}"`,
  );
}

export function resolveReviewTransition(
  currentStatus: ReviewStatus | null,
): ReviewStatus {
  if (
    currentStatus === "PENDING" ||
    currentStatus === "ASSIGNED" ||
    currentStatus === "RE_REVIEW"
  ) {
    return "REVIEWED";
  }

  throw new InvalidReviewTransitionError(
    `Cannot review a call with review status "${currentStatus ?? "null"}"`,
  );
}

export function resolveReReviewTransition(
  currentStatus: ReviewStatus | null,
): ReviewStatus {
  if (currentStatus === "REVIEWED") {
    return "RE_REVIEW";
  }

  throw new InvalidReviewTransitionError(
    `Cannot request re-review for a call with review status "${currentStatus ?? "null"}"`,
  );
}

export function normalizeReviewNotes(notes?: string | null): string | null {
  if (notes === undefined || notes === null) return null;
  const trimmed = notes.trim();
  return trimmed.length > 0 ? trimmed : null;
}
