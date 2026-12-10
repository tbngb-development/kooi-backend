// modules/batches/infrastructure/jobs/batch-processing.worker.ts

import type { Job } from "bull";
import type { BatchRepository } from "../../application/interfaces/batch-repository.interface";
import type { CampaignRepository } from "../../../campaigns/application/interfaces/campaign-repository.interface";
import type { PlanRepository } from "../../../plans/application/interfaces/plan-repository.interface";
import type { BolnaBatchProvider } from "../../application/interfaces/bolna-batch-provider.interface";
import type { ISarvamCohortClient } from "../../application/interfaces/sarvam-cohort-client.interface";
import type {
  ISarvamCampaignClient,
  SarvamCampaignAppConfig,
} from "../../../campaigns/infrastructure/clients/sarvam-campaign.client";
import type { ISarvamApiKeyEncryptionService } from "../../../sarvam-api-keys/application/interfaces/sarvam-api-key-encryption.interface";
import type { FileStorageProvider } from "../../../../shared/config/external/storage/file-storage.interface";
import { SarvamCohortTransformer } from "../sarvam-cohort-transformer";
import type {
  SarvamAgentVariable,
  SarvamCampaignRetryOverride,
  WelcomeMessageConfig,
} from "../../../sarvam-agents/domain/types/sarvam-agent.types";
import {
  areSarvamRetryConfigsEqual,
  sanitizeSarvamRetryConfigForProvider,
} from "../../../sarvam-agents/domain/rules/sarvam-retry-config.rules";
import { mapSarvamCampaignStatusToKooi } from "../../../campaigns/domain/rules/sarvam-status-mapper";
import type { BatchRetryConfig } from "../../application/dto/batch.dto";
import type { LeadBatchEntityData } from "../../domain/entities/lead-batch.entity";
import type { PendingLeadRow } from "../../application/interfaces/batch-repository.interface";
import type { Logger } from "../../../../shared/logging/logger.interface";
import {
  parseLeadBuffer,
  isIndianPhone,
  type LeadRow,
} from "../../../leads/infrastructure/leadParser";
import { normalizePhoneNumber } from "../../../leads/domain/rules/phone.rules";
import {
  deduplicateInFileLeads,
  deduplicateCrossBatchLeads,
} from "../../../leads/domain/rules/lead-dedup.rules";
import { transformToBolnaCSV } from "../csv-transformer";
import { generateBolnaBatchFilename } from "../../domain/rules/bolna-filename.rules";
import { env } from "../../../../shared/config/env";
import {
  toBolnaISO,
  parseBolnaScheduledTime,
} from "../../../../shared/utils/bolna-date";
import { HttpStatus } from "../../../../shared/constants/http-status";
import type { RetryConfig } from "../../../../shared/types/bolna.types";
import { toUserFriendlyError } from "../../domain/rules/batch-error-messages";
import { AppError } from "../../../../shared/errors/app.error";
import axios from "axios";
import { assertTenantNotFrozen } from "../../../../shared/utils/tenant-freeze.guard";
import type { IPhoneNumberRepository } from "../../../phone-numbers/application/interfaces/phone-number-repository.interface";
import type { TenantNameRepository } from "../../application/interfaces/tenant-name-repository.interface";
import type {
  IDiscordEventsPublisher,
  DiscordEvent,
} from "../../../../shared/config/external/notifications/discordevents-publisher";
import { noopDiscordEventsPublisher } from "../../../../shared/config/external/notifications/discordevents-publisher";
import {
  assertCampaignAcceptsNewBatch,
  reopenCampaignForNewBatchIfNeeded,
} from "../../../campaigns/application/services/campaign-new-batch-guard";
import type { CallingWindowService } from "../../../campaigns/application/services/calling-window.service";
import { assertNewDialAllowed } from "../../application/services/new-dial-window.guard";

export interface BatchJobData {
  batchId: string;
  tenantId: string;
  campaignId: string;
  rawFileUrl: string;
  fileName: string;
  scheduledAt: string | null;
  runImmediately: boolean;
  retryConfig: BatchRetryConfig | null;
  termsVersion: string;
}

export interface CampaignLockProvider {
  acquire(key: string, token: string, ttlMs: number): Promise<boolean>;
  release(key: string, token: string): Promise<void>;
}

const CHUNK_SIZE = 500;
const NON_RETRYABLE_PROVIDER_STATUS_CODES = new Set([400, 401, 403, 404, 422]);

function isNonRetryableProviderError(err: unknown): boolean {
  return (
    err instanceof AppError &&
    NON_RETRYABLE_PROVIDER_STATUS_CODES.has(err.statusCode)
  );
}

/**
 * Strips URLs, long digit sequences (phones), and truncates raw provider errors
 * so Discord operational alerts never carry contact PII or file URLs.
 */
function sanitizeProviderErrorForNotification(raw: string): string {
  return raw
    .replace(/https?:\/\/\S+/gi, "[REDACTED_URL]")
    .replace(/\+?\d[\d\s-]{8,}\d/g, "[REDACTED_PHONE]")
    .slice(0, 400);
}

export class BatchProcessingWorker {
  private readonly log: Logger | undefined;

  private readonly sarvamCohortTransformer: SarvamCohortTransformer;

  constructor(
    private readonly batchRepo: BatchRepository,
    private readonly campaignRepo: CampaignRepository,
    private readonly planRepo: PlanRepository,
    private readonly bolnaProvider: BolnaBatchProvider,
    private readonly phoneNumberRepo: IPhoneNumberRepository,
    private readonly sarvamCohortClient?: ISarvamCohortClient,
    private readonly sarvamEncryptionService?: ISarvamApiKeyEncryptionService,
    private readonly storage?: FileStorageProvider,
    logger?: Logger,
    private readonly tenantNameRepo?: TenantNameRepository,
    private readonly notifications: IDiscordEventsPublisher = noopDiscordEventsPublisher,
    private readonly callingWindowService?: CallingWindowService,
    private readonly sarvamCampaignClient?: ISarvamCampaignClient,
    private readonly campaignLockProvider?: CampaignLockProvider,
  ) {
    this.log = logger?.child({ component: "BatchProcessingWorker" });
    this.sarvamCohortTransformer = new SarvamCohortTransformer();
  }

