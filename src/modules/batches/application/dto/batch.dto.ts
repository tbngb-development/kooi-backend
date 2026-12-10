import type { VoiceProvider } from "@prisma/client";
import type { RetryConfig } from "../../../../shared/types/bolna.types";
import type { SarvamCampaignRetryOverride } from "../../../sarvam-agents/domain/types/sarvam-agent.types";
import { type LeadBatchEntityData } from "../../domain/entities/lead-batch.entity";

export type BatchRetryConfig = RetryConfig | SarvamCampaignRetryOverride;

export interface CreateBatchData {
  name?: string | null;
  campaignId: string;
  tenantId: string;
  provider?: VoiceProvider | null;
  sarvamCohortId?: string | null;
  fileName: string;
  totalLeads?: number;
  retryConfig?: BatchRetryConfig;
  termsAccepted: boolean;
  termsAcceptedAt: Date;
  termsVersion: string;
}

export interface CreateBatchInput {
  name?: string | null;
  tenantId: string;
  campaignId: string;
  fileBuffer: Buffer;
  fileName: string;
  retryConfig?: BatchRetryConfig;
  scheduledAt?: string;
  runImmediately?: boolean;
  termsAccepted: boolean;
  termsVersion: string;
}

export interface CreateBatchOutput {
  batch: Record<string, unknown>;
  stats: {
    totalRows: number;
    validIndian: number;
    filteredNonIndian: number;
    imported: number;
  };
  message?: string;
}

export interface CreateLeadData {
  name: string | null;
  phone: string;
  email?: string;
  company?: string;
  tenantId: string;
  campaignId: string;
  batchId: string;
  metadata: Record<string, unknown>;
}

export interface BatchStatsResult {
  batch: LeadBatchEntityData;
  leads: Array<{ status: string; _count: number }>;
  calls: Array<{ status: string; _count: number }>;
  totalCost: number;
}

export interface BatchFinancialMetrics {
  totalCalls: number;
  totalCostPaisa: number;
  avgCostPaisa: number;
  totalDurationSec: number;
  avgDurationSec: number;
  executionDurationSec: number | null;
}

export interface BatchDetailDTO extends LeadBatchEntityData {
  campaign?: {
    id: string;
    name: string;
  } | null;
  leadCountsByStatus: Record<string, number>;
  callCountsByStatus: Record<string, number>;
  metrics: BatchFinancialMetrics;
  _count?: {
    leads: number;
    calls: number;
  };
}

export interface ScheduleBatchInput {
  tenantId: string;
  campaignId: string;
  batchId: string;
  scheduledAt: string;
}

export interface ResumeBatchOutput {
  originalBatchId: string;
  newBatch: Record<string, unknown>;
  remainingLeads: number;
  message: string;
}

export interface UpdateBatchNameInput {
  tenantId: string;
  campaignId: string;
  batchId: string;
  name: string;
}

// ── Manual Batch Entry ─────────────────────────────────────────────────────

export interface ManualLeadInput {
  contact_number: string;
  customer_name?: string;
}

export interface CreateManualBatchInput {
  name?: string | null;
  tenantId: string;
  campaignId: string;
  leads: ManualLeadInput[];
  retryConfig?: BatchRetryConfig;
  scheduledAt?: string;
  runImmediately?: boolean;
  termsAccepted: boolean;
  termsVersion: string;
}
