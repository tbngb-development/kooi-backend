import { type CallStatus, type VoiceProvider } from "@prisma/client";
import { type LeadEntityData } from "../../domain/entities/lead.entity";

export interface ListLeadsFilters {
  campaignId?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  search?: string;
  sortBy?: string;
  sortOrder?: "asc" | "desc";
  page?: number;
  limit?: number;
  isDeleted?: boolean;
}

export interface PaginatedLeadsResult {
  leads: Array<
    LeadEntityData & {
      campaign: {
        id: string;
        name: string;
      } | null;
    }
  >;
  pagination: {
    total: number;
    page: number;
    limit: number;
    pages: number;
  };
}

export interface DetailedLeadResult extends LeadEntityData {
  campaign: {
    id: string;
    name: string;
    description: string | null;
    status: string;
  } | null;
  assistant?: {
    id: string;
    name: string;
  } | null;
  batch?: {
    id: string;
    fileName: string | null;
    status: string;
  } | null;
  calls: Array<{
    id: string;
    provider: VoiceProvider | null;
    bolnaCallId: string | null;
    sarvamAttemptId: string | null;
    status: CallStatus;
    duration: number | null;
    cost: number | null;
    recording: string | null;
    transcript: string | null;
    summary: string | null;
    callHistory: unknown | null;
    startedAt: Date | null;
    endedAt: Date | null;
    createdAt: Date;
    callAnalysis: {
      id: string;
    } | null;
  }>;
}

export interface LeadStatsResult {
  total: number;
  pending: number;
  calling: number;
  called: number;
  failed: number;
  noAnswer: number;
  doNotCall?: number;
}

export interface InboundLeadResult {
  id: string;
  name: string | null;
}

export interface LeadRepository {
  list(
    tenantId: string,
    filters: ListLeadsFilters,
  ): Promise<PaginatedLeadsResult>;

  findById(tenantId: string, id: string): Promise<DetailedLeadResult | null>;

  getStats(tenantId: string, campaignId?: string): Promise<LeadStatsResult>;
  softDelete(leadId: string): Promise<void>;
  restore(leadId: string): Promise<void>;

  updateDnc(
    tenantId: string,
    leadId: string,
    data: { doNotCall: boolean; reason: string; adminUserId: string },
  ): Promise<DetailedLeadResult>;

  /** Exact E.164 phone match within a tenant */
  findByTenantAndPhone(
    tenantId: string,
    phone: string,
  ): Promise<InboundLeadResult | null>;

  /** Create a new inbound lead (no campaign/batch) */
  createInboundLead(data: {
    phone: string;
    tenantId: string;
    assistantId: string;
  }): Promise<InboundLeadResult>;

  /** Update lead status */
  updateStatus(id: string, status: string): Promise<void>;

  /** Create a quick-dial outbound lead */
  createQuickDialLead(data: {
    phone: string;
    name: string | null;
    tenantId: string;
    assistantId: string;
  }): Promise<{ id: string }>;
}