  async process(job: Job<BatchJobData>): Promise<void> {
    const {
      batchId,
      tenantId,
      campaignId,
      rawFileUrl,
      fileName,
      scheduledAt,
      runImmediately,
      retryConfig,
    } = job.data;

    await assertTenantNotFrozen(tenantId);

    const existingBatch = await this.batchRepo.findById(
      tenantId,
      campaignId,
      batchId,
    );
    if (!existingBatch) {
      this.log?.warn(
        "Batch was deleted before processing started, aborting job",
        { action: "batch.worker.aborted_missing", batchId, tenantId },
      );
      return;
    }

    let currentStage: "PARSING" | "STORING" | "SYNCING" | "FINALIZING" =
      "PARSING";
    let inProviderPhase = false;
    let resolvedProvider: "BOLNA" | "SARVAM" =
      existingBatch.provider === "SARVAM" ? "SARVAM" : "BOLNA";

    try {
      // ── STAGE 1: PARSE & VALIDATE ──────────────────────────────
      await this.batchRepo.updateProgress(batchId, "PARSING", 5);

      const fileResponse = await axios.get(rawFileUrl, {
        responseType: "arraybuffer",
        headers: { "Accept-Encoding": "identity" },
        timeout: 30_000,
      });
      const fileBuffer = Buffer.from(fileResponse.data);

      await this.batchRepo.updateProgress(batchId, "PARSING", 10);

      const { rows } = parseLeadBuffer(fileBuffer, fileName);
      const totalUploadedRows = rows.length;
      if (rows.length === 0) {
        await this.failBatch(
          tenantId,
          batchId,
          campaignId,
          "Uploaded file contains no data rows.",
        );
        return;
      }

      const normalizedRows = rows
        .filter((r) => r.phone && r.phone.trim() !== "")
        .map((r) => ({
          ...r,
          phone: normalizePhoneNumber(r.phone),
        }));

      const validRows = normalizedRows.filter((r) => isIndianPhone(r.phone));

      if (validRows.length === 0) {
        await this.failBatch(
          tenantId,
          batchId,
          campaignId,
          "No valid contact numbers found in the uploaded file.",
        );
        return;
      }

      const { uniqueRows } = deduplicateInFileLeads(validRows);

      await this.batchRepo.updateProgress(batchId, "PARSING", 20);

      let newLeads = uniqueRows;
      if (!env.skipCrossBatchDedup) {
        const phones = uniqueRows.map((r) => r.phone);
        const existingPhones = new Set<string>();

        for (let i = 0; i < phones.length; i += 1000) {
          const chunk = phones.slice(i, i + 1000);
          const existing = await this.batchRepo.findExistingPhones(
            campaignId,
            chunk,
            batchId,
          );
          existing.forEach((p) => existingPhones.add(p));
        }

        newLeads = deduplicateCrossBatchLeads(
          uniqueRows,
          existingPhones,
        ).newLeads;
      }

      // ── EARLY EXIT ON 100% DUPLICATES ─────────────────────────
      if (newLeads.length === 0) {
        await this.failBatch(
          tenantId,
          batchId,
          campaignId,
          `All ${uniqueRows.length} lead(s) are duplicates of existing leads in this campaign.`,
        );
        return;
      }

      const activePlan = await this.planRepo.getActivePlanForTenant(tenantId);
      if (activePlan?.status === "EXPIRED") {
        await this.failBatch(
          tenantId,
          batchId,
          campaignId,
          "Your free trial has expired. Historical data remains accessible, but uploading new leads requires an active plan.",
        );
        return;
      }

      if (
        activePlan &&
        activePlan.maxLeadsPerBatch !== null &&
        activePlan.maxLeadsPerBatch !== undefined &&
        newLeads.length > activePlan.maxLeadsPerBatch
      ) {
        await this.failBatch(
          tenantId,
          batchId,
          campaignId,
          `Batch exceeds plan limit of ${activePlan.maxLeadsPerBatch} leads per batch (${newLeads.length} found).`,
        );
        return;
      }

      if (
        activePlan &&
        activePlan.isTrial &&
        activePlan.contactLimit !== null &&
        activePlan.contactLimit !== undefined
      ) {
        const currentUsed = activePlan.contactsUsed ?? 0;
        const remaining = Math.max(0, activePlan.contactLimit - currentUsed);
        if (newLeads.length > remaining) {
          await this.failBatch(
            tenantId,
            batchId,
            campaignId,
            `Trial contact limit exceeded: Batch contains ${newLeads.length} valid lead(s), but your trial has only ${remaining} remaining contact allowance (${currentUsed} of ${activePlan.contactLimit} used). Upload rejected.`,
          );
          return;
        }
      }

      await this.batchRepo.updateProgress(batchId, "PARSING", 30);

      // ── STAGE 2: STORE & REASSIGN LEADS ─────────────────────────
      currentStage = "STORING";
      await this.batchRepo.updateProgress(batchId, "STORING", 35);

      const existingBatchPhones =
        typeof this.batchRepo.findPhonesInBatch === "function"
          ? await this.batchRepo.findPhonesInBatch(batchId)
          : new Set<string>();
      const leadsToInsert =
        existingBatchPhones.size > 0
          ? newLeads.filter((r) => !existingBatchPhones.has(r.phone))
          : newLeads;

      for (let i = 0; i < leadsToInsert.length; i += CHUNK_SIZE) {
        const chunk = leadsToInsert.slice(i, i + CHUNK_SIZE);
        await this.batchRepo.createLeads(
          chunk.map((row) => ({
            name: row.name,
            phone: row.phone,
            email: row.email,
            company: row.company,
            tenantId,
            campaignId,
            batchId,
            metadata: row as Record<string, unknown>,
          })),
        );

        const progress = 35 + Math.round((i / leadsToInsert.length) * 15);
        await this.batchRepo.updateProgress(batchId, "STORING", progress);
      }

      if (activePlan && activePlan.isTrial && leadsToInsert.length > 0) {
        await this.planRepo.incrementContactsUsed(
          tenantId,
          leadsToInsert.length,
        );
      }

      if (env.skipCrossBatchDedup) {
        const allPhones = newLeads.map((r) => r.phone);
        for (let i = 0; i < allPhones.length; i += 1000) {
          const chunk = allPhones.slice(i, i + 1000);
          await this.batchRepo.reassignCampaignLeadsToBatch(
            campaignId,
            batchId,
            chunk,
          );
        }
      }

      const pendingLeads = await this.batchRepo.findPendingLeads(batchId);
      const totalAvailable = pendingLeads.length;

      if (totalAvailable === 0) {
        await this.failBatch(
          tenantId,
          batchId,
          campaignId,
          "No valid leads available to process in this batch.",
        );
        return;
      }

      await this.batchRepo.updateProgress(batchId, "STORING", 60);

      // ── STAGE 3: BOLNA SYNC ─────────────────────────────────────
      currentStage = "SYNCING";
      await this.batchRepo.updateProgress(batchId, "SYNCING", 65);

      const campaign = await this.campaignRepo.findByIdWithRelations(
        tenantId,
        campaignId,
      );
      if (!campaign) {
        await this.failBatch(
          tenantId,
          batchId,
          campaignId,
          "Campaign was deleted during processing.",
        );
        return;
      }

      resolvedProvider = campaign.provider === "SARVAM" ? "SARVAM" : "BOLNA";

      if (campaign.provider === "SARVAM") {
        inProviderPhase = true;
        await this.processSarvamCohortSync({
          campaign,
          batchId,
          tenantId,
          campaignId,
          fileName,
          scheduledAt,
          runImmediately,
          retryConfig,
          pendingLeads,
          existingBatch,
          uploadStats: { totalRows: totalUploadedRows },
        });
        inProviderPhase = false;
        return;
      }

      // Explicit work on an existing campaign must not proceed when that
      // campaign has become permanently terminal (cancelled, ended, or stopped
      // by credit enforcement) while the upload was queued.
      try {
        await assertCampaignAcceptsNewBatch(
          this.campaignRepo,
          tenantId,
          campaignId,
          campaign,
        );
      } catch (err) {
        await this.failBatch(
          tenantId,
          batchId,
          campaignId,
          err instanceof Error ? err.message : String(err),
        );
        return;
      }

      if (!campaign.assistant) {
        await this.failBatch(
          tenantId,
          batchId,
          campaignId,
          "Campaign assistant is not configured or missing.",
        );
        return;
      }

      const leadsForBolna: LeadRow[] = pendingLeads.map((l) => ({
        ...(l.metadata as Record<string, unknown>),
        phone: l.phone,
        name: l.name,
        email: l.email ?? undefined,
        company: l.company ?? undefined,
      }));

      const campaignVariables =
        (campaign.variables as Record<string, string>) ?? {};
      const { transformedBuffer } = transformToBolnaCSV(
        leadsForBolna,
        campaignVariables,
      );

      await this.batchRepo.updateProgress(batchId, "SYNCING", 75);

      const webhookUrl = env.webhook.baseUrl
        ? `${env.webhook.baseUrl}/api/webhooks/bolna-batch`
        : undefined;

      const outboundPhones =
        await this.phoneNumberRepo.findOutboundPhoneNumbers(tenantId);

      if (outboundPhones.length > 0) {
        this.log?.info("Using tenant outbound phone numbers", {
          action: "batch.worker.outbound_phones",
          batchId,
          tenantId,
          count: outboundPhones.length,
        });
      }

      const sequenceNumber = await this.batchRepo.getBatchSequenceNumber(
        campaignId,
        batchId,
      );
      const bolnaFileName = generateBolnaBatchFilename({
        sequenceNumber,
        batchId,
        campaignName: campaign.name,
        campaignId,
      });

      this.log?.info("Uploading batch CSV to Bolna", {
        action: "batch.worker.bolna_upload",
        batchId,
        campaignId,
        sequenceNumber,
        bolnaFileName,
      });

      inProviderPhase = true;
      const bolnaResult = await this.bolnaProvider.createBatch(tenantId, {
        agentId: campaign.assistant.platformAgent.bolnaId,
        csvBuffer: transformedBuffer,
        fileName: bolnaFileName,
        retryConfig: (retryConfig as RetryConfig | null) ?? undefined,
        fromPhoneNumbers:
          outboundPhones.length > 0 ? outboundPhones : undefined,
        webhookUrl,
      });

      const bolnaBatchId = bolnaResult.batch_id;
      await this.batchRepo.updateProgress(batchId, "SYNCING", 85);

      // ── STAGE 4: FINALIZE ──────────────────────────────────────
      currentStage = "FINALIZING";
      await this.batchRepo.updateProgress(batchId, "FINALIZING", 90);

      let finalStatus: "CREATED" | "RUNNING" | "SCHEDULED" = "CREATED";
      let bolnaScheduledAt: Date | null = null;
      let localScheduledAt: Date | null = null;

      const targetScheduledDate = scheduledAt ? new Date(scheduledAt) : null;
      const wantsDial = targetScheduledDate || runImmediately;
      let dialBlockedByWindow = false;

      if (wantsDial) {
        try {
          await assertNewDialAllowed(
            this.callingWindowService,
            tenantId,
            campaignId,
            targetScheduledDate ?? new Date(),
          );
        } catch (err) {
          // Keep the parsed batch staged (CREATED) instead of scheduling new
          // dials outside the calling window. The tenant can retry later.
          dialBlockedByWindow = true;
          this.log?.warn("New dials blocked by calling window; batch left unscheduled", {
            action: "batch.worker.calling_window_blocked",
            batchId,
            tenantId,
            campaignId,
            reason: err instanceof Error ? err.message : String(err),
          });
        }
      }

      if (wantsDial && !dialBlockedByWindow) {
        const scheduleTimeISO = toBolnaISO(targetScheduledDate ?? new Date());
        const scheduleRes = await this.bolnaProvider.scheduleBatch(
          tenantId,
          bolnaBatchId,
          scheduleTimeISO,
        );

        const parsedTimeStr = parseBolnaScheduledTime(scheduleRes.state);
        bolnaScheduledAt = parsedTimeStr ? new Date(parsedTimeStr) : null;
        localScheduledAt = targetScheduledDate ?? new Date();
        finalStatus = runImmediately ? "RUNNING" : "SCHEDULED";
      }
      inProviderPhase = false;

      const finalCheck = await this.batchRepo.findById(
        tenantId,
        campaignId,
        batchId,
      );
      if (!finalCheck) {
        this.log?.warn("Batch was deleted before finalize update, exiting", {
          batchId,
        });
        return;
      }

      const campaignForFinalize = await this.campaignRepo.findByIdWithRelations(
        tenantId,
        campaignId,
      );
      if (!campaignForFinalize) {
        this.log?.warn("Campaign deleted before finalize update, exiting", {
          batchId,
          campaignId,
        });
        return;
      }

      const { needsReopen } = await assertCampaignAcceptsNewBatch(
        this.campaignRepo,
        tenantId,
        campaignId,
        campaignForFinalize,
      );

      await this.batchRepo.update(batchId, {
        name: finalCheck.name || bolnaFileName.replace(/\.csv$/, ""),
        fileName: finalCheck.fileName?.startsWith("batch-manual-")
          ? bolnaFileName
          : undefined,
        bolnaBatchId,
        status: finalStatus,
        scheduledAt: localScheduledAt,
        bolnaScheduledAt,
      });

      await this.batchRepo.recalculateCampaignStats(campaignId);

      if (finalStatus === "RUNNING" && campaignForFinalize.status === "DRAFT") {
        await this.campaignRepo.updateStatus(campaignId, "RUNNING", {
          startedAt: new Date(),
        });
      } else {
        await reopenCampaignForNewBatchIfNeeded(
          this.campaignRepo,
          tenantId,
          campaignId,
          needsReopen,
          campaignForFinalize.startedAt ? null : new Date(),
        );
      }

      await this.batchRepo.updateProgress(batchId, "FINALIZING", 100);

      this.log?.info("Batch processing complete", {
        action: "batch.worker.complete",
        batchId,
        tenantId,
        campaignId,
        totalLeads: totalAvailable,
        bolnaBatchId,
        finalStatus,
      });

      await this.publishBatchCompleted({
        tenantId,
        campaignId,
        batchId,
        batchName: finalCheck.name || bolnaFileName.replace(/\.csv$/, ""),
        campaignName: campaign.name || campaign.id,
        provider: "BOLNA",
        totalLeads: totalUploadedRows,
        validLeads: totalAvailable,
        finalStatus,
      });
    } catch (err) {
      const technicalMessage = err instanceof Error ? err.message : String(err);
      const attempt = job.attemptsMade + 1;
      const maxAttempts = job.opts.attempts ?? 3;
      const isFinalAttempt = attempt >= maxAttempts;
      const isProviderError =
        inProviderPhase ||
        (err instanceof AppError &&
          (err.code.startsWith("SARVAM") || err.code.startsWith("BOLNA")));
      const nonRetryable = isProviderError && isNonRetryableProviderError(err);
      const willRetry = !nonRetryable && !isFinalAttempt;

      this.log?.error("Batch processing failed", err, {
        action: "batch.worker.error",
        batchId,
        tenantId,
        campaignId,
        provider: resolvedProvider,
        stage: currentStage,
        attempt,
        maxAttempts,
        isFinalAttempt,
        nonRetryable,
        error: technicalMessage,
      });

      if (isProviderError) {
        await this.publishBatchProviderFailed({
          tenantId,
          campaignId,
          batchId,
          provider: resolvedProvider,
          stage: currentStage,
          technicalMessage,
          statusCode: err instanceof AppError ? err.statusCode : null,
          errorCode: err instanceof AppError ? err.code : null,
          attempt,
          maxAttempts,
          willRetry,
        });
      }

      // Mark FAILED immediately on non-retryable 4xx provider errors or on final attempt
      if (nonRetryable || isFinalAttempt) {
        await this.failBatch(
          tenantId,
          batchId,
          campaignId,
          technicalMessage,
        );
      }

      if (nonRetryable) {
        return;
      }

      throw err;
    }
  }

