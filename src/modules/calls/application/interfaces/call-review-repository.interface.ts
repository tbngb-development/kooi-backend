import type {
  CallSource,
  CallStatus,
  ReviewEventSource,
  ReviewEventType,
  ReviewOutcome,
  ReviewStatus,
  VoiceProvider,
} from "@prisma/client";

export interface ReviewUserSummary {
  id: string;
  name: string;
  email: string;
}

export interface CallReviewSnapshot {
  id: string;
  tenantId: string;
  campaignId: string | null;
  provider?: VoiceProvider | null;
  source?: CallSource;
  status?: CallStatus;
  duration?: number | null;
  callHistory?: unknown;
  reviewStatus: ReviewStatus | null;
  assignedToId: string | null;
  assignedById: string | null;
  assignedAt: Date | null;
  reviewedById: string | null;
  reviewedAt: Date | null;
  reviewOutcomes: ReviewOutcome[];
  reviewNotes: string | null;
  assignedTo?: ReviewUserSummary | null;
  reviewedBy?: ReviewUserSummary | null;
}

export interface CallReviewEventRecord {
  id: string;
  tenantId: string;
  callId: string;
  type: ReviewEventType;
  actorId: string | null;
  fromStatus: ReviewStatus | null;
  toStatus: ReviewStatus | null;
  assignedToId: string | null;
  outcomes: ReviewOutcome[];
  notes: string | null;
  source: ReviewEventSource;
  createdAt: Date;
  actor: ReviewUserSummary | null;
  assignedTo: ReviewUserSummary | null;
}

export interface CampaignReviewCounts {
  totalReviewable: number;
  reviewed: number;
  pending: number;
  pendingQueue: number;
  assigned: number;
  assignedToMe: number;
  reReview: number;
  notInReview: number;
}

export interface ApplyAssignmentParams {
  tenantId: string;
  callId: string;
  actorId: string;
  expectedStatus: ReviewStatus;
  expectedAssignedToId: string | null;
  nextAssignedToId: string | null;
  toStatus: ReviewStatus;
  eventType: Extract<ReviewEventType, "ASSIGNED" | "REASSIGNED" | "UNASSIGNED">;
  source: ReviewEventSource;
}

export interface ApplyReviewParams {
  tenantId: string;
  callId: string;
  actorId: string;
  expectedStatus: ReviewStatus;
  expectedAssignedToId: string | null;
  outcomes: ReviewOutcome[];
  notes: string | null;
  source: ReviewEventSource;
}

export interface ApplyReReviewParams {
  tenantId: string;
  callId: string;
  actorId: string;
  expectedAssignedToId: string | null;
  notes: string | null;
  source: ReviewEventSource;
}

export interface AddToReviewParams {
  tenantId: string;
  callId: string;
  actorId: string;
  source: ReviewEventSource;
}

export interface CallReviewRepository {
  findCallReviewSnapshot(
    tenantId: string,
    callId: string,
  ): Promise<CallReviewSnapshot | null>;

  addCallToReview(params: AddToReviewParams): Promise<CallReviewSnapshot>;

  applyAssignmentTransition(
    params: ApplyAssignmentParams,
  ): Promise<CallReviewSnapshot>;

  applyReviewTransition(
    params: ApplyReviewParams,
  ): Promise<CallReviewSnapshot>;

  applyReReviewTransition(
    params: ApplyReReviewParams,
  ): Promise<CallReviewSnapshot>;

  listReviewEvents(
    tenantId: string,
    callId: string,
  ): Promise<CallReviewEventRecord[]>;

  getCampaignReviewCounts(
    tenantId: string,
    campaignId: string,
    currentUserId: string,
    batchId?: string,
  ): Promise<CampaignReviewCounts>;
}
