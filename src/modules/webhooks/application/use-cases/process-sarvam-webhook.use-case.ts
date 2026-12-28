import { Prisma, type CallStatus, type LeadStatus } from "@prisma/client";
import type { Queue } from "bull";
import { AppError } from "../../../../shared/errors/app.error";
import { UnauthorizedError } from "../../../../shared/errors/unauthorized.error";
import { HttpStatus } from "../../../../shared/constants/http-status";
import {
  HEADER_WEBHOOK_SECRET,
  WebhookMessages,
} from "../../../../shared/constants";
import { env } from "../../../../shared/config/env";
import type { Logger } from "../../../../shared/logging/logger.interface";
import type { SarvamWebhookAttemptPayload } from "../dto/sarvam-webhook.dto";
import { isValidSarvamWebhookPayload } from "../dto/sarvam-webhook.dto";
import type { SarvamLeadCorrelationService } from "../services/sarvam-lead-correlation.service";
import { SarvamLifecycleService } from "../services/sarvam-lifecycle.service";
import type {
  ISarvamWebhookRepository,
  SarvamAttemptHistoryEntry,
} from "../interfaces/sarvam-webhook-repository.interface";
import type {
  DebitWalletForCallUseCase,
  DebitCallResult,
} from "../../../wallet/application/use-cases/debit-wallet.use-case";
import { getQueue } from "../../../../shared/config/external/queue/queue.factory";
import { isSarvamAttemptEligible } from "../../../calls/domain/rules/call-review.rules";
import {
  buildSarvamCallBillingIdempotencyKey,
  extractRetryAttemptNumber,
  getAttemptTimestampMs,
  inspectExistingSarvamAttempts,
  parseValidDate,
  shouldUpdateLeadStatusForAttempt,
} from "../../domain/rules/sarvam-attempt.rules";

export interface ProcessSarvamWebhookResult {
  status: "SUCCESS" | "IDEMPOTENT_IGNORED" | "CORRELATION_REJECTED";
  callId?: string;
  attemptId: string;
  reason?: string;
  code?: string;
}

export class ProcessSarvamWebhookUseCase {
  private readonly expectedSecret: string;
  private readonly lifecycleService: SarvamLifecycleService;

  constructor(
    private readonly correlationService: SarvamLeadCorrelationService,
    private readonly webhookRepo: ISarvamWebhookRepository,
    private readonly logger?: Logger,
    expectedSecret?: string,
    private readonly recordingQueue?: Queue,
    private readonly debitWalletForCall?: DebitWalletForCallUseCase,
    private readonly sarvamCostPerMinutePaisa?: number,
    lifecycleService?: SarvamLifecycleService,
  ) {
    this.expectedSecret = expectedSecret ?? env.sarvam.webhookSecret;
    this.lifecycleService =
      lifecycleService ??
      new SarvamLifecycleService(this.webhookRepo, this.logger);
  }

