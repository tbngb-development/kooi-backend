// modules/calls/application/use-cases/list-calls.use-case.ts

import {
  type CallRepository,
  type PaginatedCallsResult,
} from "../interfaces/call-repository.interface";
import { type ListCallsInput } from "../dto/call.dto";

export class ListCallsUseCase {
  constructor(private readonly callRepo: CallRepository) {}

  async execute(input: ListCallsInput): Promise<PaginatedCallsResult> {
    return this.callRepo.list(input.tenantId, {
      provider: input.provider,
      campaignId: input.campaignId,
      batchId: input.batchId,
      agentId: input.agentId,
      leadId: input.leadId,
      status: input.status,
      type: input.type,
      source: input.source,
      agentNumber: input.agentNumber,
      search: input.search,
      dateFrom: input.dateFrom,
      dateTo: input.dateTo,
      sortBy: input.sortBy,
      sortOrder: input.sortOrder,
      page: input.page,
      limit: input.limit,
      durationCondition: input.durationCondition,
      durationSeconds: input.durationSeconds,
      dynamicFilters: input.dynamicFilters,
      isDeleted: input.isDeleted,
      goalId: input.goalId,
      goalPassed: input.goalPassed,
      reviewStatus: input.reviewStatus,
      assignedToId: input.assignedToId,
      reviewOutcome: input.reviewOutcome,
      includeUnassignedReReview: input.includeUnassignedReReview,
      actorUserId: input.actorUserId,
    });
  }
}
