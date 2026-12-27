import { describe, it, expect, vi } from "vitest";
import type {
  CallReviewRepository,
  CallReviewSnapshot,
} from "../application/interfaces/call-review-repository.interface";
import { AssignCallReviewUseCase } from "../application/use-cases/review/assign-call-review.use-case";
import { SubmitCallReviewUseCase } from "../application/use-cases/review/submit-call-review.use-case";
import { RequestCallReReviewUseCase } from "../application/use-cases/review/request-call-re-review.use-case";
import { BulkAssignCallReviewsUseCase } from "../application/use-cases/review/bulk-assign-call-reviews.use-case";
import { BulkReviewCallsUseCase } from "../application/use-cases/review/bulk-review-calls.use-case";
import { AddCallToReviewUseCase } from "../application/use-cases/review/add-call-to-review.use-case";
import { BulkAddCallsToReviewUseCase } from "../application/use-cases/review/bulk-add-calls-to-review.use-case";
import {
  CallReviewNotFoundError,
  InvalidReviewTransitionError,
  ReviewConflictError,
  ReviewPermissionDeniedError,
} from "../domain/errors/call-review.errors";
import { ValidationError } from "../../../shared/errors/validation.error";
import {
  assignCallReviewSchema,
  bulkAddToReviewSchema,
  bulkAssignCallReviewsSchema,
  bulkReviewCallsSchema,
  submitCallReviewSchema,
} from "../presentation/call.schema";
import { CallCompletionService } from "../../webhooks/application/services/call-completion.service";
import type {
  ResolvedCallContext,
  WebhookRepository,
} from "../../webhooks/application/interfaces/webhook-repository.interface";
import { DeleteUserUseCase } from "../../users/application/use-cases/delete-user.use-case";
import type { UserRepository } from "../../users/application/interfaces/user-repository.interface";

const TENANT_ID = "11111111-1111-4111-8111-111111111111";
const OWNER_ID = "22222222-2222-4222-8222-222222222222";
const USER_A_ID = "33333333-3333-4333-8333-333333333333";
const USER_B_ID = "44444444-4444-4444-8444-444444444444";
const CALL_1_ID = "55555555-5555-4555-8555-555555555555";
const CALL_2_ID = "66666666-6666-4666-8666-666666666666";

function makeSnapshot(
  overrides: Partial<CallReviewSnapshot> = {},
): CallReviewSnapshot {
  return {
    id: CALL_1_ID,
    tenantId: TENANT_ID,
    campaignId: "camp-1",
    reviewStatus: "PENDING",
    assignedToId: null,
    assignedById: null,
    assignedAt: null,
    reviewedById: null,
    reviewedAt: null,
    reviewOutcomes: [],
    reviewNotes: null,
    ...overrides,
  };
}

function makeMockRepo(
  overrides: Partial<CallReviewRepository> = {},
): CallReviewRepository {
  return {
    findCallReviewSnapshot: vi.fn().mockResolvedValue(makeSnapshot()),
    addCallToReview: vi.fn().mockResolvedValue(makeSnapshot({ reviewStatus: "PENDING" })),
    applyAssignmentTransition: vi.fn().mockResolvedValue(
      makeSnapshot({ reviewStatus: "ASSIGNED", assignedToId: USER_A_ID }),
    ),
    applyReviewTransition: vi
      .fn()
      .mockResolvedValue(makeSnapshot({ reviewStatus: "REVIEWED" })),
    applyReReviewTransition: vi
      .fn()
      .mockResolvedValue(makeSnapshot({ reviewStatus: "RE_REVIEW" })),
    listReviewEvents: vi.fn().mockResolvedValue([]),
    getCampaignReviewCounts: vi.fn().mockResolvedValue({
      totalReviewable: 0,
      reviewed: 0,
      pending: 0,
      pendingQueue: 0,
      assigned: 0,
      assignedToMe: 0,
      reReview: 0,
      notInReview: 0,
    }),
    ...overrides,
  };
}

