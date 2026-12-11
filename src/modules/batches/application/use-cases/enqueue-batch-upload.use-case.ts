import type { BatchRepository } from "../interfaces/batch-repository.interface";
import type { CampaignRepository } from "../../../campaigns/application/interfaces/campaign-repository.interface";
import type { PlanRepository } from "../../../plans/application/interfaces/plan-repository.interface";
import type { FileStorageProvider } from "../../../../shared/config/external/storage/file-storage.interface";
import type { Logger } from "../../../../shared/logging/logger.interface";
import type { CreateBatchInput, BatchRetryConfig } from "../dto/batch.dto";
import type { TenantNameRepository } from "../interfaces/tenant-name-repository.interface";
import type {
  IDiscordEventsPublisher,
  DiscordEvent,
} from "../../../../shared/config/external/notifications/discordevents-publisher";
import { noopDiscordEventsPublisher } from "../../../../shared/config/external/notifications/discordevents-publisher";
import {
  CampaignNotFoundError,
  MaxActiveCampaignsReachedError,
  RetryConfigNotAllowedError,
} from "../../../campaigns/domain/errors/campaign.errors";
import { resolveSarvamCampaignRetry } from "../../../sarvam-agents/domain/rules/sarvam-retry-config.rules";
import type {
  SarvamCampaignRetryOverride,
  SarvamRetryConfig,
} from "../../../sarvam-agents/domain/types/sarvam-agent.types";
import {
  assertCampaignAcceptsNewBatch,
  reopenCampaignForNewBatchIfNeeded,
} from "../../../campaigns/application/services/campaign-new-batch-guard";
import {
  EmptyFileError,
  BatchOperationError,
} from "../../domain/errors/batch.errors";
import {
  ScheduledCampaignConflictError,
  TenantPlanNotFoundError,
  TrialContactLimitExceededError,
  TrialExpiredError,
} from "../../../plans/domain/errors/plan.errors";
import { getQueue } from "../../../../shared/config/external/queue/queue.factory";
import { generateBatchDisplayName } from "../../domain/rules/bolna-filename.rules";

export interface EnqueueBatchResult {
  batchId: string;
  status: string;
  message: string;
}

export class EnqueueBatchUploadUseCase {
  private readonly log: Logger | undefined;

  constructor(
    private readonly batchRepo: BatchRepository,
    private readonly campaignRepo: CampaignRepository,
    private readonly planRepo: PlanRepository,
    private readonly storage: FileStorageProvider,
    logger?: Logger,
    private readonly tenantNameRepo?: TenantNameRepository,
    private readonly notifications: IDiscordEventsPublisher = noopDiscordEventsPublisher,
  ) {
    this.log = logger?.child({ component: "EnqueueBatchUpload" });
  }

