import {
  type CallStatus,
  type LeadStatus,
  type BatchStatus,
  type CampaignStatus,
  type LeadStopReason,
  type CallType,
  type CallSource,
  type VoiceProvider,
} from "@prisma/client";
import type { CallHistoryItem, RetryConfig } from "../../../../shared/types/bolna.types";

export interface ResolvedCallContext {
  id: string;
  provider: VoiceProvider;
  bolnaCallId: string | null;
  sarvamAttemptId?: string | null;
  sarvamInteractionId?: string | null;
  sarvamUserIdentifier?: string | null;
  tenantId: string;
  campaignId: string | null;
  assistantId?: string | null;
  leadId: string;
  batchId: string | null;
  type?: CallType;
  source?: CallSource;
  status: CallStatus;
  agentNumber?: string | null;
  duration: number | null;
  cost: number | null;
  recording: string | null;
  transcript: string | null;
  summary: string | null;
  callHistory: CallHistoryItem[];
  endedAt?: Date | null;
  updatedAt: Date;
  retryConfig?: RetryConfig | null;
  campaignDefaultRetryConfig?: RetryConfig | null;
}

export interface CallCostSnapshotData {
  platformCost: number;
  billableSeconds: number;
  planVersionId: string;
  appliedRate: number;
  appliedMinSec: number;
  appliedIncrementSec: number;
  chargedAmount: number;
}

/** Dispositions assigned to the platform agent behind a call's campaign */
export interface AgentDispositionMap {
  platformAgentId: string | null;
  dispositions: {
    id: string;
    name: string;
    displayName: string;
    slug: string;
    isObjective: boolean;
    isSubjective: boolean;
    objectiveOptions?: Array<{
      value: string;
      condition: string;
      sortOrder?: number;
      sub_options?: unknown[];
    }> | null;
  }[];
}

export interface WebhookRepository {
  findCallByBolnaCallId(
    bolnaCallId: string,
  ): Promise<ResolvedCallContext | null>;
  findCallByLeadAndBatch(
    leadId: string,
    batchId: string,
  ): Promise<ResolvedCallContext | null>;
  findBatchIdByBolnaBatchId(bolnaBatchId: string): Promise<{
    id: string;
    tenantId: string;
    campaignId: string;
    status: BatchStatus;
    scheduledAt?: Date | null;
  } | null>;
  findBatchStatusById(batchId: string): Promise<BatchStatus | null>;
  findLeadByPhoneAndBatch(
    phone: string,
    batchId: string,
  ): Promise<{ id: string } | null>;
  findLeadByPhoneAndCampaign(
    phone: string,
    campaignId: string,
  ): Promise<{ id: string } | null>;

  createCall(data: {
    provider?: VoiceProvider;
    bolnaCallId: string;
    tenantId: string;
    campaignId?: string | null;
    assistantId?: string | null;
    leadId: string;
    batchId?: string | null;
    type?: CallType;
    source?: CallSource;
    status: CallStatus;
    startedAt: Date;
    agentNumber?: string | null;
  }): Promise<ResolvedCallContext>;

  updateCallStatusAndHistory(
    callId: string,
    bolnaCallId: string,
    status: CallStatus,
    history: CallHistoryItem[],
    agentNumber?: string | null,
  ): Promise<ResolvedCallContext>;

  updateCallTerminalState(
    callId: string,
    data: {
      status: CallStatus;
      agentNumber?: string | null;
      summary?: string | null;
      transcript?: string | null;
      transcriptMessages?: unknown | null;
      duration?: number | null;
      recording?: string | null;
      cost?: number | null;
      extracted_data?: Record<string, any> | null;
      callHistory?: unknown[] | null;
      endedAt?: Date;
    },
  ): Promise<void>;

  /**
   * Atomically locks the call row, reads its previous state, persists terminal
   * state (preserving positive duration/endedAt on replays), and transitions
   * reviewStatus null -> PENDING only on first-time eligibility.
   */
  completeCallAndMaybeQueueReview(
    tenantId: string,
    callId: string,
    data: {
      status: CallStatus;
      agentNumber?: string | null;
      summary?: string | null;
      transcript?: string | null;
      transcriptMessages?: unknown | null;
      duration?: number | null;
      recording?: string | null;
      cost?: number | null;
      extracted_data?: Record<string, any> | null;
      callHistory?: unknown[] | null;
      endedAt?: Date;
    },
  ): Promise<{ queuedForReview: boolean }>;

  updateLeadStatus(
    leadId: string,
    status: LeadStatus,
  ): Promise<void>;

  incrementTerminalStats(
    campaignId: string,
    batchId: string | null,
    status: CallStatus,
  ): Promise<void>;

  countActiveLeadsInBatch(batchId: string): Promise<number>;
  countActiveCallsInBatch(batchId: string): Promise<number>;
  hasPendingRetriesInBatch(batchId: string): Promise<boolean>;
  countActiveLeadsInCampaignLegacy(campaignId: string): Promise<number>;
  countActiveCallsInCampaignLegacy(campaignId: string): Promise<number>;
  getAllBatchStatuses(campaignId: string): Promise<BatchStatus[]>;

  updateBatchStatus(
    batchId: string,
    status: BatchStatus,
    completedAt?: Date,
  ): Promise<void>;
  stopBatchCallsAndLeads(
    batchId: string,
    reason: LeadStopReason,
  ): Promise<{ stoppedCalls: number; stoppedLeads: number }>;
  updateCampaignStatus(
    campaignId: string,
    status: CampaignStatus,
    completedAt?: Date,
  ): Promise<void>;

  /**
   * Moves a campaign to RUNNING only while it is still active. A campaign
   * finalized by credit enforcement (COMPLETED/FAILED) must stay terminal
   * even when a late in-flight webhook arrives.
   * Returns true when a row was updated.
   */
  markCampaignRunningIfActive(
    campaignId: string,
    startedAt?: Date,
  ): Promise<boolean>;

  /**
   * Finalizes a campaign only while it is still active. Guards in the same
   * UPDATE statement prevent a stale finalizer from overwriting a campaign
   * already finalized by credit enforcement, a manual cancel, or a
   * concurrent webhook. Returns true when a row was updated.
   */
  settleCampaignIfActive?(
    campaignId: string,
    status: "COMPLETED" | "FAILED",
    completedAt: Date,
  ): Promise<boolean>;

  /**
   * Persists the authoritative historical billing snapshot for auditability.
   */
  updateCallCostBreakdown(
    callId: string,
    data: CallCostSnapshotData,
  ): Promise<void>;

  /**
   * Resolves the platform agent behind a call and returns all dispositions
   * assigned to it (via categories M2M + direct M2M).
   * Returns null dispositions array if no platform agent is linked.
   */
  getAgentDispositionsForCall(callId: string): Promise<AgentDispositionMap>;
}
