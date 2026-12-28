import { describe, it, expect, beforeAll, afterAll, beforeEach } from "vitest";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "crypto";
import { PrismaCallReviewRepository } from "../infrastructure/repositories/prisma-call-review.repository";
import { PrismaWebhookRepository } from "../../webhooks/infrastructure/repositories/prisma-webhook.repository";
import { AssignCallReviewUseCase } from "../application/use-cases/review/assign-call-review.use-case";
import { SubmitCallReviewUseCase } from "../application/use-cases/review/submit-call-review.use-case";
import { RequestCallReReviewUseCase } from "../application/use-cases/review/request-call-re-review.use-case";
import { AddCallToReviewUseCase } from "../application/use-cases/review/add-call-to-review.use-case";
import { PrismaUserRepository } from "../../users/infrastructure/repositories/prisma-user.repository";
import {
  InvalidAssigneeError,
  ReviewConflictError,
} from "../domain/errors/call-review.errors";
import { LastOwnerCannotBeRemovedError } from "../../users/domain/errors/user.errors";

const TEST_DATABASE_URL = process.env.TEST_DATABASE_URL?.trim();

function assertSafeTestDatabaseUrl(url: string): void {
  const lower = url.toLowerCase();
  const forbidden = ["prod", "production", "staging"];
  if (forbidden.some((marker) => lower.includes(marker))) {
    throw new Error(
      `Refusing to run DB integration tests against non-test database URL: ${url}`,
    );
  }
}

const describeWithDb = TEST_DATABASE_URL ? describe : describe.skip;