  async execute(input: CreateBatchInput): Promise<EnqueueBatchResult> {
    // 1. Validate campaign and decide whether an explicit reopen is needed.
    const { campaign, needsReopen } = await assertCampaignAcceptsNewBatch(
      this.campaignRepo,
      input.tenantId,
      input.campaignId,
    );
    if (campaign.provider === "SARVAM") {
      if (!campaign.sarvamAgentId && !campaign.sarvamAgent) {
        throw new CampaignNotFoundError();
      }
    } else {
      if (!campaign.assistant) throw new CampaignNotFoundError();
    }

    // 2. Validate active plan
    const activePlan = await this.planRepo.getActivePlanForTenant(
      input.tenantId,
    );
    if (!activePlan) throw new TenantPlanNotFoundError(input.tenantId);
    if (activePlan.status === "EXPIRED") {
      throw new TrialExpiredError();
    }
    if (
      activePlan.isTrial &&
      activePlan.contactLimit !== null &&
      activePlan.contactLimit !== undefined
    ) {
      const currentUsed = activePlan.contactsUsed ?? 0;
      if (currentUsed >= activePlan.contactLimit) {
        throw new TrialContactLimitExceededError(
          activePlan.contactLimit,
          currentUsed,
          1,
        );
      }
    }

    // 3. Validate file
    if (!input.fileBuffer || input.fileBuffer.length === 0) {
      throw new EmptyFileError();
    }

    // 3.5 Validate & resolve batch retryConfig (Sarvam & Bolna)
    const retryAllowed = activePlan.retryAutomation ?? false;
    let persistedBatchRetryConfig: BatchRetryConfig | undefined = input.retryConfig;
    let jobRetryConfig: BatchRetryConfig | null = input.retryConfig ?? null;

    if (campaign.provider === "SARVAM") {
      if (input.retryConfig !== undefined) {
        const requestedSarvamRetry =
          input.retryConfig as unknown as SarvamCampaignRetryOverride;
        if (!retryAllowed && requestedSarvamRetry.enabled) {
          throw new RetryConfigNotAllowedError();
        }
        const resolved = resolveSarvamCampaignRetry(
          (campaign.defaultRetryConfig as unknown as SarvamRetryConfig) ?? {
            max_retries: 0,
          },
          requestedSarvamRetry,
          retryAllowed,
        );
        persistedBatchRetryConfig = resolved.persistedConfig;
        jobRetryConfig = resolved.persistedConfig;
      } else {
        persistedBatchRetryConfig =
          (campaign.defaultRetryConfig as unknown as
            | SarvamCampaignRetryOverride
            | undefined) ?? undefined;
        jobRetryConfig = null;
      }
    } else if (input.retryConfig) {
      if (!retryAllowed && (input.retryConfig as { enabled?: boolean }).enabled) {
        throw new RetryConfigNotAllowedError();
      }
      if (!retryAllowed) {
        persistedBatchRetryConfig = undefined;
        jobRetryConfig = null;
      }
    }

    // 4. Fast-fail plan cap checks
    // eslint-disable-next-line no-useless-assignment
    let targetScheduledDate: Date | null = null;

    if (input.scheduledAt) {
      targetScheduledDate = new Date(input.scheduledAt);
      if (isNaN(targetScheduledDate.getTime())) {
        throw new BatchOperationError(
          "The scheduled date and time format is invalid. Please select a valid future date.",
        );
      }
      if (targetScheduledDate.getTime() < Date.now()) {
        throw new BatchOperationError(
          "The scheduled time must be in the future. Please select a later time.",
        );
      }
      if (
        activePlan.maxActiveCampaigns !== null &&
        activePlan.maxActiveCampaigns !== undefined
      ) {
        const conflictCount =
          await this.planRepo.countConcurrentCampaignsAtTime(
            input.tenantId,
            targetScheduledDate,
            input.campaignId,
          );
        if (conflictCount >= activePlan.maxActiveCampaigns) {
          const formattedTime = targetScheduledDate.toLocaleTimeString(
            "en-IN",
            { hour: "2-digit", minute: "2-digit" },
          );
          throw new ScheduledCampaignConflictError(
            formattedTime,
            activePlan.maxActiveCampaigns,
          );
        }
      }
    } else if (input.runImmediately) {
      if (
        campaign.status !== "RUNNING" &&
        activePlan.maxActiveCampaigns !== null &&
        activePlan.maxActiveCampaigns !== undefined
      ) {
        const runningCount = await this.planRepo.countRunningCampaigns(
          input.tenantId,
        );
        if (runningCount >= activePlan.maxActiveCampaigns) {
          throw new MaxActiveCampaignsReachedError(
            activePlan.maxActiveCampaigns,
          );
        }
      }
    }

    // 5. Per-tenant concurrency guard
    const queue = getQueue("batch-processing");
    const activeJobs = await queue.getJobs(["active", "waiting"]);
    const tenantJobCount = activeJobs.filter(
      (j) => j.data.tenantId === input.tenantId,
    ).length;

    if (tenantJobCount >= 2) {
      throw new BatchOperationError(
        "You already have 2 uploads in progress. Please wait for them to finish before uploading another file.",
      );
    }

    // 6. Upload raw CSV to Cloudinary
    const rawFileUrl = await this.storage.uploadBuffer(
      input.fileBuffer,
      `raw-${input.fileName}`,
      `kooi/${input.tenantId}/campaigns/${input.campaignId}/batches/raw`,
    );

    // 7. Create batch record with PROCESSING status
    const batch = await this.batchRepo.create({
      name: input.name ?? null,
      campaignId: input.campaignId,
      tenantId: input.tenantId,
      provider: campaign.provider ?? "BOLNA",
      fileName: input.fileName,
      totalLeads: 0,
      retryConfig: persistedBatchRetryConfig,
      termsAccepted: input.termsAccepted,
      termsAcceptedAt: new Date(),
      termsVersion: input.termsVersion,
    });

    // Explicit new batch work reopens a normal terminal campaign only through
    // the atomic guard. Enforcement-stopped and cancelled campaigns were
    // rejected above.
    const reopened = await reopenCampaignForNewBatchIfNeeded(
      this.campaignRepo,
      input.tenantId,
      campaign.id,
      needsReopen,
      campaign.startedAt ? null : new Date(),
    );
    if (reopened) {
      this.log?.info("Reactivated campaign on new batch upload", {
        action: "campaign.reactivate",
        campaignId: campaign.id,
        previousStatus: campaign.status,
        newStatus: "RUNNING",
      });
    }

    // Auto-generate standardized batch name if not explicitly provided
    const sequenceNumber = await this.batchRepo.getBatchSequenceNumber(
      input.campaignId,
      batch.id,
    );
    const autoBatchName = generateBatchDisplayName({
      sequenceNumber,
      batchId: batch.id,
      campaignName: campaign.name,
      campaignId: input.campaignId,
    });
    const resolvedName = input.name?.trim() || autoBatchName;
    const isManualBatch = input.fileName.startsWith("batch-manual-");
    const finalFileName = isManualBatch ? `${autoBatchName}.csv` : input.fileName;

    // Set status to PROCESSING and store raw file URL
    await this.batchRepo.update(batch.id, {
      name: resolvedName,
      fileName: finalFileName,
      status: "PROCESSING",
    });
    await this.batchRepo.updateRawFileUrl(batch.id, rawFileUrl);

    // 8. Enqueue the heavy processing job
    const resolvedScheduledAt = input.scheduledAt ?? (input.runImmediately ? new Date().toISOString() : null);

    await queue.add(
      "process-batch",
      {
        batchId: batch.id,
        tenantId: input.tenantId,
        campaignId: input.campaignId,
        rawFileUrl,
        fileName: finalFileName,
        scheduledAt: resolvedScheduledAt,
        runImmediately: input.runImmediately ?? false,
        retryConfig: jobRetryConfig,
        termsVersion: input.termsVersion,
      },
      {
        jobId: `batch:${batch.id}`,
        priority: 1,
      },
    );

    // Notify internal ops channel (non-fatal — Discord is a notification
    // surface only and must never block a batch upload).
    await this.publishBatchUploaded(batch, resolvedName, campaign);

    this.log?.info("Batch enqueued for processing", {
      action: "batch.enqueue",
      batchId: batch.id,
      tenantId: input.tenantId,
      campaignId: input.campaignId,
      fileName: input.fileName,
      fileSizeBytes: input.fileBuffer.length,
    });

    return {
      batchId: batch.id,
      status: "PROCESSING",
      message:
        "Your file is being processed. You'll see the leads appear shortly.",
    };
  }