  /**
   * Processes an incoming Sarvam call attempt event:
   * 1. Authenticates webhook (dual verification via metadata secret + optional header).
   * 2. Correlates Campaign, Batch, Lead via Phase 3 correlation layer.
   * 3. Uses PostgreSQL transaction advisory lock to guarantee concurrency safety.
   * 4. Enforces attempt-level idempotency via sarvamAttemptId and legacy callHistory.
   * 5. Creates a new Call row for every new attempt_id (never mutating earlier rows).
   * 6. Debits wallet atomically inside the same transaction with an attempt-scoped key.
   * 7. Updates Lead status only if this attempt is not older than existing attempts.
   */
  async execute(
    payload: unknown,
    headers?: Record<string, string | string[] | undefined>,
    query?: Record<string, unknown>,
  ): Promise<ProcessSarvamWebhookResult> {
    this.logger?.debug("sarvam webhook payload: ", {
      payload: payload,
    });
    // 1. Payload structural validation
    if (!isValidSarvamWebhookPayload(payload)) {
      throw new AppError(
        HttpStatus.BAD_REQUEST,
        "Malformed Sarvam webhook payload",
        "MALFORMED_WEBHOOK_PAYLOAD",
      );
    }

    const p = payload as SarvamWebhookAttemptPayload;

    // 2. Webhook verification (query token, payload metadata, headers, or correlation fallback)
    const authState = this.verifyWebhookAuth(p, headers, query);

    // 3. Correlate with existing Kooi entities
    const correlation = await this.correlationService.correlate({
      sarvamCampaignId: p.campaign_id,
      sarvamCohortId: p.cohort_id,
      userPhoneNumber: p.user_phone_number,
      userIdentifier: p.user_identifier,
    });

    if (!correlation.success) {
      this.logger?.warn("Sarvam webhook correlation rejected", {
        action: "webhook.sarvam.correlation_rejected",
        attemptId: p.attempt_id,
        failure: correlation.failure,
      });

      // If no valid secret was provided AND correlation failed, reject as unauthorized
      if (authState === "UNAUTHENTICATED") {
        throw new UnauthorizedError(WebhookMessages.INVALID_SECRET);
      }

      return {
        status: "CORRELATION_REJECTED",
        attemptId: p.attempt_id,
        reason: correlation.failure.message,
        code: correlation.failure.code,
      };
    }

    if (authState === "UNAUTHENTICATED") {
      this.logger?.info(
        "Sarvam webhook authenticated via database correlation fallback",
        {
          action: "webhook.sarvam.authenticated_via_correlation",
          attemptId: p.attempt_id,
          campaignId: correlation.data.campaign.id,
          sarvamCampaignId: p.campaign_id,
        },
      );
    }

    const { tenantId, campaign, batch, lead } = correlation.data;

    // 4. Concurrency lock serialized on (leadId, batchId)
    const lockKey = `sarvam-call:${lead.id}:${batch.id}`;
    let didCommitTransactionalDebit = false;
    let pendingRecordingJob: {
      callId: string;
      tenantId: string;
      attemptId: string;
      interactionId: string;
    } | null = null;

    let result: ProcessSarvamWebhookResult;
    try {
      result = await this.webhookRepo.executeInAdvisoryLock<ProcessSarvamWebhookResult>(
        lockKey,
        async (txRepo) => {
          const [existingByAttemptId, existingCallsForLeadBatch] =
            await Promise.all([
              typeof txRepo.findCallBySarvamAttemptId === "function"
                ? txRepo.findCallBySarvamAttemptId(p.attempt_id)
                : Promise.resolve(null),
              typeof txRepo.findSarvamCallsForLeadBatch === "function"
                ? txRepo.findSarvamCallsForLeadBatch(lead.id, batch.id)
                : txRepo
                    .findAggregateCall(lead.id, batch.id)
                    .then((c) => (c ? [c] : [])),
            ]);

          const existingCalls = [...existingCallsForLeadBatch];
          if (
            existingByAttemptId &&
            !existingCalls.some((c) => c.id === existingByAttemptId.id)
          ) {
            existingCalls.push(existingByAttemptId);
          }

          // 5. Idempotency check: attempt_id already stored on any row's sarvamAttemptId
          // or inside any existing row's callHistory (including legacy multi-attempt rows).
          const inspection = inspectExistingSarvamAttempts(
            existingCalls,
            p.attempt_id,
          );

          if (inspection.isDuplicateAttempt) {
            this.logger?.info("Sarvam attempt ignored idempotently", {
              action: "webhook.sarvam.idempotent_duplicate",
              attemptId: p.attempt_id,
              callId: inspection.duplicateCallId,
            });

            return {
              status: "IDEMPOTENT_IGNORED" as const,
              attemptId: p.attempt_id,
              callId: inspection.duplicateCallId,
            };
          }

          // 6. Format single-attempt history entry
          const turns = p.interaction_transcript ?? [];
          const formattedTranscript =
            turns.length > 0
              ? turns
                  .map(
                    (t) =>
                      `${t.role === "agent" ? "Agent" : "User"}: ${t.en_text || t.text || ""}`,
                  )
                  .join("\n")
              : null;

          const receivedAt = new Date();
          const executedAtDate = parseValidDate(p.executed_at);
          const startedAt =
            parseValidDate(p.start_datetime) ?? executedAtDate ?? receivedAt;
          const endedAt = parseValidDate(p.end_datetime);
          const executedAt = executedAtDate
            ? executedAtDate.toISOString()
            : receivedAt.toISOString();
          const retryAttempt = extractRetryAttemptNumber(p.retry_attempt);

          const attemptDisposition = this.mapAttemptDisposition(p);

          const attemptEntry: SarvamAttemptHistoryEntry = {
            attempt_id: p.attempt_id,
            interaction_id: p.interaction_id ?? null,
            user_identifier: p.user_identifier,
            retry_attempt: retryAttempt,
            connectivity_status: p.connectivity_status ?? null,
            completion_status: p.completion_status,
            next_action_status: p.next_action_status ?? null,
            failure_reason: p.failure_reason ?? null,
            duration:
              typeof p.duration === "number" ? Math.round(p.duration) : null,
            executed_at: p.executed_at ?? null,
            start_datetime: p.start_datetime ?? null,
            end_datetime: p.end_datetime ?? null,
            timestamp: executedAt,
            status: attemptDisposition,
            initial_agent_variables: p.initial_agent_variables ?? null,
            final_agent_variables: p.final_agent_variables ?? null,
            output_agent_variables: p.output_agent_variables ?? null,
            transcript: formattedTranscript,
            metadata: p.metadata ?? null,
            chargedAmount: 0,
            billableSeconds: 0,
            platformCost: null,
          };

          // 7. Determine this attempt row's Call status and Lead status
          const attemptCallStatus = this.mapAggregateCallStatus(p);
          const targetLeadStatus = this.mapLeadStatus(p);

          const isConnected = p.connectivity_status?.toLowerCase() === "connected";
          const attemptDurationSec =
            typeof p.duration === "number" ? Math.round(p.duration) : 0;
          const isBillable = isConnected && attemptDurationSec > 0;

          // Each connected attempt with completed/partial enters the review queue separately.
          const shouldQueueReview =
            Boolean(campaign.id) &&
            isSarvamAttemptEligible(p.connectivity_status, p.completion_status);

          // Always create a new Call row for every new attempt_id.
          const newCall = await txRepo.createAggregateCall({
            tenantId,
            campaignId: campaign.id,
            batchId: batch.id,
            leadId: lead.id,
            sarvamAgentId: campaign.sarvamAgentId,
            provider: "SARVAM",
            status: attemptCallStatus,
            sarvamAttemptId: p.attempt_id,
            sarvamInteractionId: p.interaction_id ?? null,
            sarvamUserIdentifier: p.user_identifier,
            callHistory: [attemptEntry],
            agentNumber: p.agent_phone_number ?? null,
            duration: attemptDurationSec > 0 ? attemptDurationSec : null,
            startedAt,
            endedAt,
            transcript: formattedTranscript,
            transcriptMessages: p.interaction_transcript ?? null,
            extractionResult:
              p.output_agent_variables ?? p.final_agent_variables ?? null,
            reviewStatus: shouldQueueReview ? "PENDING" : null,
          });

          const finalCallId = newCall.id;
          let debitResult: DebitCallResult | null = null;
          let attemptPlatformCostPaisa: number | null = null;

          if (isBillable && this.debitWalletForCall && finalCallId) {
            const billingIdempotencyKey = buildSarvamCallBillingIdempotencyKey(
              tenantId,
              p.attempt_id,
            );
            const txClient = txRepo.getTransactionClient?.();

            if (
              txClient &&
              typeof this.debitWalletForCall.executeInTransaction === "function"
            ) {
              // Run debit inside the same PostgreSQL transaction as Call creation
              // so rollback undoes both and redelivery creates one linked debit.
              debitResult = await this.debitWalletForCall.executeInTransaction(
                txClient,
                {
                  tenantId,
                  callId: finalCallId,
                  callAttemptId: p.attempt_id,
                  idempotencyKey: billingIdempotencyKey,
                  durationSec: attemptDurationSec,
                },
              );
              didCommitTransactionalDebit = Boolean(debitResult);
            } else {
              try {
                debitResult = await this.debitWalletForCall.execute({
                  tenantId,
                  callId: finalCallId,
                  callAttemptId: p.attempt_id,
                  idempotencyKey: billingIdempotencyKey,
                  durationSec: attemptDurationSec,
                });
              } catch (debitErr) {
                this.logger?.error(
                  "Wallet debit failed for Sarvam attempt",
                  debitErr,
                  {
                    action: "webhook.sarvam.debit_failed",
                    callId: finalCallId,
                    attemptId: p.attempt_id,
                    tenantId,
                    durationSec: attemptDurationSec,
                  },
                );
              }
            }

            if (debitResult && (this.sarvamCostPerMinutePaisa ?? 0) > 0) {
              attemptPlatformCostPaisa = Math.ceil(
                (debitResult.billableSeconds / 60) *
                  this.sarvamCostPerMinutePaisa!,
              );
            }

            attemptEntry.chargedAmount = debitResult ? debitResult.amountPaisa : 0;
            attemptEntry.billableSeconds = debitResult
              ? debitResult.billableSeconds
              : 0;
            attemptEntry.platformCost = attemptPlatformCostPaisa;

            if (debitResult) {
              await txRepo.updateAggregateCall(finalCallId, {
                status: attemptCallStatus,
                sarvamAttemptId: p.attempt_id,
                sarvamInteractionId: p.interaction_id ?? undefined,
                sarvamUserIdentifier: p.user_identifier,
                callHistory: [attemptEntry],
                chargedAmount: debitResult.amountPaisa,
                billableSeconds: debitResult.billableSeconds,
                platformCost: attemptPlatformCostPaisa,
                planVersionId: debitResult.planVersionId,
                appliedRate: debitResult.appliedRate,
                appliedMinSec: debitResult.appliedMinSec,
                appliedIncrementSec: debitResult.appliedIncrementSec,
              });
            }
          }

          // 8. Resolve Sarvam Agent and match output variables dynamically
          let matchedOutputVariables: Array<{ key: string; value: unknown }> = [];

          if (campaign.sarvamAgentId) {
            const agentConfig = await txRepo.findSarvamAgentForTenant(
              campaign.sarvamAgentId,
              tenantId,
            );

            if (!agentConfig) {
              this.logger?.warn("Sarvam agent configuration not found or tenant unauthorized", {
                action: "webhook.sarvam.agent_not_found",
                sarvamAgentId: campaign.sarvamAgentId,
                tenantId,
              });
            } else {
              matchedOutputVariables = this.extractMatchedOutputVariables(
                agentConfig.outputVariables,
                p.output_agent_variables,
              );

              this.logger?.info("Sarvam output variables evaluated", {
                action: "webhook.sarvam.output_variables_evaluated",
                configuredCount: Array.isArray(agentConfig.outputVariables)
                  ? agentConfig.outputVariables.length
                  : 0,
                matchedCount: matchedOutputVariables.length,
              });
            }
          } else {
            this.logger?.info("Campaign has no sarvamAgentId, skipping output variable extraction", {
              action: "webhook.sarvam.no_agent_id",
              campaignId: campaign.id,
            });
          }

          // 9. Persist matching output variables in CallAnalysis for this attempt row
          if (matchedOutputVariables.length > 0) {
            await txRepo.upsertCallAnalysisOutputVariables(
              finalCallId,
              tenantId,
              matchedOutputVariables,
            );

            this.logger?.info("CallAnalysis output variables persisted successfully", {
              action: "webhook.sarvam.call_analysis_persisted",
              callId: finalCallId,
              matchedCount: matchedOutputVariables.length,
            });
          }

          // 9.5. Evaluate Campaign Goals for this attempt row
          const connectivityStatus = (p.connectivity_status ?? "").toLowerCase();
          const completionStatus = (p.completion_status ?? "").toLowerCase();
          const isGoalEligible =
            connectivityStatus === "connected" &&
            (completionStatus === "completed" || completionStatus === "partial") &&
            p.output_agent_variables !== null &&
            typeof p.output_agent_variables === "object";

          if (isGoalEligible && campaign.id && finalCallId) {
            const campaignGoals = await txRepo.findCampaignGoals(campaign.id);
            if (campaignGoals.length > 0) {
              const matchedGoals: Array<{ campaignGoalId: string; attemptId: string }> = [];
              const outputVars = p.output_agent_variables as Record<string, unknown>;

              for (const goal of campaignGoals) {
                const rawVal = outputVars[goal.outputVariableName];
                if (typeof rawVal === "string" && rawVal === goal.expectedValue) {
                  matchedGoals.push({
                    campaignGoalId: goal.id,
                    attemptId: p.attempt_id,
                  });
                }
              }

              if (matchedGoals.length > 0) {
                await txRepo.upsertCallGoalResults(finalCallId, matchedGoals);
                await txRepo.markCallGoalPassed(finalCallId);

                this.logger?.info("Campaign goals matched and recorded", {
                  action: "webhook.sarvam.goals_matched",
                  callId: finalCallId,
                  attemptId: p.attempt_id,
                  matchedCount: matchedGoals.length,
                });
              }
            }
          }

          // 10. Update Lead status ONLY if this attempt is not older than existing attempts
          const incomingTimestampMs = getAttemptTimestampMs(attemptEntry, startedAt);
          const shouldUpdateLeadStatus = shouldUpdateLeadStatusForAttempt(
            retryAttempt,
            incomingTimestampMs,
            inspection.maxRetryAttempt,
            inspection.maxTimestampMs,
          );

          if (shouldUpdateLeadStatus) {
            await txRepo.updateLeadStatus(lead.id, targetLeadStatus);
          } else {
            this.logger?.info(
              "Skipping lead status update for late older Sarvam attempt",
              {
                action: "webhook.sarvam.late_attempt_lead_status_preserved",
                leadId: lead.id,
                batchId: batch.id,
                attemptId: p.attempt_id,
                retryAttempt,
                maxRetryAttempt: inspection.maxRetryAttempt,
              },
            );
          }

          // 10b. Transition Campaign from DRAFT to RUNNING on first valid call webhook event
          if (campaign.status === "DRAFT") {
            const started = await txRepo.markCampaignRunningIfActive(campaign.id);
            if (!started) {
              this.logger?.warn("Ignored campaign start on finalized campaign", {
                action: "webhook.sarvam.campaign_start_ignored",
                campaignId: campaign.id,
                tenantId,
                attemptId: p.attempt_id,
              });
            } else {
              campaign.status = "RUNNING";
              this.logger?.info(
                "Campaign transitioned from DRAFT to RUNNING on first webhook event",
                {
                  action: "webhook.sarvam.campaign_started",
                  campaignId: campaign.id,
                  tenantId,
                  attemptId: p.attempt_id,
                  callStatus: attemptCallStatus,
                },
              );
            }
          }

          // 11. Schedule automatic recording retrieval after commit
          const isCompleted = p.completion_status?.toLowerCase() === "completed";
          const hasInteractionId = Boolean(p.interaction_id);

          if (isCompleted && isConnected && hasInteractionId && finalCallId) {
            pendingRecordingJob = {
              callId: finalCallId,
              tenantId,
              attemptId: p.attempt_id,
              interactionId: p.interaction_id!,
            };
          }

          this.logger?.info("Sarvam call attempt processed successfully", {
            action: "webhook.sarvam.success",
            callId: finalCallId,
            attemptId: p.attempt_id,
            callStatus: attemptCallStatus,
            leadStatus: shouldUpdateLeadStatus ? targetLeadStatus : lead.status,
          });

          return {
            status: "SUCCESS" as const,
            callId: finalCallId,
            attemptId: p.attempt_id,
          };
        },
      );
    } catch (err) {
      if (this.isSarvamAttemptUniqueViolation(err)) {
        const existing =
          typeof this.webhookRepo.findCallBySarvamAttemptId === "function"
            ? await this.webhookRepo.findCallBySarvamAttemptId(p.attempt_id)
            : null;
        this.logger?.info("Sarvam attempt ignored idempotently (unique violation)", {
          action: "webhook.sarvam.idempotent_unique_violation",
          attemptId: p.attempt_id,
          callId: existing?.id,
        });
        return {
          status: "IDEMPOTENT_IGNORED",
          attemptId: p.attempt_id,
          callId: existing?.id,
        };
      }
      throw err;
    }

    if (result.status === "SUCCESS") {
      if (
        didCommitTransactionalDebit &&
        typeof this.debitWalletForCall?.runPostDebitChecks === "function"
      ) {
        await this.debitWalletForCall.runPostDebitChecks(tenantId);
      }

      if (pendingRecordingJob) {
        const jobPayload = pendingRecordingJob as {
          callId: string;
          tenantId: string;
          attemptId: string;
          interactionId: string;
        };
        try {
          const queue =
            this.recordingQueue ?? getQueue("sarvam-recording-retrieval");
          await queue.add(
            "fetch-recording",
            {
              callId: jobPayload.callId,
              tenantId: jobPayload.tenantId,
              attemptId: jobPayload.attemptId,
              interactionId: jobPayload.interactionId,
              source: "AUTOMATIC",
            },
            {
              jobId: `sarvam-recording:${jobPayload.interactionId}`,
              attempts: 5,
              backoff: {
                type: "sarvamBackoff",
              },
              removeOnComplete: 100,
              removeOnFail: 500,
            },
          );

          this.logger?.info(
            "Enqueued automatic Sarvam recording retrieval job",
            {
              action: "webhook.sarvam.recording_enqueued",
              callId: jobPayload.callId,
              attemptId: jobPayload.attemptId,
              interactionId: jobPayload.interactionId,
            },
          );
        } catch (queueErr) {
          this.logger?.error(
            "Failed to enqueue Sarvam recording retrieval job",
            queueErr,
            {
              action: "webhook.sarvam.recording_queue_error",
              callId: jobPayload.callId,
              interactionId: jobPayload.interactionId,
            },
          );
        }
      }

      try {
        await this.lifecycleService.reconcileAfterCall({
          tenantId,
          campaignId: campaign.id,
          batchId: batch.id,
          leadId: lead.id,
        });
      } catch (lifecycleErr) {
        this.logger?.warn("Failed to reconcile Sarvam lifecycle after call", {
          action: "webhook.sarvam.lifecycle_error",
          batchId: batch.id,
          campaignId: campaign.id,
          error:
            lifecycleErr instanceof Error
              ? lifecycleErr.message
              : String(lifecycleErr),
        });
      }
    }

    return result;
  }