  private async processSarvamCohortSync(params: {
    campaign: NonNullable<
      Awaited<ReturnType<CampaignRepository["findByIdWithRelations"]>>
    >;
    batchId: string;
    tenantId: string;
    campaignId: string;
    fileName: string;
    scheduledAt: string | null;
    runImmediately: boolean;
    retryConfig?: BatchRetryConfig | null;
    pendingLeads: PendingLeadRow[];
    existingBatch: LeadBatchEntityData;
    uploadStats: { totalRows: number };
  }): Promise<void> {
    const {
      campaign,
      batchId,
      tenantId,
      campaignId,
      fileName,
      scheduledAt,
      runImmediately,
      retryConfig,
      pendingLeads,
      existingBatch,
      uploadStats,
    } = params;

    if (!campaign.sarvamAgentId) {
      await this.failBatch(
        tenantId,
        batchId,
        campaignId,
        "Campaign Sarvam agent is not configured or missing.",
      );
      return;
    }

    if (!campaign.sarvamCampaignId) {
      await this.failBatch(
        tenantId,
        batchId,
        campaignId,
        "Campaign does not have an external Sarvam campaign ID.",
      );
      return;
    }

    if (!this.sarvamCohortClient || !this.sarvamEncryptionService) {
      await this.failBatch(
        tenantId,
        batchId,
        campaignId,
        "Sarvam cohort client or encryption service is not configured.",
      );
      return;
    }

    const sarvamAgent = await this.campaignRepo.findSarvamAgentWithApiKey(
      tenantId,
      campaign.sarvamAgentId,
    );
    if (!sarvamAgent) {
      await this.failBatch(
        tenantId,
        batchId,
        campaignId,
        "Sarvam agent could not be found or is not accessible.",
      );
      return;
    }

    const decryptedApiKey = this.sarvamEncryptionService.decrypt(
      sarvamAgent.apiKey.apiKeyEncrypted,
    );

    const leadsForSarvam: LeadRow[] = pendingLeads.map((l) => ({
      ...(l.metadata as Record<string, unknown>),
      phone: l.phone,
      name: l.name,
      email: l.email ?? undefined,
      company: l.company ?? undefined,
    }));

    const agentVariables =
      (sarvamAgent.agentVariables as SarvamAgentVariable[]) ?? [];
    const variableOverrides =
      (sarvamAgent.overrides?.[0]?.variableOverrides as Record<
        string,
        string
      >) ?? {};
    const campaignVariables =
      (campaign.variables as Record<string, string>) ?? {};
    const welcomeMessageConfig =
      (sarvamAgent.welcomeMessage as WelcomeMessageConfig | undefined) ??
      undefined;

    const transformResult = this.sarvamCohortTransformer.transform(
      leadsForSarvam,
      agentVariables,
      variableOverrides,
      campaignVariables,
      welcomeMessageConfig,
      this.log,
    );

    if (transformResult.missingRequiredVariables.length > 0) {
      const firstDetail = transformResult.missingRequiredDetails?.[0];
      const failureReason = firstDetail
        ? `Missing required variable '${firstDetail.variable}' for contact '${firstDetail.contactPhone}'. Variable is not set in campaign configuration or contact data.`
        : `Missing required Sarvam agent variable(s): ${transformResult.missingRequiredVariables.join(", ")}. Variable is not set in campaign configuration or contact data.`;

      await this.failBatch(
        tenantId,
        batchId,
        campaignId,
        failureReason,
      );
      return;
    }

    if (transformResult.totalLeads === 0) {
      await this.failBatch(
        tenantId,
        batchId,
        campaignId,
        "No valid Indian contact numbers found for Sarvam cohort upload.",
      );
      return;
    }

    await this.batchRepo.updateProgress(batchId, "SYNCING", 75);

    let transformedCsvUrl: string | undefined = undefined;
    if (this.storage) {
      try {
        transformedCsvUrl = await this.storage.uploadBuffer(
          transformResult.transformedCsvBuffer,
          `sarvam-${fileName}`,
          `kooi/${tenantId}/campaigns/${campaignId}/batches/transformed`,
        );
      } catch (storageErr) {
        this.log?.warn(
          "Failed to upload transformed Sarvam CSV to storage, proceeding with upload buffer",
          { batchId, error: (storageErr as Error).message },
        );
      }
    }

    const sequenceNumber = await this.batchRepo.getBatchSequenceNumber(
      campaignId,
      batchId,
    );
    const resolvedBatchName = existingBatch.name || `Batch-${sequenceNumber}`;

    // Re-fetch campaign state immediately before Sarvam upload
    const campaignBeforeUpload = await this.campaignRepo.findByIdWithRelations(
      tenantId,
      campaignId,
    );
    if (!campaignBeforeUpload || campaignBeforeUpload.isDeleted) {
      await this.failBatch(
        tenantId,
        batchId,
        campaignId,
        "Campaign was deleted before cohort upload.",
      );
      return;
    }

    const isCampaignExpired = Boolean(
      campaignBeforeUpload.endTimestamp &&
        new Date(campaignBeforeUpload.endTimestamp).getTime() <= Date.now(),
    );
    const isCampaignEnded =
      isCampaignExpired ||
      campaignBeforeUpload.sarvamStatus?.toLowerCase() === "ended";

    try {
      await assertCampaignAcceptsNewBatch(
        this.campaignRepo,
        tenantId,
        campaignId,
        campaignBeforeUpload,
      );
    } catch (err) {
      this.log?.warn(
        "Aborting Sarvam cohort upload: campaign is not eligible for new batch work",
        {
          action: "batch.worker.sarvam_upload_aborted",
          batchId,
          campaignId,
          status: campaignBeforeUpload.status,
          isCampaignExpired,
          isCampaignEnded,
          reason: err instanceof Error ? err.message : String(err),
        },
      );

      await this.batchRepo.markPendingLeadsAsStopped(batchId, "MANUAL");
      await this.batchRepo.update(batchId, {
        name: existingBatch.name || resolvedBatchName,
        status: "STOPPED",
      });
      await this.batchRepo.recalculateCampaignStats(campaignId);
      return;
    }

    await this.syncSarvamRetryConfigBeforeCohortUpload({
      tenantId,
      campaignId,
      batchId,
      campaign: campaignBeforeUpload,
      sarvamAgent,
      decryptedApiKey,
      requestedRetryConfig: retryConfig ?? null,
    });

    this.log?.info("Uploading cohort to Sarvam AI", {
      action: "batch.worker.sarvam_upload",
      batchId,
      campaignId,
      sarvamCampaignId: campaignBeforeUpload.sarvamCampaignId || campaign.sarvamCampaignId,
      totalLeads: transformResult.totalLeads,
    });

    const uploadResponse = await this.sarvamCohortClient.uploadCohort({
      organizationId: sarvamAgent.apiKey.organizationId,
      workspaceId: sarvamAgent.apiKey.workspaceId,
      campaignId: (campaignBeforeUpload.sarvamCampaignId || campaign.sarvamCampaignId) as string,
      apiKey: decryptedApiKey,
      name: resolvedBatchName.slice(0, 50),
      cohortFile: transformResult.transformedCsvBuffer,
      cohortFileName: `${resolvedBatchName}.csv`,
      transformationJson: transformResult.transformationJson,
      cohortCategory: "cohort",
    });

    const sarvamCohortId = uploadResponse.cohort_id;
    await this.batchRepo.update(batchId, {
      sarvamCohortId,
      transformedCsvUrl,
    });
    await this.batchRepo.updateProgress(batchId, "SYNCING", 85);

    // Poll cohort status with backoff (up to 30s)
    let cohortStatus = uploadResponse.status;
    const pollDelays = [2000, 3000, 5000, 8000, 12000];

    for (const delay of pollDelays) {
      if (cohortStatus !== "processing") break;
      await new Promise((r) => setTimeout(r, delay));
      try {
        const statusCheck = await this.sarvamCohortClient.getCohort({
          organizationId: sarvamAgent.apiKey.organizationId,
          workspaceId: sarvamAgent.apiKey.workspaceId,
          campaignId: (campaignBeforeUpload.sarvamCampaignId || campaign.sarvamCampaignId) as string,
          cohortId: sarvamCohortId,
          apiKey: decryptedApiKey,
        });
        cohortStatus = statusCheck.status;
      } catch (pollErr) {
        this.log?.warn("Sarvam cohort status poll check error, continuing", {
          batchId,
          cohortId: sarvamCohortId,
          error: (pollErr as Error).message,
        });
      }
    }

    await this.batchRepo.updateProgress(batchId, "FINALIZING", 90);

    const finalCheck = await this.batchRepo.findById(
      tenantId,
      campaignId,
      batchId,
    );
    if (!finalCheck) {
      this.log?.warn("Batch was deleted before finalize update, exiting", {
        batchId,
      });
      return;
    }

    if (cohortStatus === "failed") {
      const technicalMessage = "Sarvam cohort processing failed at voice provider.";
      await this.publishBatchProviderFailed({
        tenantId,
        campaignId,
        batchId,
        provider: "SARVAM",
        stage: "SYNCING",
        technicalMessage,
        statusCode: null,
        errorCode: "SARVAM_COHORT_FAILED",
        attempt: 1,
        maxAttempts: 1,
        willRetry: false,
      });
      await this.failBatch(
        tenantId,
        batchId,
        campaignId,
        technicalMessage,
      );
      return;
    }

    // Determine batch status and execution time accurately
    let finalStatus: "CREATED" | "RUNNING" | "SCHEDULED" | "PROCESSING";

    const freshCampaign = await this.campaignRepo.findByIdWithRelations(
      tenantId,
      campaignId,
    );

    let needsCampaignReopen = false;
    if (freshCampaign) {
      try {
        needsCampaignReopen = (
          await assertCampaignAcceptsNewBatch(
            this.campaignRepo,
            tenantId,
            campaignId,
            freshCampaign,
          )
        ).needsReopen;
      } catch (err) {
        await this.failBatch(
          tenantId,
          batchId,
          campaignId,
          err instanceof Error ? err.message : String(err),
        );
        return;
      }
    }

    let hasAvailableSlot = true;
    if (freshCampaign?.sarvamAgentId && this.campaignRepo.countActiveCampaignsForAgent) {
      const activeCount = await this.campaignRepo.countActiveCampaignsForAgent(
        freshCampaign.sarvamAgentId,
        campaignId,
      );
      if (activeCount >= 5) {
        hasAvailableSlot = false;
        this.log?.warn(
          "Sarvam agent active campaign capacity reached (5/5). Campaign execution deferred.",
          {
            action: "sarvam.capacity.deferred",
            campaignId,
            sarvamAgentId: freshCampaign.sarvamAgentId,
            activeCount,
          },
        );
      }
    }

    if (cohortStatus === "processing") {
      finalStatus = "PROCESSING";
    } else if (scheduledAt) {
      finalStatus = "SCHEDULED";
    } else if (runImmediately) {
      const isStartTimeReached =
        !freshCampaign?.startTimestamp ||
        new Date(freshCampaign.startTimestamp).getTime() <= Date.now();

      if (freshCampaign?.status === "RUNNING" || needsCampaignReopen) {
        finalStatus = hasAvailableSlot ? "RUNNING" : "SCHEDULED";
      } else if (freshCampaign?.status === "DRAFT" && isStartTimeReached) {
        finalStatus = hasAvailableSlot ? "RUNNING" : "SCHEDULED";
      } else if (freshCampaign?.status === "DRAFT" && !isStartTimeReached) {
        finalStatus = "SCHEDULED";
      } else {
        // Campaign is PAUSED or SCHEDULED
        finalStatus = "CREATED";
      }
    } else {
      finalStatus = "CREATED";
    }

    const resolvedScheduledAt = scheduledAt
      ? new Date(scheduledAt)
      : finalStatus === "RUNNING"
        ? new Date()
        : finalStatus === "SCHEDULED" && freshCampaign?.startTimestamp
          ? new Date(freshCampaign.startTimestamp)
          : finalStatus === "SCHEDULED"
            ? new Date()
            : null;

    await this.batchRepo.update(batchId, {
      name: finalCheck.name || resolvedBatchName,
      sarvamCohortId,
      status: finalStatus,
      scheduledAt: resolvedScheduledAt,
    });

    // Only transition DRAFT campaigns to RUNNING if runImmediately is true, start time reached, and slot is available;
    // preserve existing PAUSED, SCHEDULED, and RUNNING campaign states
    if (freshCampaign && freshCampaign.status === "DRAFT") {
      const isStartTimeReached =
        !freshCampaign.startTimestamp ||
        new Date(freshCampaign.startTimestamp).getTime() <= Date.now();

      const nextCampaignStatus =
        runImmediately && isStartTimeReached && hasAvailableSlot
          ? "RUNNING"
          : "SCHEDULED";

      await this.campaignRepo.updateStatus(campaignId, nextCampaignStatus, {
        ...(nextCampaignStatus === "RUNNING" ? { startedAt: new Date() } : {}),
      });
    } else if (freshCampaign) {
      await reopenCampaignForNewBatchIfNeeded(
        this.campaignRepo,
        tenantId,
        campaignId,
        needsCampaignReopen,
        freshCampaign.startedAt ? null : new Date(),
      );
    }

    await this.batchRepo.recalculateCampaignStats(campaignId);

    if (finalStatus !== "PROCESSING") {
      await this.batchRepo.updateProgress(batchId, "FINALIZING", 100);
    }

    this.log?.info("Sarvam batch processing complete", {
      action: "batch.worker.complete",
      batchId,
      tenantId,
      campaignId,
      totalLeads: pendingLeads.length,
      sarvamCohortId,
      finalStatus,
      cohortStatus,
    });

    await this.publishBatchCompleted({
      tenantId,
      campaignId,
      batchId,
      batchName: finalCheck.name || resolvedBatchName,
      campaignName: freshCampaign?.name || campaign.name || campaignId,
      provider: "SARVAM",
      totalLeads: uploadStats.totalRows,
      validLeads: transformResult.totalLeads,
      finalStatus,
    });
  }

