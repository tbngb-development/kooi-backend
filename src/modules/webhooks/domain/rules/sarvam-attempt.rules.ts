import type { CallStatus } from "@prisma/client";
import type { SarvamAttemptHistoryEntry } from "../../application/interfaces/sarvam-webhook-repository.interface";

export interface SarvamAttemptCallLike {
  id?: string;
  leadId?: string | null;
  provider?: string | null;
  status: CallStatus;
  sarvamAttemptId?: string | null;
  callHistory: unknown;
  startedAt?: Date | string | null;
  createdAt?: Date | string | null;
}

export interface LeadAttemptCandidate {
  leadId: string;
  callId?: string;
  status: string;
  nextActionStatus: unknown;
  retryAttempt: number;
  timestampMs: number;
}

export interface LeadAttemptInspection {
  isDuplicateAttempt: boolean;
  duplicateCallId?: string;
  maxRetryAttempt: number | null;
  maxTimestampMs: number;
}

export function buildSarvamCallBillingIdempotencyKey(
  tenantId: string,
  attemptId: string,
): string {
  return `sarvam:call:${tenantId}:${attemptId}`;
}

export function extractRetryAttemptNumber(value: unknown): number {
  if (typeof value === "number" && Number.isFinite(value) && value >= 0) {
    return Math.trunc(value);
  }
  return 0;
}

export function parseValidDate(value: unknown): Date | null {
  if (!value) return null;
  if (value instanceof Date) {
    return Number.isNaN(value.getTime()) ? null : value;
  }
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  if (!trimmed) return null;
  const parsed = new Date(trimmed);
  return Number.isNaN(parsed.getTime()) ? null : parsed;
}

function parseDateMs(value: unknown): number {
  const parsed = parseValidDate(value);
  return parsed ? parsed.getTime() : 0;
}

export function getAttemptTimestampMs(
  entry?: {
    executed_at?: string | null;
    start_datetime?: string | null;
    timestamp?: string | null;
    end_datetime?: string | null;
  } | null,
  fallbackDate?: Date | string | null,
): number {
  const candidates = [
    entry?.executed_at,
    entry?.start_datetime,
    entry?.timestamp,
    entry?.end_datetime,
    fallbackDate,
  ];
  for (const c of candidates) {
    const ms = parseDateMs(c);
    if (ms > 0) return ms;
  }
  return 0;
}

export function hasPendingNextActionStatus(nextActionRaw: unknown): boolean {
  if (nextActionRaw === null || nextActionRaw === undefined) {
    return false;
  }

  if (typeof nextActionRaw === "string") {
    const nextAction = nextActionRaw.toLowerCase().trim();
    if (!nextAction || nextAction === "null" || nextAction === "none") {
      return false;
    }
    return true;
  }

  // Any other non-null value is conservatively treated as pending.
  return true;
}

function isCandidateNewerOrEqual(
  candidateRetry: number,
  candidateTimestampMs: number,
  currentRetry: number,
  currentTimestampMs: number,
): boolean {
  if (candidateRetry !== currentRetry) {
    return candidateRetry > currentRetry;
  }
  return candidateTimestampMs >= currentTimestampMs;
}

/**
 * Checks whether `attemptId` already exists on any Sarvam Call row for the
 * lead+batch (including entries inside legacy multi-attempt `callHistory`) and
 * returns the highest retry_attempt seen so far.
 */
