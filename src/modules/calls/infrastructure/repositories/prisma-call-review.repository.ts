import type { Prisma, PrismaClient, ReviewStatus } from "@prisma/client";
import defaultPrisma from "../../../../shared/config/database/prisma";
import type {
  AddToReviewParams,
  ApplyAssignmentParams,
  ApplyReReviewParams,
  ApplyReviewParams,
  CallReviewEventRecord,
  CallReviewRepository,
  CallReviewSnapshot,
  CampaignReviewCounts,
} from "../../application/interfaces/call-review-repository.interface";
import {
  CallReviewNotFoundError,
  InvalidAssigneeError,
  ReviewConflictError,
} from "../../domain/errors/call-review.errors";

const reviewUserSelect = {
  id: true,
  name: true,
  email: true,
} as const;

const reviewSnapshotSelect = {
  id: true,
  tenantId: true,
  campaignId: true,
  provider: true,
  source: true,
  status: true,
  duration: true,
  callHistory: true,
  reviewStatus: true,
  assignedToId: true,
  assignedById: true,
  assignedAt: true,
  reviewedById: true,
  reviewedAt: true,
  reviewOutcomes: true,
  reviewNotes: true,
  assignedTo: { select: reviewUserSelect },
  reviewedBy: { select: reviewUserSelect },
} as const;

interface LockedTenantUserRow {
  id: string;
  isActive: boolean;
}

export class PrismaCallReviewRepository implements CallReviewRepository {
  constructor(private readonly prisma: PrismaClient = defaultPrisma) {}

  async findCallReviewSnapshot(
    tenantId: string,
    callId: string,
  ): Promise<CallReviewSnapshot | null> {
    return this.prisma.call.findFirst({
      where: { id: callId, tenantId, isDeleted: false },
      select: reviewSnapshotSelect,
    });
  }

  /**
   * Acquires a FOR SHARE lock on the TenantUser row so concurrent member
   * removal (which locks FOR UPDATE) cannot race with assignment or re-review.
   * Always called BEFORE locking/updating Call (global lock order: TenantUser -> Call).
   */
  private async lockActiveWorkspaceMember(
    tx: Prisma.TransactionClient,
    tenantId: string,
    userId: string,
  ): Promise<LockedTenantUserRow | null> {
    const rows = await tx.$queryRaw<LockedTenantUserRow[]>`
      SELECT tu.id, u."isActive"
      FROM "TenantUser" tu
      JOIN "User" u ON u.id = tu."userId"
      WHERE tu."tenantId" = ${tenantId}
        AND tu."userId" = ${userId}
      FOR SHARE OF tu
    `;
    return rows[0] ?? null;
  }

  async addCallToReview(
    params: AddToReviewParams,
  ): Promise<CallReviewSnapshot> {
    return this.prisma.$transaction(async (tx) => {
      const updated = await tx.call.updateMany({
        where: {
          id: params.callId,
          tenantId: params.tenantId,
          isDeleted: false,
          reviewStatus: null,
        },
        data: {
          reviewStatus: "PENDING",
        },
      });

      if (updated.count === 0) {
        throw new ReviewConflictError("Call is already in the review queue");
      }

      await tx.callReviewEvent.create({
        data: {
          tenantId: params.tenantId,
          callId: params.callId,
          type: "ADDED_TO_QUEUE",
          actorId: params.actorId,
          fromStatus: null,
          toStatus: "PENDING",
          assignedToId: null,
          outcomes: [],
          notes: null,
          source: params.source,
        },
      });

      const snapshot = await tx.call.findFirst({
        where: { id: params.callId, tenantId: params.tenantId, isDeleted: false },
        select: reviewSnapshotSelect,
      });

      if (!snapshot) {
        throw new CallReviewNotFoundError();
      }

      return snapshot;
    });
  }