  private async failBatch(
    tenantId: string,
    batchId: string,
    campaignId: string,
    technicalError: string,
  ): Promise<void> {
    try {
      const userMessage = toUserFriendlyError(technicalError);
      await this.batchRepo.updateProcessingError(batchId, userMessage);

      // Recalculate stats so the campaign does not stay locked in PROCESSING
      await this.batchRepo.recalculateCampaignStats(campaignId);

      this.log?.warn("Batch marked as failed", {
        action: "batch.worker.failed",
        batchId,
        campaignId,
        technicalError,
        userMessage,
      });

      await this.publishBatchFailed({
        tenantId,
        batchId,
        campaignId,
        failureReason: userMessage,
      });
    } catch (err) {
      this.log?.error("Failed to mark batch as failed", err, { batchId });
    }
  }

  private async publishBatchCompleted(input: {
    tenantId: string;
    campaignId: string;
    batchId: string;
    batchName: string;
    campaignName: string;
    provider: "BOLNA" | "SARVAM";
    totalLeads: number;
    validLeads: number;
    finalStatus: "CREATED" | "RUNNING" | "SCHEDULED" | "PROCESSING";
  }): Promise<void> {
    try {
      const tenantName =
        (await this.tenantNameRepo?.getNameById(input.tenantId)) ??
        input.tenantId;
      const event: DiscordEvent = {
        eventId: `batch.completed:${input.batchId}:processed`,
        eventType: "batch.completed",
        eventVersion: 1,
        occurredAt: new Date().toISOString(),
        tenantId: input.tenantId,
        source: "kooi-backend",
        data: {
          tenantName,
          tenantId: input.tenantId,
          campaignId: input.campaignId,
          campaignName: input.campaignName,
          batchId: input.batchId,
          batchName: input.batchName,
          provider: input.provider,
          totalLeads: input.totalLeads,
          validLeads: input.validLeads,
          invalidLeads: Math.max(0, input.totalLeads - input.validLeads),
          finalStatus: input.finalStatus,
          dashboardPath: `/campaigns/${input.campaignId}/batches`,
        },
      };

      await this.notifications.publish(event);
    } catch (error) {
      this.log?.error("failed to publish batch.completed event", error, {
        action: "notification.publish_failed",
        tenantId: input.tenantId,
        campaignId: input.campaignId,
        batchId: input.batchId,
      });
    }
  }