  private isSarvamAttemptUniqueViolation(err: unknown): boolean {
    if (!(err instanceof Prisma.PrismaClientKnownRequestError)) {
      return false;
    }
    if (err.code !== "P2002") {
      return false;
    }
    const target = err.meta?.target;
    if (Array.isArray(target)) {
      return target.some((field) => String(field).includes("sarvamAttemptId"));
    }
    if (typeof target === "string") {
      return target.includes("sarvamAttemptId");
    }
    return false;
  }

  private verifyWebhookAuth(
    payload: SarvamWebhookAttemptPayload,
    headers?: Record<string, string | string[] | undefined>,
    query?: Record<string, unknown>,
  ): "AUTHENTICATED" | "UNAUTHENTICATED" {
    if (!this.expectedSecret) return "AUTHENTICATED";

    // 1. Query parameter token (e.g. ?secret=... or ?token=... or ?key=...)
    let querySecret: string | undefined;
    if (query) {
      const rawQuery =
        query.secret ?? query.token ?? query.key ?? query.webhook_secret;
      querySecret = typeof rawQuery === "string" ? rawQuery : undefined;
    }

    // 2. Payload metadata secret
    const payloadSecret = payload.metadata?.secret as string | undefined;

    // 3. Custom headers (x-webhook-secret, x-api-key, or Authorization)
    let headerSecret: string | undefined;
    if (headers) {
      const rawHeader =
        headers[HEADER_WEBHOOK_SECRET] ??
        headers["x-webhook-secret"] ??
        headers["X-Webhook-Secret"] ??
        headers["x-api-key"] ??
        headers["X-API-KEY"];
      headerSecret = Array.isArray(rawHeader) ? rawHeader[0] : rawHeader;

      if (!headerSecret && headers["authorization"]) {
        const auth = Array.isArray(headers["authorization"])
          ? headers["authorization"][0]
          : headers["authorization"];
        if (auth) {
          headerSecret = auth.startsWith("Bearer ") ? auth.slice(7) : auth;
        }
      }
    }

    const hasAnySecret =
      Boolean(querySecret) || Boolean(payloadSecret) || Boolean(headerSecret);

    // If an explicit secret was provided in any channel, it must match
    if (hasAnySecret) {
      const isMatch =
        querySecret === this.expectedSecret ||
        payloadSecret === this.expectedSecret ||
        headerSecret === this.expectedSecret;

      if (!isMatch) {
        this.logger?.warn(
          "Sarvam webhook authentication failed: secret mismatch",
          {
            action: "webhook.sarvam.unauthorized",
            hasQuerySecret: Boolean(querySecret),
            hasPayloadSecret: Boolean(payloadSecret),
            hasHeaderSecret: Boolean(headerSecret),
          },
        );

        throw new UnauthorizedError(WebhookMessages.INVALID_SECRET);
      }

      return "AUTHENTICATED";
    }

    // No secret provided in headers, query, or payload metadata
    return "UNAUTHENTICATED";
  }