  async applyAssignmentTransition(
    params: ApplyAssignmentParams,
  ): Promise<CallReviewSnapshot> {
    return this.prisma.$transaction(async (tx) => {
      if (params.nextAssignedToId !== null) {
        const member = await this.lockActiveWorkspaceMember(
          tx,
          params.tenantId,
          params.nextAssignedToId,
        );
        if (!member || !member.isActive) {
          throw new InvalidAssigneeError();
        }
      }

      const now = new Date();
      const updated = await tx.call.updateMany({
        where: {
          id: params.callId,
          tenantId: params.tenantId,
          isDeleted: false,
          reviewStatus: params.expectedStatus,
          assignedToId: params.expectedAssignedToId,
        },
        data: {
          reviewStatus: params.toStatus,
          assignedToId: params.nextAssignedToId,
          assignedById: params.nextAssignedToId ? params.actorId : null,
          assignedAt: params.nextAssignedToId ? now : null,
        },
      });

      if (updated.count === 0) {
        throw new ReviewConflictError();
      }

      await tx.callReviewEvent.create({
        data: {
          tenantId: params.tenantId,
          callId: params.callId,
          type: params.eventType,
          actorId: params.actorId,
          fromStatus: params.expectedStatus,
          toStatus: params.toStatus,
          assignedToId:
            params.eventType === "UNASSIGNED"
              ? params.expectedAssignedToId
              : params.nextAssignedToId,
          outcomes: [],
          notes: null,
          source: params.source,
        },
      });

      const snapshot = await tx.call.findFirst({
        where: { id: params.callId, tenantId: params.tenantId, isDeleted: false },
        select: reviewSnapshotSelect,
      });

      if (!snapshot) {
        throw new CallReviewNotFoundError();
      }

      return snapshot;
    });
  }

  async applyReviewTransition(
    params: ApplyReviewParams,
  ): Promise<CallReviewSnapshot> {
    return this.prisma.$transaction(async (tx) => {
      const now = new Date();
      const updated = await tx.call.updateMany({
        where: {
          id: params.callId,
          tenantId: params.tenantId,
          isDeleted: false,
          reviewStatus: params.expectedStatus,
          assignedToId: params.expectedAssignedToId,
        },
        data: {
          reviewStatus: "REVIEWED",
          reviewedById: params.actorId,
          reviewedAt: now,
          reviewOutcomes: params.outcomes,
          reviewNotes: params.notes,
        },
      });

      if (updated.count === 0) {
        throw new ReviewConflictError();
      }

      await tx.callReviewEvent.create({
        data: {
          tenantId: params.tenantId,
          callId: params.callId,
          type: "REVIEWED",
          actorId: params.actorId,
          fromStatus: params.expectedStatus,
          toStatus: "REVIEWED",
          assignedToId: params.expectedAssignedToId,
          outcomes: params.outcomes,
          notes: params.notes,
          source: params.source,
        },
      });

      const snapshot = await tx.call.findFirst({
        where: { id: params.callId, tenantId: params.tenantId, isDeleted: false },
        select: reviewSnapshotSelect,
      });

      if (!snapshot) {
        throw new CallReviewNotFoundError();
      }

      return snapshot;
    });
  }

