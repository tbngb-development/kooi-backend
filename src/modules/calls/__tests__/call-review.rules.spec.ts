import { describe, it, expect } from "vitest";
import {
  MAX_REVIEW_NOTES_LENGTH,
  canActorAddToReview,
  canActorAssign,
  canActorRequestReReview,
  canActorReview,
  isBolnaFirstTimeReviewEligible,
  isCallEligibleToAddToReview,
  isSarvamFirstTimeReviewEligible,
  normalizeReviewNotes,
  resolveAssignmentAction,
  resolveReReviewTransition,
  resolveReviewTransition,
} from "../domain/rules/call-review.rules";
import {
  AlreadyAssignedToUserError,
  CallNotAssignedError,
  InvalidReviewTransitionError,
} from "../domain/errors/call-review.errors";

describe("call-review.rules", () => {
  describe("Bolna first-time eligibility", () => {
    it("queues a new completion with duration > 0", () => {
      expect(
        isBolnaFirstTimeReviewEligible({
          source: "CAMPAIGN",
          campaignId: "camp-1",
          prevStatus: "CALLING",
          prevDuration: null,
          prevReviewStatus: null,
          nextStatus: "COMPLETED",
          nextDuration: 25,
        }),
      ).toBe(true);
    });

    it("queues once when duration arrives late on a previously COMPLETED call with duration 0/null", () => {
      expect(
        isBolnaFirstTimeReviewEligible({
          source: "CAMPAIGN",
          campaignId: "camp-1",
          prevStatus: "COMPLETED",
          prevDuration: 0,
          prevReviewStatus: null,
          nextStatus: "COMPLETED",
          nextDuration: 30,
        }),
      ).toBe(true);

      expect(
        isBolnaFirstTimeReviewEligible({
          source: "CAMPAIGN",
          campaignId: "camp-1",
          prevStatus: "COMPLETED",
          prevDuration: null,
          prevReviewStatus: null,
          nextStatus: "COMPLETED",
          nextDuration: 15,
        }),
      ).toBe(true);
    });

    it("does not queue a replay on a legacy COMPLETED call with duration > 0", () => {
      expect(
        isBolnaFirstTimeReviewEligible({
          source: "CAMPAIGN",
          campaignId: "camp-1",
          prevStatus: "COMPLETED",
          prevDuration: 45,
          prevReviewStatus: null,
          nextStatus: "COMPLETED",
          nextDuration: 45,
        }),
      ).toBe(false);
    });

    it("does not queue when reviewStatus is already set", () => {
      expect(
        isBolnaFirstTimeReviewEligible({
          source: "CAMPAIGN",
          campaignId: "camp-1",
          prevStatus: "COMPLETED",
          prevDuration: 0,
          prevReviewStatus: "REVIEWED",
          nextStatus: "COMPLETED",
          nextDuration: 30,
        }),
      ).toBe(false);
    });

    it("rejects non-campaign, missing campaignId, non-COMPLETED, and duration <= 0", () => {
      const base = {
        source: "CAMPAIGN" as const,
        campaignId: "camp-1",
        prevStatus: "CALLING" as const,
        prevDuration: null,
        prevReviewStatus: null,
        nextStatus: "COMPLETED" as const,
        nextDuration: 10,
      };

      expect(isBolnaFirstTimeReviewEligible({ ...base, source: "INBOUND" })).toBe(false);
      expect(isBolnaFirstTimeReviewEligible({ ...base, source: "QUICK_DIAL" })).toBe(false);
      expect(isBolnaFirstTimeReviewEligible({ ...base, campaignId: null })).toBe(false);
      expect(isBolnaFirstTimeReviewEligible({ ...base, nextStatus: "NO_ANSWER" })).toBe(false);
      expect(isBolnaFirstTimeReviewEligible({ ...base, nextStatus: "BUSY" })).toBe(false);
      expect(isBolnaFirstTimeReviewEligible({ ...base, nextStatus: "FAILED" })).toBe(false);
      expect(isBolnaFirstTimeReviewEligible({ ...base, nextDuration: 0 })).toBe(false);
      expect(isBolnaFirstTimeReviewEligible({ ...base, nextDuration: null })).toBe(false);
    });
  });

  describe("Sarvam history-based first-time eligibility", () => {
    it("queues connected + completed and connected + partial when no prior eligible attempt exists", () => {
      const base = {
        source: "CAMPAIGN" as const,
        campaignId: "camp-1",
        prevStatus: null,
        prevReviewStatus: null,
        existingHistory: [],
        connectivityStatus: "connected",
      };

      expect(
        isSarvamFirstTimeReviewEligible({ ...base, completionStatus: "completed" }),
      ).toBe(true);
      expect(
        isSarvamFirstTimeReviewEligible({ ...base, completionStatus: "partial" }),
      ).toBe(true);
    });

    it("queues once on connected+failed followed by connected+completed", () => {
      // Attempt 1: connected + failed -> NOT eligible
      expect(
        isSarvamFirstTimeReviewEligible({
          source: "CAMPAIGN",
          campaignId: "camp-1",
          prevStatus: null,
          prevReviewStatus: null,
          existingHistory: [],
          connectivityStatus: "connected",
          completionStatus: "failed",
        }),
      ).toBe(false);

      // Attempt 2: connected + completed after connected + failed -> QUEUES ONCE
      expect(
        isSarvamFirstTimeReviewEligible({
          source: "CAMPAIGN",
          campaignId: "camp-1",
          prevStatus: "COMPLETED",
          prevReviewStatus: null,
          existingHistory: [
            {
              connectivity_status: "connected",
              completion_status: "failed",
            },
          ],
          connectivityStatus: "connected",
          completionStatus: "completed",
        }),
      ).toBe(true);

      // Attempt 3: another connected + completed -> DOES NOT queue again
      expect(
        isSarvamFirstTimeReviewEligible({
          source: "CAMPAIGN",
          campaignId: "camp-1",
          prevStatus: "COMPLETED",
          prevReviewStatus: null,
          existingHistory: [
            { connectivity_status: "connected", completion_status: "failed" },
            { connectivity_status: "connected", completion_status: "completed" },
          ],
          connectivityStatus: "connected",
          completionStatus: "completed",
        }),
      ).toBe(false);
    });

    it("does not queue legacy COMPLETED calls with empty or incomplete history", () => {
      expect(
        isSarvamFirstTimeReviewEligible({
          source: "CAMPAIGN",
          campaignId: "camp-1",
          prevStatus: "COMPLETED",
          prevReviewStatus: null,
          existingHistory: [],
          connectivityStatus: "connected",
          completionStatus: "completed",
        }),
      ).toBe(false);

      expect(
        isSarvamFirstTimeReviewEligible({
          source: "CAMPAIGN",
          campaignId: "camp-1",
          prevStatus: "COMPLETED",
          prevReviewStatus: null,
          existingHistory: [{ completion_status: "failed" }],
          connectivityStatus: "connected",
          completionStatus: "completed",
        }),
      ).toBe(false);
    });

    it("rejects unconnected, failed completion, non-campaign, and already-reviewed calls", () => {
      const base = {
        source: "CAMPAIGN" as const,
        campaignId: "camp-1",
        prevStatus: "NO_ANSWER" as const,
        prevReviewStatus: null,
        existingHistory: [
          { connectivity_status: "no_answer", completion_status: "failed" },
        ],
        connectivityStatus: "connected",
        completionStatus: "completed",
      };

      expect(isSarvamFirstTimeReviewEligible({ ...base, connectivityStatus: "busy" })).toBe(false);
      expect(isSarvamFirstTimeReviewEligible({ ...base, connectivityStatus: "no_answer" })).toBe(false);
      expect(isSarvamFirstTimeReviewEligible({ ...base, completionStatus: "failed" })).toBe(false);
      expect(isSarvamFirstTimeReviewEligible({ ...base, source: "INBOUND" })).toBe(false);
      expect(isSarvamFirstTimeReviewEligible({ ...base, prevReviewStatus: "REVIEWED" })).toBe(false);
    });
  });

  describe("Manual Add to review eligibility", () => {
    it("allows OWNER and ADMIN only", () => {
      expect(canActorAddToReview("OWNER")).toBe(true);
      expect(canActorAddToReview("ADMIN")).toBe(true);
      expect(canActorAddToReview("USER")).toBe(false);
    });

    it("checks Bolna COMPLETED + duration > 0 and campaign scope", () => {
      const base = {
        provider: "BOLNA" as const,
        source: "CAMPAIGN" as const,
        campaignId: "camp-1",
        status: "COMPLETED" as const,
        duration: 20,
        reviewStatus: null,
      };
      expect(isCallEligibleToAddToReview(base)).toBe(true);
      expect(isCallEligibleToAddToReview({ ...base, duration: 0 })).toBe(false);
      expect(isCallEligibleToAddToReview({ ...base, status: "BUSY" })).toBe(false);
      expect(isCallEligibleToAddToReview({ ...base, source: "QUICK_DIAL" })).toBe(false);
      expect(isCallEligibleToAddToReview({ ...base, reviewStatus: "PENDING" })).toBe(false);
    });

    it("checks Sarvam callHistory only (strict fail-closed on missing fields)", () => {
      const base = {
        provider: "SARVAM" as const,
        source: "CAMPAIGN" as const,
        campaignId: "camp-1",
        status: "BUSY" as const,
        duration: 136,
        reviewStatus: null,
      };
      // Earlier connected+completed attempt followed by busy retry IS eligible
      expect(
        isCallEligibleToAddToReview({
          ...base,
          callHistory: [
            { connectivity_status: "connected", completion_status: "completed" },
            { connectivity_status: "busy", completion_status: "failed" },
          ],
        }),
      ).toBe(true);
      // Partial attempt IS eligible
      expect(
        isCallEligibleToAddToReview({
          ...base,
          status: "COMPLETED",
          callHistory: [
            { connectivity_status: "connected", completion_status: "partial" },
          ],
        }),
      ).toBe(true);
      // Missing connectivity_status or connected+failed is NOT eligible (fail closed)
      expect(
        isCallEligibleToAddToReview({
          ...base,
          status: "COMPLETED",
          callHistory: [{ completion_status: "completed" }],
        }),
      ).toBe(false);
      expect(
        isCallEligibleToAddToReview({
          ...base,
          status: "COMPLETED",
          callHistory: [
            { connectivity_status: "connected", completion_status: "failed" },
          ],
        }),
      ).toBe(false);
    });
  });

  describe("Role permissions", () => {
    it("restricts assign and re-review to OWNER and ADMIN", () => {
      expect(canActorAssign("OWNER")).toBe(true);
      expect(canActorAssign("ADMIN")).toBe(true);
      expect(canActorAssign("USER")).toBe(false);

      expect(canActorRequestReReview("OWNER")).toBe(true);
      expect(canActorRequestReReview("ADMIN")).toBe(true);
      expect(canActorRequestReReview("USER")).toBe(false);
    });

    it("allows USER to review only unassigned or assigned-to-self calls", () => {
      expect(canActorReview("OWNER", "u1", "u2")).toBe(true);
      expect(canActorReview("ADMIN", "u1", "u2")).toBe(true);
      expect(canActorReview("USER", "u1", null)).toBe(true);
      expect(canActorReview("USER", "u1", "u1")).toBe(true);
      expect(canActorReview("USER", "u1", "u2")).toBe(false);
    });
  });

  describe("Assignment transition matrix", () => {
    it("allows PENDING -> ASSIGNED when assigning", () => {
      expect(resolveAssignmentAction("PENDING", null, "u1")).toEqual({
        toStatus: "ASSIGNED",
        eventType: "ASSIGNED",
      });
    });

    it("rejects unassigning PENDING with CallNotAssignedError", () => {
      expect(() => resolveAssignmentAction("PENDING", null, null)).toThrow(
        CallNotAssignedError,
      );
    });

    it("allows ASSIGNED -> ASSIGNED (reassign) and ASSIGNED -> PENDING (unassign)", () => {
      expect(resolveAssignmentAction("ASSIGNED", "u1", "u2")).toEqual({
        toStatus: "ASSIGNED",
        eventType: "REASSIGNED",
      });
      expect(resolveAssignmentAction("ASSIGNED", "u1", null)).toEqual({
        toStatus: "PENDING",
        eventType: "UNASSIGNED",
      });
    });

    it("rejects reassigning to the exact same assignee", () => {
      expect(() => resolveAssignmentAction("ASSIGNED", "u1", "u1")).toThrow(
        AlreadyAssignedToUserError,
      );
      expect(() => resolveAssignmentAction("RE_REVIEW", "u1", "u1")).toThrow(
        AlreadyAssignedToUserError,
      );
    });

    it("keeps RE_REVIEW status across assign, reassign, and unassign", () => {
      expect(resolveAssignmentAction("RE_REVIEW", null, "u1")).toEqual({
        toStatus: "RE_REVIEW",
        eventType: "ASSIGNED",
      });
      expect(resolveAssignmentAction("RE_REVIEW", "u1", "u2")).toEqual({
        toStatus: "RE_REVIEW",
        eventType: "REASSIGNED",
      });
      expect(resolveAssignmentAction("RE_REVIEW", "u1", null)).toEqual({
        toStatus: "RE_REVIEW",
        eventType: "UNASSIGNED",
      });
      expect(() => resolveAssignmentAction("RE_REVIEW", null, null)).toThrow(
        CallNotAssignedError,
      );
    });

    it("rejects assignment changes on null and REVIEWED", () => {
      expect(() => resolveAssignmentAction(null, null, "u1")).toThrow(
        InvalidReviewTransitionError,
      );
      expect(() => resolveAssignmentAction("REVIEWED", "u1", "u2")).toThrow(
        InvalidReviewTransitionError,
      );
      expect(() => resolveAssignmentAction("REVIEWED", "u1", null)).toThrow(
        InvalidReviewTransitionError,
      );
    });
  });

  describe("Review and re-review transitions", () => {
    it("allows reviewing PENDING, ASSIGNED, RE_REVIEW and rejects null/REVIEWED", () => {
      expect(resolveReviewTransition("PENDING")).toBe("REVIEWED");
      expect(resolveReviewTransition("ASSIGNED")).toBe("REVIEWED");
      expect(resolveReviewTransition("RE_REVIEW")).toBe("REVIEWED");
      expect(() => resolveReviewTransition(null)).toThrow(
        InvalidReviewTransitionError,
      );
      expect(() => resolveReviewTransition("REVIEWED")).toThrow(
        InvalidReviewTransitionError,
      );
    });

    it("allows requesting re-review only from REVIEWED", () => {
      expect(resolveReReviewTransition("REVIEWED")).toBe("RE_REVIEW");
      expect(() => resolveReReviewTransition(null)).toThrow(
        InvalidReviewTransitionError,
      );
      expect(() => resolveReReviewTransition("PENDING")).toThrow(
        InvalidReviewTransitionError,
      );
      expect(() => resolveReReviewTransition("ASSIGNED")).toThrow(
        InvalidReviewTransitionError,
      );
      expect(() => resolveReReviewTransition("RE_REVIEW")).toThrow(
        InvalidReviewTransitionError,
      );
    });
  });

  describe("normalizeReviewNotes", () => {
    it("trims whitespace and turns empty strings into null", () => {
      expect(normalizeReviewNotes(undefined)).toBeNull();
      expect(normalizeReviewNotes(null)).toBeNull();
      expect(normalizeReviewNotes("   ")).toBeNull();
      expect(normalizeReviewNotes("  hello  ")).toBe("hello");
      expect(MAX_REVIEW_NOTES_LENGTH).toBe(2000);
    });
  });
});
