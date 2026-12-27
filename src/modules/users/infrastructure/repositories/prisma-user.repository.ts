import { type PrismaClient, type ReviewStatus, type TenantRole } from "@prisma/client";
import defaultPrisma from "../../../../shared/config/database/prisma";
import {
  type ListUsersOptions,
  type UpdateUserData,
  type UserRepository,
} from "../../application/interfaces/user-repository.interface";
import { type TenantMemberData } from "../../domain/entities/tenant-member.entity";
import {
  InsufficientRoleHierarchyError,
  LastOwnerCannotBeRemovedError,
  UserNotFoundError,
} from "../../domain/errors/user.errors";

const EVENT_INSERT_CHUNK_SIZE = 5000;
const MEMBER_REMOVAL_TX_TIMEOUT_MS = 15_000;

interface LockedMembershipRow {
  id: string;
  userId: string;
  role: TenantRole;
}

interface ReturnedCallIdRow {
  id: string;
}

export class PrismaUserRepository implements UserRepository {
  constructor(private readonly prisma: PrismaClient = defaultPrisma) {}

  async list(
    tenantId: string,
    options?: ListUsersOptions,
  ): Promise<TenantMemberData[]> {
    const memberships = await this.prisma.tenantUser.findMany({
      where: {
        tenantId,
        ...(options?.activeOnly ? { user: { isActive: true } } : {}),
      },
      include: { user: true },
      orderBy: { createdAt: "desc" },
    });

    return memberships.map((m) => ({
      id: m.userId,
      email: m.user.email,
      name: m.user.name,
      role: m.role as TenantRole,
      createdAt: m.createdAt,
    }));
  }

  async findById(
    tenantId: string,
    userId: string,
  ): Promise<TenantMemberData | null> {
    const membership = await this.prisma.tenantUser.findFirst({
      where: { tenantId, userId },
      include: { user: true },
    });

    if (!membership) return null;

    return {
      id: membership.userId,
      email: membership.user.email,
      name: membership.user.name,
      role: membership.role as TenantRole,
      createdAt: membership.createdAt,
    };
  }

  async update(
    tenantId: string,
    userId: string,
    data: UpdateUserData,
  ): Promise<TenantMemberData> {
    const result = await this.prisma.$transaction(async (tx) => {
      if (data.name) {
        await tx.user.update({
          where: { id: userId },
          data: { name: data.name },
        });
      }

      const membership = await tx.tenantUser.update({
        where: { userId_tenantId: { userId, tenantId } },
        data: {
          ...(data.role && { role: data.role }),
        },
        include: { user: true },
      });

      return membership;
    });

    return {
      id: result.userId,
      email: result.user.email,
      name: result.user.name,
      role: result.role as TenantRole,
      createdAt: result.createdAt,
    };
  }

  async delete(
    tenantId: string,
    userId: string,
    actorRole?: TenantRole,
  ): Promise<void> {
    await this.prisma.$transaction(
      async (tx) => {
        // 1. Lock all OWNER memberships plus the target membership in fixed
        // ascending id order (global lock order: TenantUser -> Call). Prevents
        // deadlocks between concurrent owner removals and between removal and
        // call assignment/re-review.
        const lockedRows = await tx.$queryRaw<LockedMembershipRow[]>`
          SELECT id, "userId", role
          FROM "TenantUser"
          WHERE "tenantId" = ${tenantId}
            AND (role = 'OWNER' OR "userId" = ${userId})
          ORDER BY id ASC
          FOR UPDATE
        `;

        const target = lockedRows.find((r) => r.userId === userId);
        if (!target) {
          throw new UserNotFoundError();
        }

        if (actorRole && actorRole !== "OWNER" && target.role === "OWNER") {
          throw new InsufficientRoleHierarchyError();
        }

        if (target.role === "OWNER") {
          const ownerCount = lockedRows.filter((r) => r.role === "OWNER").length;
          if (ownerCount <= 1) {
            throw new LastOwnerCannotBeRemovedError();
          }
        }

        // 2. Set-based unassignment for open calls (ASSIGNED -> PENDING,
        // RE_REVIEW -> RE_REVIEW). REVIEWED calls are untouched.
        const assignedCalls = await tx.$queryRaw<ReturnedCallIdRow[]>`
          UPDATE "Call"
          SET "reviewStatus" = 'PENDING'::"ReviewStatus",
              "assignedToId" = NULL,
              "assignedById" = NULL,
              "assignedAt" = NULL,
              "updatedAt" = NOW()
          WHERE "tenantId" = ${tenantId}
            AND "assignedToId" = ${userId}
            AND "reviewStatus" = 'ASSIGNED'::"ReviewStatus"
            AND "isDeleted" = false
          RETURNING id
        `;

        const reReviewCalls = await tx.$queryRaw<ReturnedCallIdRow[]>`
          UPDATE "Call"
          SET "assignedToId" = NULL,
              "assignedById" = NULL,
              "assignedAt" = NULL,
              "updatedAt" = NOW()
          WHERE "tenantId" = ${tenantId}
            AND "assignedToId" = ${userId}
            AND "reviewStatus" = 'RE_REVIEW'::"ReviewStatus"
            AND "isDeleted" = false
          RETURNING id
        `;

        const events: Array<{
          tenantId: string;
          callId: string;
          type: "UNASSIGNED";
          actorId: null;
          fromStatus: ReviewStatus;
          toStatus: ReviewStatus;
          assignedToId: string;
          outcomes: [];
          notes: string;
          source: "SYSTEM";
        }> = [
          ...assignedCalls.map((row) => ({
            tenantId,
            callId: row.id,
            type: "UNASSIGNED" as const,
            actorId: null,
            fromStatus: "ASSIGNED" as ReviewStatus,
            toStatus: "PENDING" as ReviewStatus,
            assignedToId: userId,
            outcomes: [] as [],
            notes: "Assignee removed from workspace",
            source: "SYSTEM" as const,
          })),
          ...reReviewCalls.map((row) => ({
            tenantId,
            callId: row.id,
            type: "UNASSIGNED" as const,
            actorId: null,
            fromStatus: "RE_REVIEW" as ReviewStatus,
            toStatus: "RE_REVIEW" as ReviewStatus,
            assignedToId: userId,
            outcomes: [] as [],
            notes: "Assignee removed from workspace",
            source: "SYSTEM" as const,
          })),
        ];

        for (let i = 0; i < events.length; i += EVENT_INSERT_CHUNK_SIZE) {
          await tx.callReviewEvent.createMany({
            data: events.slice(i, i + EVENT_INSERT_CHUNK_SIZE),
          });
        }

        // 3. Delete membership inside the same transaction.
        await tx.tenantUser.delete({
          where: { userId_tenantId: { userId, tenantId } },
        });
      },
      { timeout: MEMBER_REMOVAL_TX_TIMEOUT_MS },
    );
  }

  async countOwners(tenantId: string): Promise<number> {
    return this.prisma.tenantUser.count({
      where: {
        tenantId,
        role: "OWNER",
      },
    });
  }
}
