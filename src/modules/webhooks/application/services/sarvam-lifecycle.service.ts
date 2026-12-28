import type { BatchStatus, CallStatus, VoiceProvider } from "@prisma/client";
import type { ISarvamWebhookRepository } from "../interfaces/sarvam-webhook-repository.interface";
import type { Logger } from "../../../../shared/logging/logger.interface";
import { CampaignStatusReconciler } from "../../../campaigns/application/services/campaign-status-reconciler.service";
import {
  hasPendingNextActionStatus,
  pickLatestAttemptPerLead,
} from "../../domain/rules/sarvam-attempt.rules";

export interface ReconcileSarvamLifecycleInput {
  tenantId: string;
  campaignId: string;
  batchId: string;
  leadId: string;
}

export class SarvamLifecycleService {
  private readonly statusReconciler: CampaignStatusReconciler;

  constructor(
    private readonly repo: ISarvamWebhookRepository,
    private readonly logger?: Logger,
    statusReconciler?: CampaignStatusReconciler,
  ) {
    this.statusReconciler =
      statusReconciler ?? new CampaignStatusReconciler(repo, logger);
  }

  /**
   * Reconciles batch and campaign lifecycle after a call attempt has been recorded.
   */
  async reconcileAfterCall(input: ReconcileSarvamLifecycleInput): Promise<void> {
    const { campaignId, batchId } = input;

    if (typeof this.repo.getBatchWithRetryConfig !== "function") {
      return;
    }

    // 1. Fetch batch state and retry configuration
    const batch = await this.repo.getBatchWithRetryConfig(batchId);
    if (!batch) {
      this.logger?.warn("Batch not found during Sarvam lifecycle reconciliation", {
        action: "sarvam_lifecycle.batch_not_found",
        batchId,
      });
      return;
    }

    const campaignStatus = batch.campaign?.status;
    const isCampaignExpired = Boolean(
      batch.campaign?.endTimestamp &&
        new Date().getTime() >= new Date(batch.campaign.endTimestamp).getTime(),
    );
    const isCampaignTerminal =
      campaignStatus === "COMPLETED" ||
      campaignStatus === "CANCELLED" ||
      campaignStatus === "FAILED";

    const isCampaignTerminalOrPaused =
      isCampaignTerminal ||
      campaignStatus === "PAUSED" ||
      isCampaignExpired;

    const isBatchTerminal =
      batch.status === "COMPLETED" ||
      batch.status === "STOPPED" ||
      batch.status === "FAILED";

    // 2. Ensure in-progress state if batch is CREATED, SCHEDULED, or PROCESSING
    // Do NOT reactivate paused, completed, cancelled, or expired campaigns, or terminal batches!
    if (
      batch.status === "CREATED" ||
      batch.status === "SCHEDULED" ||
      batch.status === "PROCESSING"
    ) {
      if (!isCampaignTerminalOrPaused) {
        await this.repo.updateBatchStatus(batchId, "RUNNING");
        const started = await this.repo.markCampaignRunningIfActive(campaignId);
        if (!started) {
          this.logger?.warn("Ignored campaign start on finalized campaign", {
            action: "webhook.sarvam.campaign_start_ignored",
            campaignId,
            batchId,
          });
        }
      }
    }

    // 3. Inspect active work in the batch
    const [activeLeads, activeCalls, callsInBatch] = await Promise.all([
      this.repo.countActiveLeadsInBatch(batchId),
      this.repo.countActiveCallsInBatch(batchId),
      this.repo.getCallsInBatch(batchId),
    ]);

    // Check if any call has pending retries remaining (only if campaign is not expired)
    const pendingRetries =
      !isCampaignExpired &&
      this.hasPendingRetries(callsInBatch);

    // If calls are still active in telephony, allow them to finish
    if (activeCalls > 0) {
      return;
    }

    // If campaign is expired or completed/cancelled/failed, or if batch was already STOPPED or COMPLETED, and all active calls are done:
    const isCampaignTerminalOrExpired =
      isCampaignExpired || isCampaignTerminal;

    if (isCampaignTerminalOrExpired || isBatchTerminal) {
      if (isBatchTerminal) {
        // Late webhooks on an already-terminal batch: do not mutate batch status
        try {
          await this.repo.recalculateCampaignStats(campaignId);
        } catch (statsErr) {
          this.logger?.warn("Failed to recalculate campaign stats", {
            action: "sarvam_lifecycle.stats_recalc_error",
            campaignId,
            error:
              statsErr instanceof Error ? statsErr.message : String(statsErr),
          });
        }
        return;
      }
      // Check if any leads in this batch are in STOPPED state
      const stoppedLeadsCount =
        typeof this.repo.countStoppedLeadsInBatch === "function"
          ? await this.repo.countStoppedLeadsInBatch(batchId)
          : 0;

      const hasUnfinishedWork =
        activeLeads > 0 ||
        pendingRetries ||
        stoppedLeadsCount > 0 ||
        batch.status === "STOPPED";

      if (hasUnfinishedWork) {
        if (
          activeLeads > 0 &&
          typeof this.repo.markPendingLeadsAsStopped === "function"
        ) {
          try {
            await this.repo.markPendingLeadsAsStopped(batchId, "MANUAL");
          } catch (stopErr) {
            this.logger?.warn("Failed to mark pending leads as stopped", {
              action: "sarvam_lifecycle.mark_leads_stopped_error",
              batchId,
              error:
                stopErr instanceof Error ? stopErr.message : String(stopErr),
            });
          }
        }
        // Batch has uncalled or stopped leads: keep/set status to STOPPED (never COMPLETED)
        if (batch.status !== "STOPPED") {
          await this.repo.updateBatchStatus(batchId, "STOPPED", new Date());
          this.logger?.info(
            "Sarvam batch marked as STOPPED due to campaign expiration/termination with unfinished leads",
            {
              action: "sarvam_lifecycle.batch_stopped",
              batchId,
              activeLeads,
              stoppedLeadsCount,
            },
          );
        }
      } else {
        // 100% of leads were genuinely dialed without any stopped leads
        const totalCalls = callsInBatch.length;
        const allFailed = this.areAllLeadsLatestAttemptFailed(callsInBatch);
        const finalBatchStatus: BatchStatus = allFailed ? "FAILED" : "COMPLETED";

        await this.repo.updateBatchStatus(batchId, finalBatchStatus, new Date());
        this.logger?.info("Sarvam batch marked as finished", {
          action: "sarvam_lifecycle.batch_finished",
          batchId,
          finalBatchStatus,
          totalCalls,
        });
      }

      // Reconcile stats without overwriting terminal or paused campaign status
      try {
        await this.repo.recalculateCampaignStats(campaignId);
      } catch (statsErr) {
        this.logger?.warn("Failed to recalculate campaign stats", {
          action: "sarvam_lifecycle.stats_recalc_error",
          campaignId,
          error:
            statsErr instanceof Error ? statsErr.message : String(statsErr),
        });
      }
      return;
    }

    // If campaign is still active and there is active work or pending retries, batch remains RUNNING
    if (activeLeads > 0 || pendingRetries) {
      return;
    }

    // 4. Batch is complete: determine final batch status
    // Rule: If every lead's latest attempt ended in FAILED, mark FAILED; otherwise COMPLETED
    const totalCalls = callsInBatch.length;
    const allFailed = this.areAllLeadsLatestAttemptFailed(callsInBatch);
    const finalBatchStatus: BatchStatus = allFailed ? "FAILED" : "COMPLETED";

    await this.repo.updateBatchStatus(batchId, finalBatchStatus, new Date());
    this.logger?.info("Sarvam batch marked as finished", {
      action: "sarvam_lifecycle.batch_finished",
      batchId,
      finalBatchStatus,
      totalCalls,
    });

    // 5. Reconcile Campaign lifecycle across all its batches using the same
    // decision rule as the Bolna finalizers. CANCELLED, COMPLETED and expired
    // campaigns already returned above; the atomic settle guard also protects
    // against a concurrent finalization.
    await this.statusReconciler.reconcile(campaignId);

    try {
      await this.repo.recalculateCampaignStats(campaignId);
    } catch (statsErr) {
      this.logger?.warn("Failed to recalculate campaign stats", {
        action: "sarvam_lifecycle.stats_recalc_error",
        campaignId,
        error:
          statsErr instanceof Error ? statsErr.message : String(statsErr),
      });
    }
  }

