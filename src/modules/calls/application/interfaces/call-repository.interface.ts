import type { VoiceProvider } from "@prisma/client";
import { type CallEntityData, type CallGoalResultItem } from "../../domain/entities/call.entity";
import type {
  AvailableFiltersResponse,
  DynamicFilterMap,
} from "../../../../shared/types/bolna.types";
import type { CallListOverview } from "../../../campaigns/application/dto/campaign.dto";

export interface ListCallsFilters {
  provider?: VoiceProvider;
  campaignId?: string;
  batchId?: string;
  agentId?: string;
  leadId?: string;
  status?: string;
  type?: "OUTBOUND" | "INBOUND";
  source?: "CAMPAIGN" | "INBOUND" | "QUICK_DIAL";
  agentNumber?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  page?: number;
  limit?: number;
  durationCondition?: "gt" | "lt";
  durationSeconds?: number;
  dynamicFilters?: DynamicFilterMap;
  isDeleted?: boolean;
  goalId?: string;
  goalPassed?: boolean;
  reviewStatus?: string;
  assignedToId?: string;
  reviewOutcome?: string;
  includeUnassignedReReview?: boolean;
  actorUserId?: string;
}

/** Slim call shape used by the contact-list CSV export. */
export interface CallExportRecord {
  status: string;
  startedAt: Date | null;
  createdAt: Date;
  lead: { id: string; name: string | null; phone: string } | null;
}

export interface PaginatedCallsResult {
  overview: CallListOverview;
  calls: Array<
    CallEntityData & {
      lead: {
        id: string;
        name: string | null;
        phone: string;
        contactId: string | null;
      } | null;
      campaign: {
        id: string;
        name: string;
      } | null;
      agent: {
        id: string;
        name: string;
      } | null;
      batch?: {
        id: string;
        name: string | null;
        fileName?: string | null;
      } | null;
      extractionOverview: {
        dispositionSlug: string;
        objectiveValue: string;
        dispositionName: string;
        categoryName: string;
        confidence: number | null;
      }[];
      extractionInsights: {
        dispositionSlug: string;
        dispositionName: string;
        categoryName: string;
        confidence: number | null;
        subjectiveValue: string;
        normalizedValue: string;
      }[];
    }
  >;
  pagination: {
    total: number;
    page: number;
    limit: number;
    pages: number;
  };
}

export interface DetailedCallResult extends CallEntityData {
  lead: {
    id: string;
    name: string | null;
    phone: string;
    email: string | null;
    company: string | null;
  } | null;
  campaign: {
    id: string;
    name: string;
    description: string | null;
  } | null;
  agent: {
    id: string;
    name: string;
  } | null;
  batch?: {
    id: string;
    name: string | null;
    fileName?: string | null;
  } | null;
  callAnalysis: {
    id: string;
    dynamicExtractions: string | null;
    extractionResult: string | null;
    outputVariables?: unknown;
  } | null;
  goalResults?: CallGoalResultItem[];
}

export interface CallTranscriptResult {
  transcript: string | null;
  transcriptMessages: unknown | null;
  summary: string | null;
  duration: number | null;
  recording: string | null;
  callAnalysis: {
    id: string;
  } | null;
}

export interface CallStatsFilters {
  provider?: VoiceProvider;
  campaignId?: string;
  batchId?: string;
  leadId?: string;
}

export interface CallStatsResult {
  total: number;
  completed: number;
  failed: number;
  noAnswer: number;
  busy: number;
  avgDuration: number;
}

export interface CallCenterStatsResult {
  todayInboundCalls: number;
  todayInboundCompleted: number;
  todayOutboundCalls: number;
  todayOutboundCompleted: number;
  todayAvgDurationSec: number;
  todayTotalCostPaisa: number;
  activeCallsCount: number;
}

export interface CallRepository {
  list(
    tenantId: string,
    filters: ListCallsFilters,
  ): Promise<PaginatedCallsResult>;

  /** Unpaginated, tenant-scoped fetch using the same filters as `list`. */
  findAllForExport(
    tenantId: string,
    filters: ListCallsFilters,
    limit: number,
  ): Promise<CallExportRecord[]>;

  findById(tenantId: string, id: string): Promise<DetailedCallResult | null>;

  findTranscriptById(
    tenantId: string,
    id: string,
  ): Promise<CallTranscriptResult | null>;

  getStats(
    tenantId: string,
    filters: CallStatsFilters,
  ): Promise<CallStatsResult>;

  getCallCenterStats(tenantId: string): Promise<CallCenterStatsResult>;

  getTenantCallOverview(
    tenantId: string,
    campaignId?: string,
    batchId?: string,
  ): Promise<CallListOverview>;

  getAvailableFilters(
    tenantId: string,
    campaignId: string,
  ): Promise<AvailableFiltersResponse>;

  /** Create a quick-dial outbound call record */
  createQuickDialCallRecord(data: {
    bolnaCallId: string;
    tenantId: string;
    assistantId: string;
    leadId: string;
    agentNumber: string | null;
    provider?: VoiceProvider;
  }): Promise<{ id: string }>;

  createInboundCallRecord(data: {
    bolnaCallId: string;
    tenantId: string;
    assistantId: string;
    leadId: string;
    provider?: VoiceProvider;
  }): Promise<void>;

  softDelete(callId: string): Promise<void>;

  restore(callId: string): Promise<void>;
}