describe("call-review schemas", () => {
  it("requires expectedStatus and expectedAssignedToId on single-call mutations", () => {
    expect(
      assignCallReviewSchema.safeParse({ assignedToId: USER_A_ID }).success,
    ).toBe(false);
    expect(
      submitCallReviewSchema.safeParse({ outcomes: ["GOOD_CALL"] }).success,
    ).toBe(false);
    expect(
      submitCallReviewSchema.safeParse({
        outcomes: ["GOOD_CALL"],
        expectedStatus: "PENDING",
        expectedAssignedToId: null,
      }).success,
    ).toBe(true);
  });

  it("rejects bulk requests missing expectedStates, duplicates, or >100 calls", () => {
    expect(
      bulkAssignCallReviewsSchema.safeParse({
        callIds: [CALL_1_ID],
        assignedToId: USER_A_ID,
        expectedStates: {},
      }).success,
    ).toBe(false);

    expect(
      bulkAssignCallReviewsSchema.safeParse({
        callIds: [CALL_1_ID, CALL_1_ID],
        assignedToId: USER_A_ID,
        expectedStates: {
          [CALL_1_ID]: { status: "PENDING", assignedToId: null },
        },
      }).success,
    ).toBe(false);

    const tooManyIds = Array.from(
      { length: 101 },
      (_, i) =>
        `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    const expectedStates = Object.fromEntries(
      tooManyIds.map((id) => [id, { status: "PENDING" as const, assignedToId: null }]),
    );
    expect(
      bulkReviewCallsSchema.safeParse({
        callIds: tooManyIds,
        outcomes: ["GOOD_CALL"],
        expectedStates,
      }).success,
    ).toBe(false);
  });

  it("rejects review notes longer than 2000 characters and empty outcomes", () => {
    expect(
      submitCallReviewSchema.safeParse({
        outcomes: [],
        expectedStatus: "PENDING",
        expectedAssignedToId: null,
      }).success,
    ).toBe(false);

    expect(
      submitCallReviewSchema.safeParse({
        outcomes: ["GOOD_CALL"],
        notes: "a".repeat(2001),
        expectedStatus: "PENDING",
        expectedAssignedToId: null,
      }).success,
    ).toBe(false);
  });
});

describe("call-review use cases", () => {
  it("denies USER from assigning or requesting re-review", async () => {
    const repo = makeMockRepo();
    const assignUc = new AssignCallReviewUseCase(repo);
    const reReviewUc = new RequestCallReReviewUseCase(repo);

    await expect(
      assignUc.execute({
        tenantId: TENANT_ID,
        callId: CALL_1_ID,
        actorId: USER_A_ID,
        actorRole: "USER",
        assignedToId: USER_A_ID,
        expectedStatus: "PENDING",
        expectedAssignedToId: null,
      }),
    ).rejects.toThrow(ReviewPermissionDeniedError);

    await expect(
      reReviewUc.execute({
        tenantId: TENANT_ID,
        callId: CALL_1_ID,
        actorId: USER_A_ID,
        actorRole: "USER",
        expectedStatus: "REVIEWED",
        expectedAssignedToId: USER_A_ID,
      }),
    ).rejects.toThrow(ReviewPermissionDeniedError);
  });

  it("denies USER from reviewing a call assigned to another user", async () => {
    const repo = makeMockRepo({
      findCallReviewSnapshot: vi.fn().mockResolvedValue(
        makeSnapshot({ reviewStatus: "ASSIGNED", assignedToId: USER_B_ID }),
      ),
    });
    const uc = new SubmitCallReviewUseCase(repo);

    await expect(
      uc.execute({
        tenantId: TENANT_ID,
        callId: CALL_1_ID,
        actorId: USER_A_ID,
        actorRole: "USER",
        outcomes: ["GOOD_CALL"],
        expectedStatus: "ASSIGNED",
        expectedAssignedToId: USER_B_ID,
      }),
    ).rejects.toThrow(ReviewPermissionDeniedError);
  });

  it("returns 409 ReviewConflictError when expected state does not match", async () => {
    const repo = makeMockRepo({
      findCallReviewSnapshot: vi.fn().mockResolvedValue(
        makeSnapshot({ reviewStatus: "ASSIGNED", assignedToId: USER_B_ID }),
      ),
    });
    const uc = new SubmitCallReviewUseCase(repo);

    await expect(
      uc.execute({
        tenantId: TENANT_ID,
        callId: CALL_1_ID,
        actorId: OWNER_ID,
        actorRole: "OWNER",
        outcomes: ["QUALIFIED_LEAD"],
        expectedStatus: "PENDING",
        expectedAssignedToId: null,
      }),
    ).rejects.toThrow(ReviewConflictError);
  });

  it("rejects empty outcomes and notes > 2000 chars in SubmitCallReviewUseCase", async () => {
    const repo = makeMockRepo();
    const uc = new SubmitCallReviewUseCase(repo);

    await expect(
      uc.execute({
        tenantId: TENANT_ID,
        callId: CALL_1_ID,
        actorId: OWNER_ID,
        actorRole: "OWNER",
        outcomes: [],
        expectedStatus: "PENDING",
        expectedAssignedToId: null,
      }),
    ).rejects.toThrow(ValidationError);

    await expect(
      uc.execute({
        tenantId: TENANT_ID,
        callId: CALL_1_ID,
        actorId: OWNER_ID,
        actorRole: "OWNER",
        outcomes: ["GOOD_CALL"],
        notes: "x".repeat(2001),
        expectedStatus: "PENDING",
        expectedAssignedToId: null,
      }),
    ).rejects.toThrow(ValidationError);
  });

  it("handles bulk partial failure without aborting valid calls", async () => {
    const repo = makeMockRepo({
      findCallReviewSnapshot: vi
        .fn()
        .mockResolvedValueOnce(makeSnapshot({ id: CALL_1_ID, reviewStatus: "PENDING", assignedToId: null }))
        .mockResolvedValueOnce(makeSnapshot({ id: CALL_2_ID, reviewStatus: "ASSIGNED", assignedToId: USER_B_ID })),
      applyReviewTransition: vi
        .fn()
        .mockResolvedValueOnce(makeSnapshot({ id: CALL_1_ID, reviewStatus: "REVIEWED" })),
    });

    const bulkReview = new BulkReviewCallsUseCase(new SubmitCallReviewUseCase(repo));
    const result = await bulkReview.execute({
      tenantId: TENANT_ID,
      actorId: USER_A_ID,
      actorRole: "USER",
      callIds: [CALL_1_ID, CALL_2_ID],
      outcomes: ["GOOD_CALL"],
      expectedStates: {
        [CALL_1_ID]: { status: "PENDING", assignedToId: null },
        [CALL_2_ID]: { status: "ASSIGNED", assignedToId: USER_B_ID },
      },
    });

    expect(result.summary).toEqual({ total: 2, succeeded: 1, failed: 1 });
    expect(result.results[0].success).toBe(true);
    expect(result.results[1].success).toBe(false);
    expect(result.results[1].error?.statusCode).toBe(403);
  });

  it("rejects bulk assign > 100 calls", async () => {
    const repo = makeMockRepo();
    const bulkAssign = new BulkAssignCallReviewsUseCase(
      new AssignCallReviewUseCase(repo),
    );
    const ids = Array.from({ length: 101 }, (_, i) => `call-${i}`);

    await expect(
      bulkAssign.execute({
        tenantId: TENANT_ID,
        actorId: OWNER_ID,
        actorRole: "OWNER",
        callIds: ids,
        assignedToId: USER_A_ID,
        expectedStates: {},
      }),
    ).rejects.toThrow(ValidationError);
  });
});

describe("Bolna CallCompletionService delegation", () => {
  function makeCallContext(
    overrides: Partial<ResolvedCallContext> = {},
  ): ResolvedCallContext {
    return {
      id: CALL_1_ID,
      provider: "BOLNA",
      bolnaCallId: "bolna-1",
      tenantId: TENANT_ID,
      campaignId: "camp-1",
      leadId: "lead-1",
      batchId: "batch-1",
      source: "CAMPAIGN",
      status: "CALLING",
      duration: null,
      cost: null,
      recording: null,
      transcript: null,
      summary: null,
      callHistory: [],
      endedAt: null,
      updatedAt: new Date(),
      ...overrides,
    };
  }

  function makeWebhookRepo(): WebhookRepository {
    return {
      completeCallAndMaybeQueueReview: vi
        .fn()
        .mockResolvedValue({ queuedForReview: false }),
      updateCallTerminalState: vi.fn().mockResolvedValue(undefined),
      updateLeadStatus: vi.fn().mockResolvedValue(undefined),
    } as unknown as WebhookRepository;
  }

  it("always delegates terminal state and queueing decision to completeCallAndMaybeQueueReview", async () => {
    const repo = makeWebhookRepo();
    const svc = new CallCompletionService(repo);

    await svc.handleCallCompleted(
      makeCallContext(),
      { status: "completed", duration: 30 },
      "bolna-1",
    );

    expect(repo.completeCallAndMaybeQueueReview).toHaveBeenCalledWith(
      TENANT_ID,
      CALL_1_ID,
      expect.objectContaining({
        status: "COMPLETED",
        duration: 30,
      }),
    );
    expect(repo.updateCallTerminalState).not.toHaveBeenCalled();
  });
});

describe("DeleteUserUseCase delegation", () => {
  it("blocks self-deletion before touching repository", async () => {
    const userRepo = {
      delete: vi.fn(),
    } as unknown as UserRepository;
    const uc = new DeleteUserUseCase(userRepo);

    await expect(
      uc.execute(TENANT_ID, OWNER_ID, OWNER_ID, "OWNER"),
    ).rejects.toThrow();
    expect(userRepo.delete).not.toHaveBeenCalled();
  });

  it("delegates atomic locked removal with tenantId and actorRole", async () => {
    const userRepo = {
      delete: vi.fn().mockResolvedValue(undefined),
    } as unknown as UserRepository;
    const uc = new DeleteUserUseCase(userRepo);

    await uc.execute(TENANT_ID, OWNER_ID, USER_A_ID, "OWNER");
    expect(userRepo.delete).toHaveBeenCalledWith(TENANT_ID, USER_A_ID, "OWNER");
  });
});

describe("AddCallToReview & BulkAddCallsToReview", () => {
  const eligibleNullCall = (id = CALL_1_ID): CallReviewSnapshot =>
    makeSnapshot({
      id,
      provider: "BOLNA",
      source: "CAMPAIGN",
      status: "COMPLETED",
      duration: 25,
      reviewStatus: null,
    });

  it("denies USER role with 403", async () => {
    const repo = makeMockRepo({
      findCallReviewSnapshot: vi.fn().mockResolvedValue(eligibleNullCall()),
    });
    const uc = new AddCallToReviewUseCase(repo);

    await expect(
      uc.execute({
        tenantId: TENANT_ID,
        callId: CALL_1_ID,
        actorId: USER_A_ID,
        actorRole: "USER",
      }),
    ).rejects.toThrow(ReviewPermissionDeniedError);
  });

  it("enforces tenant isolation (returns 404 when call not found in session tenant)", async () => {
    const repo = makeMockRepo({
      findCallReviewSnapshot: vi.fn().mockResolvedValue(null),
    });
    const uc = new AddCallToReviewUseCase(repo);

    await expect(
      uc.execute({
        tenantId: TENANT_ID,
        callId: CALL_1_ID,
        actorId: OWNER_ID,
        actorRole: "OWNER",
      }),
    ).rejects.toThrow(CallReviewNotFoundError);
    expect(repo.findCallReviewSnapshot).toHaveBeenCalledWith(TENANT_ID, CALL_1_ID);
  });

  it("rejects already-queued calls with 409 and ineligible calls with InvalidReviewTransitionError", async () => {
    const alreadyQueuedRepo = makeMockRepo({
      findCallReviewSnapshot: vi.fn().mockResolvedValue(
        makeSnapshot({ reviewStatus: "PENDING" }),
      ),
    });
    await expect(
      new AddCallToReviewUseCase(alreadyQueuedRepo).execute({
        tenantId: TENANT_ID,
        callId: CALL_1_ID,
        actorId: OWNER_ID,
        actorRole: "OWNER",
      }),
    ).rejects.toThrow(ReviewConflictError);

    const ineligibleRepo = makeMockRepo({
      findCallReviewSnapshot: vi.fn().mockResolvedValue(
        makeSnapshot({
          provider: "BOLNA",
          source: "CAMPAIGN",
          status: "BUSY",
          duration: 0,
          reviewStatus: null,
        }),
      ),
    });
    await expect(
      new AddCallToReviewUseCase(ineligibleRepo).execute({
        tenantId: TENANT_ID,
        callId: CALL_1_ID,
        actorId: OWNER_ID,
        actorRole: "ADMIN",
      }),
    ).rejects.toThrow(InvalidReviewTransitionError);
  });

  it("validates bulk schema cap (max 100 unique UUIDs) and returns partial failures", async () => {
    const tooManyIds = Array.from(
      { length: 101 },
      (_, i) => `00000000-0000-4000-8000-${String(i).padStart(12, "0")}`,
    );
    expect(bulkAddToReviewSchema.safeParse({ callIds: tooManyIds }).success).toBe(false);
    expect(bulkAddToReviewSchema.safeParse({ callIds: [CALL_1_ID, CALL_1_ID] }).success).toBe(false);

    const repo = makeMockRepo({
      findCallReviewSnapshot: vi
        .fn()
        .mockResolvedValueOnce(eligibleNullCall(CALL_1_ID))
        .mockResolvedValueOnce(makeSnapshot({ id: CALL_2_ID, reviewStatus: "PENDING" })),
    });
    const bulkUc = new BulkAddCallsToReviewUseCase(new AddCallToReviewUseCase(repo));
    const res = await bulkUc.execute({
      tenantId: TENANT_ID,
      actorId: OWNER_ID,
      actorRole: "OWNER",
      callIds: [CALL_1_ID, CALL_2_ID],
    });

    expect(res.summary).toEqual({ total: 2, succeeded: 1, failed: 1 });
    expect(res.results[0].success).toBe(true);
    expect(res.results[1].success).toBe(false);
    expect(res.results[1].error?.statusCode).toBe(409);
  });
});