  public areAllLeadsLatestAttemptFailed(
    calls: Array<{
      id: string;
      leadId?: string;
      provider?: VoiceProvider | null;
      status: CallStatus;
      sarvamAttemptId?: string | null;
      callHistory: unknown;
      startedAt?: Date | string | null;
      createdAt?: Date | string | null;
    }>,
  ): boolean {
    if (calls.length === 0) return false;
    const latestByLead = pickLatestAttemptPerLead(calls);
    if (latestByLead.size === 0) return false;
    for (const latest of latestByLead.values()) {
      if (latest.status !== "FAILED") {
        return false;
      }
    }
    return true;
  }

  public hasPendingRetries(
    calls: Array<{
      id: string;
      leadId?: string;
      provider?: VoiceProvider | null;
      status: CallStatus;
      sarvamAttemptId?: string | null;
      callHistory: unknown;
      startedAt?: Date | string | null;
      createdAt?: Date | string | null;
    }>,
  ): boolean {
    const latestByLead = pickLatestAttemptPerLead(calls);

    for (const latest of latestByLead.values()) {
      // Check strictly the lead's highest retry_attempt's next_action_status,
      // even if that attempt itself was COMPLETED (e.g. short_duration_retry).
      if (hasPendingNextActionStatus(latest.nextActionStatus)) {
        return true;
      }
    }

    return false;
  }
}