  async applyReReviewTransition(
    params: ApplyReReviewParams,
  ): Promise<CallReviewSnapshot> {
    return this.prisma.$transaction(async (tx) => {
      let shouldClearAssignee = false;

      if (params.expectedAssignedToId !== null) {
        const member = await this.lockActiveWorkspaceMember(
          tx,
          params.tenantId,
          params.expectedAssignedToId,
        );
        shouldClearAssignee = !member || !member.isActive;
      }

      const updated = await tx.call.updateMany({
        where: {
          id: params.callId,
          tenantId: params.tenantId,
          isDeleted: false,
          reviewStatus: "REVIEWED",
          assignedToId: params.expectedAssignedToId,
        },
        data: {
          reviewStatus: "RE_REVIEW",
          ...(shouldClearAssignee
            ? {
                assignedToId: null,
                assignedById: null,
                assignedAt: null,
              }
            : {}),
        },
      });

      if (updated.count === 0) {
        throw new ReviewConflictError();
      }

      await tx.callReviewEvent.create({
        data: {
          tenantId: params.tenantId,
          callId: params.callId,
          type: "RE_REVIEW_REQUESTED",
          actorId: params.actorId,
          fromStatus: "REVIEWED",
          toStatus: "RE_REVIEW",
          assignedToId: shouldClearAssignee ? null : params.expectedAssignedToId,
          outcomes: [],
          notes: params.notes,
          source: params.source,
        },
      });

      if (shouldClearAssignee && params.expectedAssignedToId !== null) {
        await tx.callReviewEvent.create({
          data: {
            tenantId: params.tenantId,
            callId: params.callId,
            type: "UNASSIGNED",
            actorId: null,
            fromStatus: "RE_REVIEW",
            toStatus: "RE_REVIEW",
            assignedToId: params.expectedAssignedToId,
            outcomes: [],
            notes: "Previous assignee is no longer an active workspace member",
            source: "SYSTEM",
          },
        });
      }

      const snapshot = await tx.call.findFirst({
        where: { id: params.callId, tenantId: params.tenantId, isDeleted: false },
        select: reviewSnapshotSelect,
      });

      if (!snapshot) {
        throw new CallReviewNotFoundError();
      }

      return snapshot;
    });
  }

  async listReviewEvents(
    tenantId: string,
    callId: string,
  ): Promise<CallReviewEventRecord[]> {
    return this.prisma.callReviewEvent.findMany({
      where: { tenantId, callId },
      orderBy: [{ createdAt: "desc" }, { id: "desc" }],
      select: {
        id: true,
        tenantId: true,
        callId: true,
        type: true,
        actorId: true,
        fromStatus: true,
        toStatus: true,
        assignedToId: true,
        outcomes: true,
        notes: true,
        source: true,
        createdAt: true,
        actor: { select: reviewUserSelect },
        assignedTo: { select: reviewUserSelect },
      },
    });
  }

  async getCampaignReviewCounts(
    tenantId: string,
    campaignId: string,
    currentUserId: string,
    batchId?: string,
  ): Promise<CampaignReviewCounts> {
    const baseWhere: Prisma.CallWhereInput = {
      tenantId,
      campaignId,
      isDeleted: false,
      ...(batchId ? { batchId } : {}),
    };

    const [
      grouped,
      unassignedReReview,
      assignedToMe,
      notInReview,
    ] = await Promise.all([
      this.prisma.call.groupBy({
        by: ["reviewStatus"],
        where: {
          ...baseWhere,
          reviewStatus: { not: null },
        },
        _count: { _all: true },
      }),
      this.prisma.call.count({
        where: {
          ...baseWhere,
          reviewStatus: "RE_REVIEW",
          assignedToId: null,
        },
      }),
      this.prisma.call.count({
        where: {
          ...baseWhere,
          assignedToId: currentUserId,
          reviewStatus: { in: ["ASSIGNED", "RE_REVIEW"] },
        },
      }),
      this.prisma.call.count({
        where: {
          ...baseWhere,
          reviewStatus: null,
        },
      }),
    ]);

    const statusCounts = new Map<ReviewStatus, number>();
    let totalReviewable = 0;

    for (const row of grouped) {
      if (row.reviewStatus) {
        statusCounts.set(row.reviewStatus, row._count._all);
        totalReviewable += row._count._all;
      }
    }

    const pending = statusCounts.get("PENDING") ?? 0;
    const assigned = statusCounts.get("ASSIGNED") ?? 0;
    const reviewed = statusCounts.get("REVIEWED") ?? 0;
    const reReview = statusCounts.get("RE_REVIEW") ?? 0;

    return {
      totalReviewable,
      reviewed,
      pending,
      pendingQueue: pending + unassignedReReview,
      assigned,
      assignedToMe,
      reReview,
      notInReview,
    };
  }
}
