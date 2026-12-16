import type {
  BatchStatus,
  CallSource,
  CallStatus,
  CallType,
  CampaignStatus,
  LeadSource,
  LeadStatus,
  LeadStopReason,
  LeadType,
  VoiceProvider,
} from "@prisma/client";
import type { ContactEntityData } from "../../domain/entities/contact.entity";

export interface ListContactsFilters {
  campaignId?: string;
  source?: string;
  status?: string;
  search?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: "updatedAt" | "createdAt" | "name" | "leadsCount";
  sortOrder?: "asc" | "desc";
  page?: number;
  limit?: number;
}

export interface ContactLatestLeadSummary {
  id: string;
  status: LeadStatus;
  source: LeadSource;
  type: LeadType;
  campaignId: string | null;
  campaignName: string | null;
  createdAt: Date;
}

export interface ContactCardItem extends ContactEntityData {
  activeLeadsCount: number;
  campaignsCount: number;
  totalCallsCount: number;
  lastCallAt: Date | null;
  latestLead: ContactLatestLeadSummary | null;
}

export interface PaginatedContactsResult {
  contacts: ContactCardItem[];
  pagination: {
    total: number;
    page: number;
    limit: number;
    pages: number;
  };
}

export interface ContactTimelineCallItem {
  id: string;
  provider: VoiceProvider | null;
  type: CallType;
  source: CallSource;
  status: CallStatus;
  duration: number | null;
  billableSeconds: number | null;
  goalPassed: boolean;
  summary: string | null;
  recording: string | null;
  startedAt: Date | null;
  endedAt: Date | null;
  createdAt: Date;
}

export interface ContactTimelineEntry {
  id: string;
  name: string | null;
  phone: string;
  status: LeadStatus;
  stoppedReason: LeadStopReason | null;
  type: LeadType;
  source: LeadSource;
  isDeleted: boolean;
  deletedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  campaign: {
    id: string;
    name: string;
    status: CampaignStatus;
  } | null;
  batch: {
    id: string;
    name: string | null;
    fileName: string | null;
    status: BatchStatus;
    createdAt: Date;
  } | null;
  assistant: {
    id: string;
    name: string;
  } | null;
  calls: ContactTimelineCallItem[];
}

export interface ContactTimelineOptions {
  includeArchived?: boolean;
  source?: string;
  sortOrder?: "asc" | "desc";
  page?: number;
  limit?: number;
}

export interface ContactTimelinePagination {
  total: number;
  page: number;
  limit: number;
  pages: number;
  hasMore: boolean;
}

export interface ContactDrawerResult {
  contact: ContactEntityData & {
    stats: {
      activeLeads: number;
      totalCalls: number;
      completedCalls: number;
      goalPassedCalls: number;
      doNotCall: boolean;
    };
  };
  timeline: ContactTimelineEntry[];
  timelinePagination: ContactTimelinePagination;
}

export interface ContactStatsResult {
  totalContacts: number;
  contactsWithActiveLeads: number;
  contactsWithCalls: number;
  doNotCallContacts: number;
}

export interface CreateContactRecordData {
  tenantId: string;
  phone: string;
  name: string | null;
  doNotCall: boolean;
  dncReason: string | null;
  dncUpdatedAt: Date | null;
  dncUpdatedBy: string | null;
}

export interface UpdateContactDncData {
  doNotCall: boolean;
  reason: string | null;
  updatedByUserId: string;
}

export interface ContactRepository {
  list(
    tenantId: string,
    filters: ListContactsFilters,
  ): Promise<PaginatedContactsResult>;

  findByIdWithTimeline(
    tenantId: string,
    contactId: string,
    options?: ContactTimelineOptions,
  ): Promise<ContactDrawerResult | null>;

  getStats(
    tenantId: string,
    campaignId?: string,
  ): Promise<ContactStatsResult>;

  create(data: CreateContactRecordData): Promise<ContactCardItem>;

  updateDnc(
    tenantId: string,
    contactId: string,
    data: UpdateContactDncData,
  ): Promise<ContactDrawerResult | null>;

  updateName(
    tenantId: string,
    contactId: string,
    name: string | null,
  ): Promise<ContactDrawerResult | null>;
}