  private async loadBatchNotificationContext(
    tenantId: string,
    campaignId: string,
    batchId: string,
  ) {
    const [tenantNameResult, campaign, batch] = await Promise.all([
      this.tenantNameRepo
        ? this.tenantNameRepo.getNameById(tenantId).catch(() => null)
        : Promise.resolve(null),
      this.campaignRepo
        .findByIdWithRelations(tenantId, campaignId)
        .catch(() => null),
      this.batchRepo
        .findById(tenantId, campaignId, batchId)
        .catch(() => null),
    ]);

    return {
      tenantName: tenantNameResult ?? tenantId,
      campaign,
      batch,
    };
  }

  private async publishBatchFailed(input: {
    tenantId: string;
    batchId: string;
    campaignId: string;
    failureReason: string;
  }): Promise<void> {
    try {
      const { tenantName, campaign, batch } =
        await this.loadBatchNotificationContext(
          input.tenantId,
          input.campaignId,
          input.batchId,
        );

      const event: DiscordEvent = {
        eventId: `batch.failed:${input.batchId}:processing`,
        eventType: "batch.failed",
        eventVersion: 1,
        occurredAt: new Date().toISOString(),
        tenantId: input.tenantId,
        source: "kooi-backend",
        data: {
          tenantName,
          tenantId: input.tenantId,
          campaignId: input.campaignId,
          campaignName: campaign?.name || input.campaignId,
          batchId: input.batchId,
          batchName: batch?.name || input.batchId,
          provider:
            campaign?.provider === "SARVAM" || batch?.provider === "SARVAM"
              ? "SARVAM"
              : "BOLNA",
          failureReason: input.failureReason,
          dashboardPath: `/campaigns/${input.campaignId}/batches`,
        },
      };

      await this.notifications.publish(event);
    } catch (error) {
      this.log?.error("failed to publish batch.failed event", error, {
        action: "notification.publish_failed",
        tenantId: input.tenantId,
        campaignId: input.campaignId,
        batchId: input.batchId,
      });
    }
  }