describeWithDb("Call review & member removal PostgreSQL integration", () => {
  let prisma: PrismaClient;
  let reviewRepo: PrismaCallReviewRepository;
  let userRepo: PrismaUserRepository;
  let assignUc: AssignCallReviewUseCase;
  let submitUc: SubmitCallReviewUseCase;
  let reReviewUc: RequestCallReReviewUseCase;

  let tenantId: string;
  let campaignId: string;
  let owner1Id: string;
  let owner2Id: string;
  let memberId: string;

  beforeAll(async () => {
    assertSafeTestDatabaseUrl(TEST_DATABASE_URL!);
    prisma = new PrismaClient({
      datasources: { db: { url: TEST_DATABASE_URL } },
    });
    await prisma.$connect();

    reviewRepo = new PrismaCallReviewRepository(prisma);
    userRepo = new PrismaUserRepository(prisma);
    assignUc = new AssignCallReviewUseCase(reviewRepo);
    submitUc = new SubmitCallReviewUseCase(reviewRepo);
    reReviewUc = new RequestCallReReviewUseCase(reviewRepo);
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  beforeEach(async () => {
    const suffix = randomUUID().slice(0, 8);
    tenantId = randomUUID();
    campaignId = randomUUID();
    owner1Id = randomUUID();
    owner2Id = randomUUID();
    memberId = randomUUID();

    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: `Test Tenant ${suffix}`,
        email: `tenant-${suffix}@test.local`,
      },
    });

    await prisma.user.createMany({
      data: [
        {
          id: owner1Id,
          email: `owner1-${suffix}@test.local`,
          password: "hash",
          name: "Owner One",
        },
        {
          id: owner2Id,
          email: `owner2-${suffix}@test.local`,
          password: "hash",
          name: "Owner Two",
        },
        {
          id: memberId,
          email: `member-${suffix}@test.local`,
          password: "hash",
          name: "Member One",
        },
      ],
    });

    await prisma.tenantUser.createMany({
      data: [
        { tenantId, userId: owner1Id, role: "OWNER" },
        { tenantId, userId: owner2Id, role: "OWNER" },
        { tenantId, userId: memberId, role: "USER" },
      ],
    });

    await prisma.campaign.create({
      data: {
        id: campaignId,
        name: `Test Campaign ${suffix}`,
        tenantId,
      },
    });
  });

  async function createCall(overrides: {
    reviewStatus?: "PENDING" | "ASSIGNED" | "REVIEWED" | "RE_REVIEW" | null;
    assignedToId?: string | null;
    reviewedById?: string | null;
  }) {
    const leadId = randomUUID();
    await prisma.lead.create({
      data: {
        id: leadId,
        phone: `+9199${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`,
        tenantId,
        campaignId,
      },
    });

    const callId = randomUUID();
    await prisma.call.create({
      data: {
        id: callId,
        tenantId,
        campaignId,
        leadId,
        source: "CAMPAIGN",
        status: "COMPLETED",
        duration: 45,
        endedAt: new Date(),
        reviewStatus: overrides.reviewStatus ?? null,
        assignedToId: overrides.assignedToId ?? null,
        assignedById: overrides.assignedToId ? owner1Id : null,
        assignedAt: overrides.assignedToId ? new Date() : null,
        reviewedById: overrides.reviewedById ?? null,
        reviewedAt: overrides.reviewedById ? new Date() : null,
        reviewOutcomes: overrides.reviewedById ? ["GOOD_CALL"] : [],
      },
    });
    return callId;
  }

  it("allows only one concurrent review to succeed and rejects the other with 409", async () => {
    const callId = await createCall({ reviewStatus: "PENDING" });

    const results = await Promise.allSettled([
      submitUc.execute({
        tenantId,
        callId,
        actorId: owner1Id,
        actorRole: "OWNER",
        outcomes: ["GOOD_CALL"],
        expectedStatus: "PENDING",
        expectedAssignedToId: null,
      }),
      submitUc.execute({
        tenantId,
        callId,
        actorId: owner2Id,
        actorRole: "OWNER",
        outcomes: ["QUALIFIED_LEAD"],
        expectedStatus: "PENDING",
        expectedAssignedToId: null,
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      ReviewConflictError,
    );

    const events = await prisma.callReviewEvent.findMany({
      where: { tenantId, callId },
    });
    expect(events).toHaveLength(1);
  });

  it("prevents concurrent assignment from leaving a call assigned to a removed member", async () => {
    const callId = await createCall({ reviewStatus: "PENDING" });

    const [assignRes, removeRes] = await Promise.allSettled([
      assignUc.execute({
        tenantId,
        callId,
        actorId: owner1Id,
        actorRole: "OWNER",
        assignedToId: memberId,
        expectedStatus: "PENDING",
        expectedAssignedToId: null,
      }),
      userRepo.delete(tenantId, memberId, "OWNER"),
    ]);

    expect(removeRes.status).toBe("fulfilled");
    if (assignRes.status === "rejected") {
      expect(assignRes.reason).toBeInstanceOf(InvalidAssigneeError);
    }

    const callAfter = await prisma.call.findUniqueOrThrow({
      where: { id: callId },
    });
    expect(callAfter.assignedToId).toBeNull();
    expect(callAfter.reviewStatus).toBe("PENDING");
  });

  it("serializes concurrent two-owner removal and preserves exactly one OWNER", async () => {
    const results = await Promise.allSettled([
      userRepo.delete(tenantId, owner1Id, "OWNER"),
      userRepo.delete(tenantId, owner2Id, "OWNER"),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      LastOwnerCannotBeRemovedError,
    );

    const remainingOwners = await prisma.tenantUser.count({
      where: { tenantId, role: "OWNER" },
    });
    expect(remainingOwners).toBe(1);
  });

  it("unassigns 200+ open calls via set-based SQL and logs SYSTEM events", async () => {
    const leadIds = Array.from({ length: 220 }, () => randomUUID());
    await prisma.lead.createMany({
      data: leadIds.map((id, i) => ({
        id,
        phone: `+9188${String(i).padStart(8, "0")}`,
        tenantId,
        campaignId,
      })),
    });

    await prisma.call.createMany({
      data: leadIds.map((leadId, i) => ({
        id: randomUUID(),
        tenantId,
        campaignId,
        leadId,
        source: "CAMPAIGN" as const,
        status: "COMPLETED" as const,
        duration: 30,
        endedAt: new Date(),
        reviewStatus:
          i < 150
            ? ("ASSIGNED" as const)
            : i < 200
              ? ("RE_REVIEW" as const)
              : ("REVIEWED" as const),
        assignedToId: memberId,
        assignedById: owner1Id,
        assignedAt: new Date(),
        reviewedById: i >= 200 ? memberId : null,
        reviewedAt: i >= 200 ? new Date() : null,
        reviewOutcomes: i >= 200 ? (["GOOD_CALL"] as const) : [],
      })),
    });

    const start = Date.now();
    await userRepo.delete(tenantId, memberId, "OWNER");
    const elapsedMs = Date.now() - start;
    expect(elapsedMs).toBeLessThan(10_000);

    const pendingCount = await prisma.call.count({
      where: { tenantId, reviewStatus: "PENDING", assignedToId: null },
    });
    const reReviewUnassigned = await prisma.call.count({
      where: { tenantId, reviewStatus: "RE_REVIEW", assignedToId: null },
    });
    const reviewedStillAssigned = await prisma.call.count({
      where: { tenantId, reviewStatus: "REVIEWED", assignedToId: memberId },
    });
    const systemEvents = await prisma.callReviewEvent.count({
      where: { tenantId, type: "UNASSIGNED", source: "SYSTEM" },
    });

    expect(pendingCount).toBe(150);
    expect(reReviewUnassigned).toBe(50);
    expect(reviewedStillAssigned).toBe(20);
    expect(systemEvents).toBe(200);
  });

  it("clears removed assignee on re-review and writes RE_REVIEW_REQUESTED + SYSTEM UNASSIGNED events", async () => {
    const callId = await createCall({
      reviewStatus: "REVIEWED",
      assignedToId: memberId,
      reviewedById: memberId,
    });
    await userRepo.delete(tenantId, memberId, "OWNER");

    const updated = await reReviewUc.execute({
      tenantId,
      callId,
      actorId: owner1Id,
      actorRole: "OWNER",
      notes: "Double-check compliance",
      expectedStatus: "REVIEWED",
      expectedAssignedToId: memberId,
    });

    expect(updated.reviewStatus).toBe("RE_REVIEW");
    expect(updated.assignedToId).toBeNull();
    expect(updated.reviewedById).toBe(memberId);

    const events = await prisma.callReviewEvent.findMany({
      where: { tenantId, callId },
      orderBy: { createdAt: "asc" },
    });
    expect(events.map((e) => `${e.type}:${e.source}`)).toEqual([
      "RE_REVIEW_REQUESTED:SINGLE",
      "UNASSIGNED:SYSTEM",
    ]);
  });

  it("enforces onDelete: Restrict on User referenced by Call", async () => {
    await createCall({
      reviewStatus: "ASSIGNED",
      assignedToId: memberId,
    });

    await expect(
      prisma.user.delete({ where: { id: memberId } }),
    ).rejects.toThrow();
  });

  it("Bolna completeCallAndMaybeQueueReview queues new completion, late duration once, and ignores legacy replay", async () => {
    const webhookRepo = new PrismaWebhookRepository();

    // 1. New completion: CALLING -> COMPLETED, duration: 25
    const lead1 = randomUUID();
    const call1 = randomUUID();
    await prisma.lead.create({
      data: { id: lead1, phone: `+9177${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`, tenantId, campaignId },
    });
    await prisma.call.create({
      data: { id: call1, tenantId, campaignId, leadId: lead1, source: "CAMPAIGN", status: "CALLING", duration: null, reviewStatus: null },
    });

    const firstRes = await webhookRepo.completeCallAndMaybeQueueReview(tenantId, call1, {
      status: "COMPLETED",
      duration: 25,
    });
    expect(firstRes.queuedForReview).toBe(true);
    expect((await prisma.call.findUniqueOrThrow({ where: { id: call1 } })).reviewStatus).toBe("PENDING");

    // 2. Late duration: first COMPLETED with duration 0, then COMPLETED with duration 30, then replay
    const lead2 = randomUUID();
    const call2 = randomUUID();
    await prisma.lead.create({
      data: { id: lead2, phone: `+9176${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`, tenantId, campaignId },
    });
    await prisma.call.create({
      data: { id: call2, tenantId, campaignId, leadId: lead2, source: "CAMPAIGN", status: "CALLING", duration: null, reviewStatus: null },
    });

    const zeroDur = await webhookRepo.completeCallAndMaybeQueueReview(tenantId, call2, {
      status: "COMPLETED",
      duration: 0,
    });
    expect(zeroDur.queuedForReview).toBe(false);
    expect((await prisma.call.findUniqueOrThrow({ where: { id: call2 } })).reviewStatus).toBeNull();

    const lateDur = await webhookRepo.completeCallAndMaybeQueueReview(tenantId, call2, {
      status: "COMPLETED",
      duration: 30,
    });
    expect(lateDur.queuedForReview).toBe(true);
    expect((await prisma.call.findUniqueOrThrow({ where: { id: call2 } })).reviewStatus).toBe("PENDING");

    const replayDur = await webhookRepo.completeCallAndMaybeQueueReview(tenantId, call2, {
      status: "COMPLETED",
      duration: 30,
    });
    expect(replayDur.queuedForReview).toBe(false);

    // 3. Legacy completed call (reviewStatus = null, duration > 0) replay does NOT queue
    const legacyCall = await createCall({ reviewStatus: null });
    const legacyReplay = await webhookRepo.completeCallAndMaybeQueueReview(tenantId, legacyCall, {
      status: "COMPLETED",
      duration: 45,
    });
    expect(legacyReplay.queuedForReview).toBe(false);
    expect((await prisma.call.findUniqueOrThrow({ where: { id: legacyCall } })).reviewStatus).toBeNull();

    // 4. Null-duration replay does NOT wipe duration on legacy completed call
    const nullReplay = await webhookRepo.completeCallAndMaybeQueueReview(tenantId, legacyCall, {
      status: "COMPLETED",
      duration: null,
    });
    expect(nullReplay.queuedForReview).toBe(false);
    const legacyAfter = await prisma.call.findUniqueOrThrow({ where: { id: legacyCall } });
    expect(legacyAfter.duration).toBe(45);
    expect(legacyAfter.reviewStatus).toBeNull();
  });

  it("concurrent addCallToReview creates exactly one ADDED_TO_QUEUE event", async () => {
    const addUc = new AddCallToReviewUseCase(reviewRepo);
    const callId = await createCall({ reviewStatus: null });

    const results = await Promise.allSettled([
      addUc.execute({
        tenantId,
        callId,
        actorId: owner1Id,
        actorRole: "OWNER",
      }),
      addUc.execute({
        tenantId,
        callId,
        actorId: owner2Id,
        actorRole: "OWNER",
      }),
    ]);

    const fulfilled = results.filter((r) => r.status === "fulfilled");
    const rejected = results.filter((r) => r.status === "rejected");
    expect(fulfilled).toHaveLength(1);
    expect(rejected).toHaveLength(1);
    expect((rejected[0] as PromiseRejectedResult).reason).toBeInstanceOf(
      ReviewConflictError,
    );

    const events = await prisma.callReviewEvent.findMany({
      where: { tenantId, callId, type: "ADDED_TO_QUEUE" },
    });
    expect(events).toHaveLength(1);
  });
});
