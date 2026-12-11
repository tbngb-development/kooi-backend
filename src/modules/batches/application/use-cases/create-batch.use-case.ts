import type { BatchRepository } from "../interfaces/batch-repository.interface";
import type { CampaignRepository } from "../../../campaigns/application/interfaces/campaign-repository.interface";
import type { PlanRepository } from "../../../plans/application/interfaces/plan-repository.interface";
import type { FileStorageProvider } from "../../../../shared/config/external/storage/file-storage.interface";
import type { CreateBatchInput, CreateBatchOutput } from "../dto/batch.dto";
import {
  CampaignNotFoundError,
  MaxActiveCampaignsReachedError,
  RetryConfigNotAllowedError,
} from "../../../campaigns/domain/errors/campaign.errors";
import {
  assertCampaignAcceptsNewBatch,
  reopenCampaignForNewBatchIfNeeded,
} from "../../../campaigns/application/services/campaign-new-batch-guard";
import {
  EmptyFileError,
  NoValidIndianPhonesError,
  AllLeadsDuplicateError,
  BolnaBatchCreationError,
  MaxLeadsPerBatchExceededError,
  BatchOperationError,
} from "../../domain/errors/batch.errors";
import {
  parseLeadBuffer,
  isIndianPhone,
} from "../../../leads/infrastructure/leadParser";
import { normalizePhoneNumber } from "../../../leads/domain/rules/phone.rules";
import {
  deduplicateInFileLeads,
  deduplicateCrossBatchLeads,
} from "../../../leads/domain/rules/lead-dedup.rules";
import { transformToBolnaCSV } from "../../infrastructure/csv-transformer";
import {
  generateBatchDisplayName,
} from "../../domain/rules/bolna-filename.rules";
import { env } from "../../../../shared/config/env";
import { type RetryConfig } from "../../../../shared/types/bolna.types";
import {
  toBolnaISO,
  parseBolnaScheduledTime,
} from "../../../../shared/utils/bolna-date";
import {
  ScheduledCampaignConflictError,
  TenantPlanNotFoundError,
  TrialContactLimitExceededError,
  TrialExpiredError,
} from "../../../plans/domain/errors/plan.errors";
import { type BolnaBatchProvider } from "../interfaces/bolna-batch-provider.interface";
import type { Logger } from "../../../../shared/logging/logger.interface";
import { assertTenantNotFrozen } from "../../../../shared/utils/tenant-freeze.guard";

export class CreateBatchUseCase {
  constructor(
    private readonly batchRepo: BatchRepository,
    private readonly campaignRepo: CampaignRepository,
    private readonly storage: FileStorageProvider,
    private readonly bolnaProvider: BolnaBatchProvider,
    private readonly planRepo: PlanRepository,
    private readonly logger?: Logger,
  ) {}