  /**
   * Emits an operational `batch.provider_failed` alert with sanitized provider
   * metadata (status code, error code, attempt info) so ops sees the real
   * provider failure reason immediately without PII or raw URLs.
   */
  private async publishBatchProviderFailed(input: {
    tenantId: string;
    campaignId: string;
    batchId: string;
    provider: "BOLNA" | "SARVAM";
    stage: "PARSING" | "STORING" | "SYNCING" | "FINALIZING";
    technicalMessage: string;
    statusCode: number | null;
    errorCode: string | null;
    attempt: number;
    maxAttempts: number;
    willRetry: boolean;
  }): Promise<void> {
    try {
      const { tenantName, campaign, batch } =
        await this.loadBatchNotificationContext(
          input.tenantId,
          input.campaignId,
          input.batchId,
        );

      const resolvedProvider: "BOLNA" | "SARVAM" =
        campaign?.provider === "SARVAM" ||
        batch?.provider === "SARVAM" ||
        input.provider === "SARVAM"
          ? "SARVAM"
          : "BOLNA";

      const event: DiscordEvent = {
        eventId: `batch.provider_failed:${input.batchId}:attempt-${input.attempt}`,
        eventType: "batch.provider_failed",
        eventVersion: 1,
        occurredAt: new Date().toISOString(),
        tenantId: input.tenantId,
        source: "kooi-backend",
        data: {
          tenantName,
          tenantId: input.tenantId,
          campaignId: input.campaignId,
          campaignName: campaign?.name || input.campaignId,
          batchId: input.batchId,
          batchName: batch?.name || input.batchId,
          provider: resolvedProvider,
          stage: input.stage,
          statusCode: input.statusCode,
          errorCode: input.errorCode,
          providerError: sanitizeProviderErrorForNotification(
            input.technicalMessage,
          ),
          attempt: input.attempt,
          maxAttempts: input.maxAttempts,
          willRetry: input.willRetry,
          ...(resolvedProvider === "SARVAM"
            ? {
                sarvamAgentId: campaign?.sarvamAgentId ?? null,
                sarvamCampaignId: campaign?.sarvamCampaignId ?? null,
              }
            : {}),
          dashboardPath: `/campaigns/${input.campaignId}/batches`,
        },
      };

      await this.notifications.publish(event);
    } catch (error) {
      this.log?.error("failed to publish batch.provider_failed event", error, {
        action: "notification.publish_failed",
        tenantId: input.tenantId,
        campaignId: input.campaignId,
        batchId: input.batchId,
      });
    }
  }

