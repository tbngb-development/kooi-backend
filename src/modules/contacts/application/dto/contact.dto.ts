export interface ListContactsInput {
  tenantId: string;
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

export interface GetContactTimelineInput {
  tenantId: string;
  contactId: string;
  includeArchived?: boolean;
  source?: string;
  sortOrder?: "asc" | "desc";
  page?: number;
  limit?: number;
}

export interface GetContactStatsInput {
  tenantId: string;
  campaignId?: string;
}

export interface CreateContactInput {
  tenantId: string;
  phone: string;
  name?: string | null;
  doNotCall?: boolean;
  createdByUserId?: string;
}

export interface ToggleContactDncInput {
  tenantId: string;
  contactId: string;
  doNotCall: boolean;
  reason?: string;
  updatedByUserId: string;
}

export interface UpdateContactNameInput {
  tenantId: string;
  contactId: string;
  name: string | null;
}