  private mapAttemptDisposition(p: SarvamWebhookAttemptPayload): string {
    const conn = (p.connectivity_status || "").toLowerCase();
    const comp = (p.completion_status || "").toLowerCase();

    if (conn === "connected") {
      return comp === "completed" ? "COMPLETED" : "PARTIAL";
    }
    if (conn === "busy") return "BUSY";
    if (conn === "no_answer" || conn === "no-answer") return "NO_ANSWER";
    if (conn === "failed" || comp === "failed") return "FAILED";
    return "FAILED";
  }

  private mapAggregateCallStatus(p: SarvamWebhookAttemptPayload): CallStatus {
    const conn = (p.connectivity_status || "").toLowerCase();
    const comp = (p.completion_status || "").toLowerCase();

    if (conn === "connected") {
      return "COMPLETED";
    }
    if (conn === "busy") return "BUSY";
    if (conn === "no_answer" || conn === "no-answer") return "NO_ANSWER";
    if (conn === "failed" || comp === "failed") return "FAILED";
    return "FAILED";
  }

  private mapLeadStatus(p: SarvamWebhookAttemptPayload): LeadStatus {
    const isRetryable =
      p.next_action_status !== null && p.next_action_status !== undefined;

    if (isRetryable) {
      return "CALLING";
    }

    const conn = (p.connectivity_status || "").toLowerCase();
    const comp = (p.completion_status || "").toLowerCase();

    if (conn === "connected") {
      return "CALLED";
    }
    if (conn === "busy") return "BUSY";
    if (conn === "no_answer" || conn === "no-answer") return "NO_ANSWER";
    if (conn === "failed" || comp === "failed") return "FAILED";
    return "CALLED";
  }