  /**
   * Emits the v1 `batch.uploaded` event. Only operational allow-listed fields
   * are included — no phone numbers, CSV contents, or raw file URLs. The
   * deterministic eventId lets the notification service dedupe replays.
   */
  private async publishBatchUploaded(
    batch: { id: string; createdAt?: Date },
    batchName: string,
    campaign: {
      id: string;
      tenantId: string;
      name?: string | null;
      provider?: string | null;
    },
  ): Promise<void> {
    try {
      const tenantName =
        (await this.tenantNameRepo?.getNameById(campaign.tenantId)) ??
        campaign.tenantId;

      const event: DiscordEvent = {
        eventId: `batch.uploaded:${batch.id}:created`,
        eventType: "batch.uploaded",
        eventVersion: 1,
        occurredAt: (batch.createdAt ?? new Date()).toISOString(),
        tenantId: campaign.tenantId,
        source: "kooi-backend",
        data: {
          tenantName,
          tenantId: campaign.tenantId,
          campaignId: campaign.id,
          campaignName: campaign.name || campaign.id,
          batchId: batch.id,
          batchName,
          status: "PROCESSING",
          provider: campaign.provider === "SARVAM" ? "SARVAM" : "BOLNA",
          dashboardPath: `/campaigns/${campaign.id}/batches`,
        },
      };

      await this.notifications.publish(event);
    } catch (error) {
      this.log?.error("failed to publish batch.uploaded event", error, {
        action: "notification.publish_failed",
        tenantId: campaign.tenantId,
        campaignId: campaign.id,
        batchId: batch.id,
      });
    }
  }
}
