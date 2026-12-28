import {
  type CallStatus,
  type CallType,
  type CallSource,
  type ReviewOutcome,
  type ReviewStatus,
  type VoiceProvider,
} from "@prisma/client";

export interface CallReviewUserSummary {
  id: string;
  name: string;
  email: string;
}

export interface CallGoalResultItem {
  id: string;
  campaignGoalId: string;
  attemptId: string;
  createdAt: Date;
  campaignGoal: {
    displayName: string;
    outputVariableName: string;
    expectedValue: string;
  };
}

export interface CallEntityData {
  id: string;
  provider?: VoiceProvider | null;
  bolnaCallId: string | null;
  sarvamAttemptId?: string | null;
  sarvamInteractionId?: string | null;
  sarvamUserIdentifier?: string | null;
  tenantId: string;
  campaignId: string | null;
  assistantId?: string | null;
  sarvamAgentId?: string | null;
  leadId: string;
  batchId: string | null;
  type?: CallType;
  source?: CallSource;
  status: CallStatus;
  agentNumber?: string | null;
  duration: number | null;
  cost: number | null;
  platformCost: number | null;
  billableSeconds: number | null;
  planVersionId?: string | null;
  appliedRate?: number | null;
  appliedMinSec?: number | null;
  appliedIncrementSec?: number | null;
  chargedAmount?: number | null;
  recording: string | null;
  transcript: string | null;
  transcriptMessages: unknown | null;
  summary: string | null;
  callHistory: unknown | null;
  extractionResult: Record<string, any> | null;
  startedAt: Date | null;
  endedAt: Date | null;
  createdAt: Date;
  updatedAt: Date;
  isDeleted: boolean;
  deletedAt: Date | null;
  goalPassed?: boolean;
  goalResultCount?: number;
  goalResults?: CallGoalResultItem[];
  reviewStatus?: ReviewStatus | null;
  assignedToId?: string | null;
  assignedById?: string | null;
  assignedAt?: Date | null;
  reviewedById?: string | null;
  reviewedAt?: Date | null;
  reviewOutcomes?: ReviewOutcome[];
  reviewNotes?: string | null;
  assignedTo?: CallReviewUserSummary | null;
  reviewedBy?: CallReviewUserSummary | null;
}

export class CallEntity {
  constructor(private readonly data: CallEntityData) {}

  get id(): string {
    return this.data.id;
  }
  get provider(): VoiceProvider {
    return this.data.provider ?? "BOLNA";
  }
  get bolnaCallId(): string | null {
    return this.data.bolnaCallId;
  }
  get sarvamAttemptId(): string | null {
    return this.data.sarvamAttemptId ?? null;
  }
  get sarvamInteractionId(): string | null {
    return this.data.sarvamInteractionId ?? null;
  }
  get sarvamUserIdentifier(): string | null {
    return this.data.sarvamUserIdentifier ?? null;
  }
  get tenantId(): string {
    return this.data.tenantId;
  }
  get campaignId(): string | null {
    return this.data.campaignId;
  }
  get assistantId(): string | null | undefined {
    return this.data.assistantId;
  }
  get sarvamAgentId(): string | null | undefined {
    return this.data.sarvamAgentId;
  }
  get type(): CallType | undefined {
    return this.data.type;
  }
  get source(): CallSource | undefined {
    return this.data.source;
  }
  get agentNumber(): string | null | undefined {
    return this.data.agentNumber;
  }
  get leadId(): string {
    return this.data.leadId;
  }
  get status(): CallStatus {
    return this.data.status;
  }
  get duration(): number | null {
    return this.data.duration;
  }
  get cost(): number | null {
    return this.data.cost;
  }
  get ourCostPaisa(): number | null {
    return this.data.platformCost;
  }
  get platformCost(): number | null {
    return this.data.platformCost;
  }
  get billableSeconds(): number | null {
    return this.data.billableSeconds;
  }
  get appliedRate(): number | null | undefined {
    return this.data.appliedRate;
  }
  get chargedAmount(): number | null | undefined {
    return this.data.chargedAmount;
  }
  get isDeleted(): boolean {
    return this.data.isDeleted;
  }
  get deletedAt(): Date | null {
    return this.data.deletedAt;
  }
  get goalPassed(): boolean {
    return this.data.goalPassed ?? false;
  }

  toPrimitives(): CallEntityData {
    return { ...this.data };
  }
}