  private async getLockProvider(): Promise<CampaignLockProvider> {
    if (this.campaignLockProvider) {
      return this.campaignLockProvider;
    }
    // Use CommonJS require instead of dynamic import() because ts-node under
    // Node16 module mode throws "A dynamic import callback was not specified."
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const redisMod = require("../../../../shared/config/database/redis") as {
      default?: {
        set: (
          key: string,
          val: string,
          mode: string,
          ttl: number,
          flag: string,
        ) => Promise<string | null>;
        get: (key: string) => Promise<string | null>;
        del: (key: string) => Promise<number>;
      };
    };
    const redis = (redisMod.default ?? redisMod) as {
      set: (
        key: string,
        val: string,
        mode: string,
        ttl: number,
        flag: string,
      ) => Promise<string | null>;
      get: (key: string) => Promise<string | null>;
      del: (key: string) => Promise<number>;
    };
    return {
      acquire: async (key: string, token: string, ttlMs: number) => {
        const res = await redis.set(key, token, "PX", ttlMs, "NX");
        return res === "OK";
      },
      release: async (key: string, token: string) => {
        const current = await redis.get(key);
        if (current === token) {
          await redis.del(key);
        }
      },
    };
  }

  private async syncSarvamRetryConfigBeforeCohortUpload(params: {
    tenantId: string;
    campaignId: string;
    batchId: string;
    campaign: NonNullable<
      Awaited<ReturnType<CampaignRepository["findByIdWithRelations"]>>
    >;
    sarvamAgent: NonNullable<
      Awaited<ReturnType<CampaignRepository["findSarvamAgentWithApiKey"]>>
    >;
    decryptedApiKey: string;
    requestedRetryConfig: BatchRetryConfig | null;
  }): Promise<void> {
    const {
      tenantId,
      campaignId,
      batchId,
      campaign,
      sarvamAgent,
      decryptedApiKey,
      requestedRetryConfig,
    } = params;

    if (!requestedRetryConfig) {
      return;
    }

    const requestedOverride =
      requestedRetryConfig as unknown as SarvamCampaignRetryOverride;
    const currentCampaignOverride = campaign.defaultRetryConfig as
      | SarvamCampaignRetryOverride
      | null
      | undefined;

    if (areSarvamRetryConfigsEqual(currentCampaignOverride, requestedOverride)) {
      this.log?.info("Sarvam batch retryConfig matches campaign config, skipping update", {
        action: "batch.worker.sarvam_retry_unchanged",
        batchId,
        campaignId,
      });
      return;
    }

    if (!this.sarvamCampaignClient) {
      throw new AppError(
        HttpStatus.INTERNAL_SERVER_ERROR,
        "Sarvam campaign client is not configured to update retry configuration.",
        "SARVAM_CLIENT_NOT_CONFIGURED",
      );
    }

    const sarvamCampaignId = campaign.sarvamCampaignId;
    if (!sarvamCampaignId) {
      throw new AppError(
        HttpStatus.BAD_REQUEST,
        "Campaign does not have an external Sarvam campaign ID.",
        "MISSING_SARVAM_METADATA",
      );
    }

    const lockProvider = await this.getLockProvider();
    const lockKey = `sarvam:campaign:retry-lock:${campaignId}`;
    const lockTtlMs = 60_000;
    let acquired = false;

    for (let attempt = 0; attempt < 30; attempt++) {
      acquired = await lockProvider.acquire(lockKey, batchId, lockTtlMs);
      if (acquired) break;
      await new Promise((r) => setTimeout(r, 500));
    }

    if (!acquired) {
      throw new AppError(
        HttpStatus.CONFLICT,
        "Another batch is currently updating this Sarvam campaign's retry configuration. Please retry.",
        "SARVAM_CAMPAIGN_LOCK_TIMEOUT",
      );
    }

    const orgId = sarvamAgent.apiKey.organizationId;
    const workspaceId = sarvamAgent.apiKey.workspaceId;

    try {
      const liveCampaign = await this.sarvamCampaignClient.getCampaign(
        orgId,
        workspaceId,
        sarvamCampaignId,
        decryptedApiKey,
      );
      const liveStatus = liveCampaign.status?.toLowerCase();

      if (liveStatus === "ended" || liveStatus === "cancelled") {
        throw new AppError(
          HttpStatus.BAD_REQUEST,
          `Cannot update retry configuration for Sarvam campaign in '${liveCampaign.status}' status.`,
          "SARVAM_CAMPAIGN_TERMINAL",
        );
      }

      if (
        liveStatus !== "active" &&
        liveStatus !== "scheduled" &&
        liveStatus !== "paused"
      ) {
        throw new AppError(
          HttpStatus.BAD_REQUEST,
          `Unsupported Sarvam campaign status '${liveCampaign.status}' for retry configuration update.`,
          "SARVAM_CAMPAIGN_UNSUPPORTED_STATUS",
        );
      }

      const webhookSecret = env.sarvam.webhookSecret;
      const baseWebhookUrl = env.webhook.baseUrl
        ? `${env.webhook.baseUrl}/api/webhooks/sarvam`
        : "https://api.kooi.in/api/webhooks/sarvam";
      const webhookUrl = webhookSecret
        ? `${baseWebhookUrl}?secret=${encodeURIComponent(webhookSecret)}`
        : baseWebhookUrl;

      const appConfig: SarvamCampaignAppConfig = {
        app_id: sarvamAgent.appId,
        app_type: "agent",
        app_version: sarvamAgent.appVersion,
        attempts_per_second: sarvamAgent.attemptsPerSecond ?? 1,
        connection_configs: (
          (sarvamAgent.connectionConfigs as Array<{
            connection_id: string;
            agent_phone_number?: string;
            phone_numbers?: string[];
          }>) ?? []
        ).map((cfg) => ({
          connection_id: cfg.connection_id,
          agent_phone_number:
            cfg.agent_phone_number || cfg.phone_numbers?.[0] || "",
          phone_numbers:
            Array.isArray(cfg.phone_numbers) && cfg.phone_numbers.length > 0
              ? cfg.phone_numbers
              : cfg.agent_phone_number
                ? [cfg.agent_phone_number]
                : [],
        })),
        retry_config: sanitizeSarvamRetryConfigForProvider({
          max_retries: requestedOverride.max_retries ?? 0,
          retry_interval_minutes: requestedOverride.retry_interval_minutes,
          retry_on: requestedOverride.retry_on,
        }),
        webhook_config: {
          url: webhookUrl,
          metadata: {
            tenantId,
            campaignId,
            secret: webhookSecret,
          },
        },
      };

      this.log?.info("Updating Sarvam campaign retry configuration for batch", {
        action: "batch.worker.sarvam_retry_sync.start",
        batchId,
        campaignId,
        sarvamCampaignId,
        liveStatus: liveCampaign.status,
      });

      let finalSarvamStatus = liveCampaign.status;

      if (liveStatus === "active") {
        await this.sarvamCampaignClient.updateStatus(
          orgId,
          workspaceId,
          sarvamCampaignId,
          decryptedApiKey,
          "pause",
        );

        try {
          await this.sarvamCampaignClient.updateCampaign(
            orgId,
            workspaceId,
            sarvamCampaignId,
            decryptedApiKey,
            { app_config: appConfig },
          );
        } catch (patchErr) {
          this.log?.error(
            "Sarvam updateCampaign failed after pause; attempting best-effort resume",
            patchErr,
            {
              action: "batch.worker.sarvam_retry_sync.patch_failed",
              batchId,
              campaignId,
              sarvamCampaignId,
            },
          );
          await this.sarvamCampaignClient
            .updateStatus(
              orgId,
              workspaceId,
              sarvamCampaignId,
              decryptedApiKey,
              "resume",
            )
            .catch((resumeErr) => {
              this.log?.error(
                "Best-effort Sarvam campaign resume failed after patch error",
                resumeErr,
                {
                  action: "batch.worker.sarvam_retry_sync.rollback_resume_failed",
                  batchId,
                  campaignId,
                  sarvamCampaignId,
                },
              );
            });
          throw patchErr;
        }

        const resumed = await this.sarvamCampaignClient.updateStatus(
          orgId,
          workspaceId,
          sarvamCampaignId,
          decryptedApiKey,
          "resume",
        );
        finalSarvamStatus = resumed.status;
      } else {
        const updatedRemote = await this.sarvamCampaignClient.updateCampaign(
          orgId,
          workspaceId,
          sarvamCampaignId,
          decryptedApiKey,
          { app_config: appConfig },
        );
        finalSarvamStatus = updatedRemote.status;
      }

      await this.campaignRepo.update(tenantId, campaignId, {
        defaultRetryConfig:
          requestedOverride as unknown as Record<string, unknown>,
      });

      await this.campaignRepo.updateSarvamStatus(
        campaignId,
        finalSarvamStatus,
        mapSarvamCampaignStatusToKooi(finalSarvamStatus),
      );

      this.log?.info("Sarvam campaign retry configuration updated for batch", {
        action: "batch.worker.sarvam_retry_sync.complete",
        batchId,
        campaignId,
        sarvamCampaignId,
        finalSarvamStatus,
      });
    } finally {
      await lockProvider.release(lockKey, batchId).catch((releaseErr) => {
        this.log?.warn("Failed to release Sarvam campaign retry lock", {
          action: "batch.worker.sarvam_retry_sync.lock_release_failed",
          batchId,
          campaignId,
          error: (releaseErr as Error).message,
        });
      });
    }
  }
}