export function inspectExistingSarvamAttempts(
  calls: SarvamAttemptCallLike[],
  incomingAttemptId: string,
): LeadAttemptInspection {
  let isDuplicateAttempt = false;
  let duplicateCallId: string | undefined;
  let maxRetryAttempt: number | null = null;
  let maxTimestampMs = 0;

  for (const call of calls) {
    if (call.sarvamAttemptId === incomingAttemptId) {
      isDuplicateAttempt = true;
      duplicateCallId = call.id;
    }

    const history = Array.isArray(call.callHistory)
      ? (call.callHistory as SarvamAttemptHistoryEntry[])
      : [];

    if (history.length > 0) {
      for (const entry of history) {
        if (!entry || typeof entry !== "object") continue;

        if (entry.attempt_id === incomingAttemptId) {
          isDuplicateAttempt = true;
          duplicateCallId = duplicateCallId ?? call.id;
        }

        const retry = extractRetryAttemptNumber(entry.retry_attempt);
        const ts = getAttemptTimestampMs(entry, call.startedAt ?? call.createdAt);

        if (
          maxRetryAttempt === null ||
          isCandidateNewerOrEqual(retry, ts, maxRetryAttempt, maxTimestampMs)
        ) {
          maxRetryAttempt = retry;
          maxTimestampMs = ts;
        }
      }
    } else {
      const retry = 0;
      const ts = getAttemptTimestampMs(null, call.startedAt ?? call.createdAt);
      if (
        maxRetryAttempt === null ||
        isCandidateNewerOrEqual(retry, ts, maxRetryAttempt, maxTimestampMs)
      ) {
        maxRetryAttempt = retry;
        maxTimestampMs = ts;
      }
    }
  }

  return {
    isDuplicateAttempt,
    duplicateCallId,
    maxRetryAttempt,
    maxTimestampMs,
  };
}

export function shouldUpdateLeadStatusForAttempt(
  incomingRetryAttempt: number,
  incomingTimestampMs: number,
  existingMaxRetryAttempt: number | null,
  existingMaxTimestampMs: number,
): boolean {
  if (existingMaxRetryAttempt === null) return true;
  if (incomingRetryAttempt > existingMaxRetryAttempt) return true;
  if (incomingRetryAttempt < existingMaxRetryAttempt) return false;
  return incomingTimestampMs >= existingMaxTimestampMs;
}

/**
 * Groups calls in a batch by leadId (unrolling legacy multi-attempt
 * `callHistory` arrays as well) and selects each lead's latest attempt
 * strictly by highest `retry_attempt` (tie-broken by attempt timestamp).
 */
export function pickLatestAttemptPerLead(
  calls: SarvamAttemptCallLike[],
): Map<string, LeadAttemptCandidate> {
  const latestByLead = new Map<string, LeadAttemptCandidate>();

  for (let callIdx = 0; callIdx < calls.length; callIdx++) {
    const call = calls[callIdx];
    const groupKey = call.leadId ?? call.id ?? `row-${callIdx}`;
    const history = Array.isArray(call.callHistory)
      ? (call.callHistory as SarvamAttemptHistoryEntry[])
      : [];

    const consider = (candidate: LeadAttemptCandidate) => {
      const existing = latestByLead.get(groupKey);
      if (
        !existing ||
        isCandidateNewerOrEqual(
          candidate.retryAttempt,
          candidate.timestampMs,
          existing.retryAttempt,
          existing.timestampMs,
        )
      ) {
        latestByLead.set(groupKey, candidate);
      }
    };

    if (history.length > 0) {
      for (const entry of history) {
        if (!entry || typeof entry !== "object") continue;
        consider({
          leadId: groupKey,
          callId: call.id,
          status:
            typeof entry.status === "string" && entry.status.trim()
              ? entry.status.trim().toUpperCase()
              : call.status,
          nextActionStatus: entry.next_action_status,
          retryAttempt: extractRetryAttemptNumber(entry.retry_attempt),
          timestampMs: getAttemptTimestampMs(
            entry,
            call.startedAt ?? call.createdAt,
          ),
        });
      }
    } else {
      consider({
        leadId: groupKey,
        callId: call.id,
        status: call.status,
        nextActionStatus: null,
        retryAttempt: 0,
        timestampMs: getAttemptTimestampMs(
          null,
          call.startedAt ?? call.createdAt,
        ),
      });
    }
  }

  return latestByLead;
}