  private extractMatchedOutputVariables(
    configuredVariables: unknown,
    outputAgentVariables: unknown,
  ): Array<{ key: string; value: unknown }> {
    if (!configuredVariables || !Array.isArray(configuredVariables)) {
      return [];
    }

    if (
      !outputAgentVariables ||
      typeof outputAgentVariables !== "object" ||
      Array.isArray(outputAgentVariables)
    ) {
      return [];
    }

    const payloadVars = outputAgentVariables as Record<string, unknown>;
    const matched: Array<{ key: string; value: unknown }> = [];

    for (const item of configuredVariables) {
      if (
        !item ||
        typeof item !== "object" ||
        typeof (item as any).name !== "string"
      ) {
        continue;
      }
      const varName = (item as any).name.trim();
      if (!varName) continue;

      if (Object.prototype.hasOwnProperty.call(payloadVars, varName)) {
        const rawValue = payloadVars[varName];
        if (rawValue !== undefined) {
          if (typeof rawValue !== "function" && typeof rawValue !== "symbol") {
            const varType = (item as any).type;
            if (varType === "enum") {
              const configuredOptions = Array.isArray((item as any).options)
                ? (item as any).options.map((o: unknown) => String(o).trim().toLowerCase())
                : [];
              const rawStr = String(rawValue).trim().toLowerCase();
              const isValidOption = configuredOptions.includes(rawStr);

              if (!isValidOption && configuredOptions.length > 0) {
                this.logger?.warn(
                  "Sarvam output variable value not among configured enum options",
                  {
                    action: "webhook.sarvam.unexpected_enum_output_var",
                    key: varName,
                    configuredOptions: (item as any).options,
                  },
                );
              }
            }

            matched.push({ key: varName, value: rawValue });
          } else {
            this.logger?.warn("Invalid Sarvam output variable value type ignored", {
              action: "webhook.sarvam.invalid_output_var_type",
              key: varName,
              type: typeof rawValue,
            });
          }
        }
      }
    }

    return matched;
  }
}
