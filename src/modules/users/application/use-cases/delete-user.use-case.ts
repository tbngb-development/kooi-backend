import { type UserRepository } from "../interfaces/user-repository.interface";
import { SelfDeletionError } from "../../domain/errors/user.errors";
import { type TenantRole } from "@prisma/client";

export class DeleteUserUseCase {
  constructor(private readonly userRepo: UserRepository) {}

  async execute(
    tenantId: string,
    activeUserId: string,
    targetUserId: string,
    actorRole?: TenantRole,
  ): Promise<void> {
    if (activeUserId === targetUserId) {
      throw new SelfDeletionError();
    }

    // Membership lookup, role hierarchy, last-owner check, open-call
    // unassignment, SYSTEM event creation, and membership deletion all run
    // inside one locked transaction in the repository.
    await this.userRepo.delete(tenantId, targetUserId, actorRole);
  }
}