  async execute(input: CreateBatchInput): Promise<CreateBatchOutput> {
    // ── 0. Workspace Migration Freeze Guard ─────────────────────
    await assertTenantNotFrozen(input.tenantId);

    // 1. Validate campaign and remember whether a guarded reopen is required.
    const { campaign, needsReopen } = await assertCampaignAcceptsNewBatch(
      this.campaignRepo,
      input.tenantId,
      input.campaignId,
    );
    if (!campaign.assistant) throw new CampaignNotFoundError();
    if (campaign.provider === "SARVAM") {
      throw new BatchOperationError(
        "Batch execution for SARVAM campaigns is not supported in Phase 1.",
      );
    }

    // 2. Fetch active tenant plan
    const activePlan = await this.planRepo.getActivePlanForTenant(
      input.tenantId,
    );
    if (!activePlan) throw new TenantPlanNotFoundError(input.tenantId);
    if (activePlan.status === "EXPIRED") {
      throw new TrialExpiredError();
    }

    // ── [FAIL FAST] 3. Validate Plan Caps & Time-Conflicts BEFORE doing any I/O ──
    let targetScheduledDate: Date | null = null;

    if (input.scheduledAt) {
      targetScheduledDate = new Date(input.scheduledAt);
      if (isNaN(targetScheduledDate.getTime())) {
        throw new BatchOperationError("Invalid scheduled time format.");
      }
      if (targetScheduledDate.getTime() < Date.now()) {
        throw new BatchOperationError("Scheduled time must be in the future.");
      }

      if (
        activePlan &&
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
            {
              hour: "2-digit",
              minute: "2-digit",
            },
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
        activePlan?.maxActiveCampaigns !== null &&
        activePlan?.maxActiveCampaigns !== undefined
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

    // 4. Parse file
    const { rows } = parseLeadBuffer(input.fileBuffer, input.fileName);
    if (rows.length === 0) throw new EmptyFileError();

    // 5. Filter + normalize Indian phones
    const validRows = rows
      .filter((r) => r.phone && r.phone.trim() !== "")
      .map((r) => ({ ...r, phone: normalizePhoneNumber(r.phone) }))
      .filter((r) => isIndianPhone(r.phone));

    if (validRows.length === 0) throw new NoValidIndianPhonesError();

    // 6. In-file dedup
    const { uniqueRows } = deduplicateInFileLeads(validRows);

    // 7. Cross-batch dedup
    let newLeads = uniqueRows;
    if (!env.skipCrossBatchDedup) {
      const phones = uniqueRows.map((r) => r.phone);
      const existingPhones = await this.batchRepo.findExistingPhones(
        input.campaignId,
        phones,
      );
      newLeads = deduplicateCrossBatchLeads(
        uniqueRows,
        existingPhones,
      ).newLeads;
    }

    if (newLeads.length === 0) throw new AllLeadsDuplicateError();

    // 8. Enforce maxLeadsPerBatch limit (null = unlimited)
    if (
      activePlan &&
      activePlan.maxLeadsPerBatch !== null &&
      activePlan.maxLeadsPerBatch !== undefined
    ) {
      if (newLeads.length > activePlan.maxLeadsPerBatch) {
        throw new MaxLeadsPerBatchExceededError(
          activePlan.maxLeadsPerBatch,
          newLeads.length,
        );
      }
    }

    // 8b. Enforce trial contact limit (null = unlimited)
    if (
      activePlan.isTrial &&
      activePlan.contactLimit !== null &&
      activePlan.contactLimit !== undefined
    ) {
      const currentUsed = activePlan.contactsUsed ?? 0;
      if (currentUsed + newLeads.length > activePlan.contactLimit) {
        throw new TrialContactLimitExceededError(
          activePlan.contactLimit,
          currentUsed,
          newLeads.length,
        );
      }
    }

    // 9. Resolve retry config + enforce plan retryAutomation capability
    let resolvedRetryConfig: RetryConfig | undefined =
      (input.retryConfig as RetryConfig | undefined) ??
      (campaign.defaultRetryConfig as RetryConfig | null) ??
      undefined;

    if (resolvedRetryConfig?.enabled) {
      const retryAllowed = activePlan?.retryAutomation ?? false;
      if (!retryAllowed) {
        if (input.retryConfig?.enabled) {
          throw new RetryConfigNotAllowedError();
        }
        resolvedRetryConfig = undefined;
      }
    }

    // 10. Create batch initially as CREATED
    const batch = await this.batchRepo.create({
      name: input.name ?? null,
      campaignId: input.campaignId,
      tenantId: input.tenantId,
      provider: campaign.provider ?? "BOLNA",
      fileName: input.fileName,
      totalLeads: newLeads.length,
      retryConfig: resolvedRetryConfig,
      termsAccepted: true,
      termsAcceptedAt: new Date(),
      termsVersion: input.termsVersion,
    });

    await this.batchRepo.createLeads(
      newLeads.map((row) => ({
        name: row.name,
        phone: row.phone,
        email: row.email,
        company: row.company,
        tenantId: input.tenantId,
        campaignId: input.campaignId,
        batchId: batch.id,
        metadata: row as Record<string, unknown>,
      })),
    );

    if (activePlan.isTrial) {
      await this.planRepo.incrementContactsUsed(input.tenantId, newLeads.length);
    }

    // 11. Upload original file to Cloudinary reference
    let originalFileUrl: string | undefined;
    try {
      originalFileUrl = await this.storage.uploadBuffer(
        input.fileBuffer,
        `original-${input.fileName}`,
        `kooi/${input.tenantId}/campaigns/${input.campaignId}/batches/${batch.id}`,
      );
    } catch (err) {
      this.logger?.error("Original file upload failed", err, {
        action: "batch.create.upload_failed",
        tenantId: input.tenantId,
        batchId: batch.id,
      });
    }

    // 12. Transform to Bolna CSV in memory
    const campaignVariables =
      (campaign.variables as Record<string, string>) ?? {};
    const { transformedBuffer, validCount, filteredOutCount } =
      transformToBolnaCSV(newLeads, campaignVariables);

    // 13. Send transformed buffer to Bolna API
    let bolnaBatchId: string | undefined;
    const webhookUrl = env.webhook.baseUrl
      ? `${env.webhook.baseUrl}/api/webhooks/bolna-batch`
      : undefined;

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
    const bolnaFileName = `${autoBatchName}.csv`;

    try {
      const result = await this.bolnaProvider.createBatch(input.tenantId, {
        agentId: campaign.assistant.platformAgent.bolnaId,
        csvBuffer: transformedBuffer,
        fileName: bolnaFileName,
        retryConfig: resolvedRetryConfig,
        webhookUrl,
      });
      bolnaBatchId = result.batch_id;
    } catch (err) {
      await this.batchRepo.update(batch.id, { status: "FAILED" });
      throw new BolnaBatchCreationError(
        err instanceof Error ? err.message : String(err),
      );
    }

    // 14. If scheduledAt or runImmediately is set, schedule batch directly at Bolna
    let finalStatus: "CREATED" | "RUNNING" | "SCHEDULED" = "CREATED";
    let bolnaScheduledAt: Date | null = null;
    let localScheduledAt: Date | null = null;

    if (targetScheduledDate || input.runImmediately) {
      try {
        const scheduleTimeISO = toBolnaISO(targetScheduledDate ?? new Date());
        const scheduleRes = await this.bolnaProvider.scheduleBatch(
          input.tenantId,
          bolnaBatchId,
          scheduleTimeISO,
        );

        const parsedTimeStr = parseBolnaScheduledTime(scheduleRes.state);
        bolnaScheduledAt = parsedTimeStr ? new Date(parsedTimeStr) : null;
        localScheduledAt = targetScheduledDate ?? new Date();
        finalStatus = input.runImmediately ? "RUNNING" : "SCHEDULED";
      } catch (err) {
        await this.batchRepo.update(batch.id, { status: "FAILED" });
        throw new BolnaBatchCreationError(
          `Batch created but activation failed: ${err instanceof Error ? err.message : String(err)}`,
        );
      }
    }

    // 15. Complete the batch creation and apply transitions
    const updatedBatch = await this.batchRepo.update(batch.id, {
      name: resolvedName,
      bolnaBatchId,
      originalFileUrl,
      status: finalStatus,
      scheduledAt: localScheduledAt,
      bolnaScheduledAt,
    });

    // 16. Preserve the DRAFT start path; reopen a normal terminal campaign
    // only for this explicit new batch.
    if (input.runImmediately && campaign.status === "DRAFT") {
      await this.campaignRepo.updateStatus(input.campaignId, "RUNNING", {
        startedAt: new Date(),
      });
    } else {
      await reopenCampaignForNewBatchIfNeeded(
        this.campaignRepo,
        input.tenantId,
        input.campaignId,
        needsReopen,
        campaign.startedAt ? null : new Date(),
      );
    }

    this.logger?.info("Batch created", {
      action: "batch.create",
      tenantId: input.tenantId,
      provider: campaign.provider ?? "BOLNA",
      campaignId: input.campaignId,
      batchId: batch.id,
      bolnaBatchId,
      totalLeads: newLeads.length,
      status: finalStatus,
    });

    // Generate readable response helper string for UI
    let message = "Batch uploaded and staged successfully.";
    if (input.runImmediately) {
      message = "Batch uploaded and processing started immediately.";
    } else if (targetScheduledDate) {
      const runsAt = (bolnaScheduledAt ?? targetScheduledDate).toLocaleString(
        "en-IN",
        {
          dateStyle: "medium",
          timeStyle: "short",
        },
      );
      message = `Batch scheduled successfully to start around ${runsAt}.`;
    }

    return {
      batch: updatedBatch as unknown as Record<string, unknown>,
      stats: {
        totalRows: rows.length,
        validIndian: validCount,
        filteredNonIndian: filteredOutCount,
        imported: newLeads.length,
      },
      message,
    };
  }
}
