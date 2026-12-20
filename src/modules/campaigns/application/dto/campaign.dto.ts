// modules/campaigns/application/dto/campaign.dto.ts

import { type CampaignListItem } from "../interfaces/campaign-repository.interface";
import type { CallingWindowTiming } from "../../../../shared/utils/calling-window";

export interface CampaignImageFile {
  buffer: Buffer;
  originalName: string;
  mimeType: string;
  size: number;
}

export interface CreateCampaignInput {
  name: string;
  description?: string;
  assistantId?: string;
  sarvamAgentId?: string;
  startTimestamp?: string | Date;
  endTimestamp?: string | Date;
  allowedSchedule?: {
    allowed_start_time: string;
    allowed_end_time: string;
    allowed_days: string[];
    timezone?: string;
  };
  variables?: Record<string, string>;
  defaultRetryConfig?: Record<string, unknown>;
}

export interface UpdateDraftCampaignInput {
  name?: string;
  description?: string | null;
  platformAgentId?: string;
  assistantId?: string;
  sarvamAgentId?: string;
  startTimestamp?: string | Date | null;
  endTimestamp?: string | Date | null;
  allowedSchedule?: {
    allowed_start_time: string;
    allowed_end_time: string;
    allowed_days: string[];
    timezone?: string;
  } | null;
  variables?: Record<string, string>;
  defaultRetryConfig?: Record<string, unknown> | null;
}

export interface ExtractVariablesInput {
  assistantId: string;
  filePath: string;
  originalFileName: string;
}

export interface ExtractVariablesOutput {
  variables: Record<string, string | null>;
  confidence: number;
  warnings: string[];
  pdfMeta: {
    fileName: string;
    pageCount: number;
    textLength: number;
    truncated: boolean;
  };
}

export interface ParseLeadsInput {
  tenantId: string;
  campaignId: string;
  fileBuffer: Buffer;
  fileName: string;
}

export interface ParseLeadsOutput {
  total: number;
  valid: number;
  invalid: number;
  nonIndian: number;
  nonIndianNumbers: string[];
  inFileDuplicates: number;
  inFileDuplicateNumbers: string[];
  dbDuplicates: number;
  dbDuplicateNumbers: string[];
  readyToImport: number;
  detectedHeaders: {
    contact_number: boolean;
    customer_name: boolean;
    rawHeaders?: string[];
  };
  estimation: {
    estimatedCostMinPaisa: number;
    estimatedCostMaxPaisa: number;
    currentBalancePaisa: number;
    perMinuteRatePaisa: number;
    assumptions: {
      historicalAnswerRate: number;
      retryCount: number;
      durationMinSec: number;
      durationMaxSec: number;
    };
  };
  trialUsage?: {
    isTrial: boolean;
    contactsUsed: number;
    contactLimit: number | null;
    remaining: number | null;
  };
  timing: CallingWindowTiming;
}

// ── Campaign List ──────────────────────────────────────────────────────────

export interface ListCampaignsFilters {
  search?: string;
  status?: string;
  dateFrom?: string;
  dateTo?: string;
  sortBy?: "createdAt" | "totalLeads";
  sortOrder?: "asc" | "desc";
  page?: number;
  limit?: number;
  isDeleted?: boolean;
}

export interface CampaignListOverview {
  totalCampaigns: number;
  totalLeads: number;
  totalCalls: number;
  runningCampaigns: number;
}

export interface PaginatedCampaignsResult {
  overview: CampaignListOverview;
  items: CampaignListItem[];
  pagination: {
    total: number;
    page: number;
    limit: number;
    pages: number;
  };
}

export interface CampaignDetailOverview {
  totalLeads: number;
  totalLead?: number;
  totalCalls: number;
  completedCalls: number;
  failedCalls: number;
  noAnswerCalls: number;
  busyCalls: number;
  stoppedCalls: number;
  scheduledCalls: number;
  totalCostPaisa: number;
  totalCost?: number;
  totalPlatformCostPaisa?: number;
  avgCostPaisa: number;
  avgCost?: number;
  avgPlatformCostPaisa?: number;
  totalDurationSec: number;
  totalDuration?: number;
  avgDurationSec: number;
  avgDuration?: number;
}

export interface CallListOverview {
  totalCalls: number;
  completedCalls: number;
  failedCalls: number;
  scheduledCalls: number;
  busyCalls: number;
  noAnswerCalls: number;
  avgDurationSec: number;
  totalCostPaisa: number;
}

export interface ExtractionOverviewInput {
  tenantId: string;
  campaignId: string;
  batchId?: string;
}

export interface ExtractionOverviewDisposition {
  dispositionId: string;
  dispositionSlug: string;
  dispositionName: string;
  categoryName: string;
  values: Array<{
    value: string;
    count: number;
    percentage: number;
    sortOrder?: number;
  }>;
  totalCount: number;
}

export interface ExtractionOverviewResult {
  campaignId: string;
  totalCalls: number;
  dispositions: ExtractionOverviewDisposition[];
}

export interface ExtractionInsightInput {
  tenantId: string;
  campaignId: string;
  batchId?: string;
  topN?: number;
}

export interface ExtractionInsightValue {
  value: string;
  displayValue: string;
  count: number;
  percentage: number;
}

export interface ExtractionInsightDisposition {
  dispositionId: string;
  dispositionSlug: string;
  dispositionName: string;
  categoryName: string;
  uniqueValues: number;
  totalCount: number;
  topValues: ExtractionInsightValue[];
}

export interface ExtractionInsightResult {
  campaignId: string;
  totalCalls: number;
  insights: ExtractionInsightDisposition[];
}

// ── Call Metrics ─────────────────────────────────────────────────────────────

export interface CampaignCallMetricsInput {
  tenantId: string;
  campaignId: string;
  batchId?: string;
}

export interface CampaignCallMetricValue {
  value: string;
  count: number;
  percentage: number;
}

export interface CampaignCallMetricItem {
  classifierDispositionId: string;
  classifierSlug: string;
  classifierName: string;
  questionType: string;
  totalCount: number;
  values: CampaignCallMetricValue[];
}

export interface CampaignCallMetricsResult {
  campaignId: string;
  totalCalls: number;
  metrics: CampaignCallMetricItem[];
}

// ── Goal Metrics ─────────────────────────────────────────────────────────────

export interface CampaignGoalMetricsInput {
  tenantId: string;
  campaignId: string;
  batchId?: string;
}

export interface CampaignGoalMetricItem {
  goalId: string;
  displayName: string;
  outputVariableName: string;
  expectedValue: string;
  reachedCalls: number;
  totalCalls: number;
  achievementRate: number;
}

export interface CampaignGoalMetricsResult {
  campaignId: string;
  batchId?: string | null;
  totalCalls: number;
  completedCalls: number;
  anyGoalPassedCalls: number;
  overallGoalRate: number;
  goals: CampaignGoalMetricItem[];
}
