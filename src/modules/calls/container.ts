import type { ITenantVoiceProviderService } from "../tenants/application/services/tenant-voice-provider.service";
// modules/calls/container.ts

import { PrismaCallRepository } from "./infrastructure/repositories/prisma-call.repository";
import { PrismaCallReviewRepository } from "./infrastructure/repositories/prisma-call-review.repository";
import { AssignCallReviewUseCase } from "./application/use-cases/review/assign-call-review.use-case";
import { SubmitCallReviewUseCase } from "./application/use-cases/review/submit-call-review.use-case";
import { RequestCallReReviewUseCase } from "./application/use-cases/review/request-call-re-review.use-case";
import { ListCallReviewEventsUseCase } from "./application/use-cases/review/list-call-review-events.use-case";
import { GetCampaignReviewCountsUseCase } from "./application/use-cases/review/get-campaign-review-counts.use-case";
import { BulkAssignCallReviewsUseCase } from "./application/use-cases/review/bulk-assign-call-reviews.use-case";
import { BulkReviewCallsUseCase } from "./application/use-cases/review/bulk-review-calls.use-case";
import { AddCallToReviewUseCase } from "./application/use-cases/review/add-call-to-review.use-case";
import { BulkAddCallsToReviewUseCase } from "./application/use-cases/review/bulk-add-calls-to-review.use-case";
import { TenantCallReviewController } from "./presentation/tenant-call-review.controller";
import { ListCallsUseCase } from "./application/use-cases/list-calls.use-case";
import { ExportCallsUseCase } from "./application/use-cases/export-calls.use-case";
import { GetCallUseCase } from "./application/use-cases/get-call.use-case";
import { GetCallTranscriptUseCase } from "./application/use-cases/get-call-transcript.use-case";
import { GetCallStatsUseCase } from "./application/use-cases/get-call-stats.use-case";
import { GetCallCenterStatsUseCase } from "./application/use-cases/get-call-center-stats.use-case";
import { TenantCallController } from "./presentation/tenant-call.controller";
import { AdminCallController } from "./presentation/admin-call.controller";
import { GetAvailableFiltersUseCase } from "./application/use-cases/get-available-filters.use-case";
import { ArchiveCallUseCase } from "./application/use-cases/archive-call.use-case";
import { RestoreCallUseCase } from "./application/use-cases/restore-call.use-case";
import { InboundCallerMatchUseCase } from "./application/use-cases/inbound-caller-match.use-case";
import { InboundCallerMatchController } from "./presentation/inbound-caller-match.controller";
import { SyncBolnaExecutionUseCase } from "./application/use-cases/sync-bolna-execution.use-case";
import { QuickDialCallUseCase } from "./application/use-cases/quick-dial-call.use-case";
import { InitiateOutboundCallUseCase } from "./application/use-cases/initiate-outbound-call.use-case";
import { StopCallUseCase } from "./application/use-cases/stop-call.use-case";
import { ReEvaluateClassifierUseCase } from "./application/use-cases/re-evaluate-classifier.use-case";
import { FetchSarvamRecordingUseCase } from "./application/use-cases/fetch-sarvam-recording.use-case";
import { SarvamRecordingClient } from "./infrastructure/clients/sarvam-recording.client";
import type { ISarvamRecordingClient } from "./application/interfaces/sarvam-recording-client.interface";
import { SarvamRecordingWorker } from "./infrastructure/jobs/sarvam-recording.worker";
import { SarvamRecordingScheduler } from "./infrastructure/jobs/sarvam-recording.scheduler";
import { TenantOutboundCallController } from "./presentation/tenant-outbound-call.controller";
import type { IBolnaClientFactory } from "../../shared/config/external/bolna/bolna-client.factory";
import type { WalletRepository } from "../wallet/application/interfaces/wallet-repository.interface";
import type { ICallWalletGuard } from "../wallet/application/guards/call-wallet.guard";
import type { DebitWalletForCallUseCase } from "../wallet/application/use-cases/debit-wallet.use-case";
import type { ProcessClassifierExtractionUseCase } from "../classifier/application/use-cases/process-classifier-extraction.use-case";
import type { ClassifierRepository } from "../classifier/application/interfaces/classifier-repository.interface";
import type { ISarvamApiKeyEncryptionService } from "../sarvam-api-keys/application/interfaces/sarvam-api-key-encryption.interface";
import type { FileStorageProvider } from "../../shared/config/external/storage/file-storage.interface";
import { CloudinaryStorageProvider } from "../../shared/config/external/storage/cloudinary.storage";
import type { Queue } from "bull";
import type { Logger } from "../../shared/logging/logger.interface";
import { PrismaLeadRepository } from "../leads/infrastructure/repositories/prisma-lead.repository";
import { PrismaAssistantRepository } from "../assistants/infrastructure/repositories/prisma-assistant.repository";
import { PrismaPhoneNumberRepository } from "../phone-numbers/infrastructure/repositories/prisma-phone-number.repository";

export interface CallModuleDeps {
  bolnaClientFactory: IBolnaClientFactory;
  callWalletGuard: ICallWalletGuard;
  voiceProviderService?: ITenantVoiceProviderService;
  walletRepo?: WalletRepository;
  debitWalletForCall?: DebitWalletForCallUseCase;
  classifierQueue?: Queue;
  processClassifierExtractionUseCase?: ProcessClassifierExtractionUseCase;
  classifierRepo?: ClassifierRepository;
  sarvamEncryptionService?: ISarvamApiKeyEncryptionService;
  storage?: FileStorageProvider;
  sarvamRecordingClient?: ISarvamRecordingClient;
  logger: Logger;
}

export interface CallModule {
  adminController: AdminCallController;
  tenantController: TenantCallController;
  reviewController: TenantCallReviewController;
  inboundCallerController: InboundCallerMatchController;
  outboundCallController: TenantOutboundCallController;
  useCases: {
    fetchSarvamRecording?: FetchSarvamRecordingUseCase;
  };
  schedulers: {
    sarvamRecording?: SarvamRecordingScheduler;
  };
}

export function buildCallModule(deps: CallModuleDeps): CallModule {
  const callRepo = new PrismaCallRepository();
  const callReviewRepo = new PrismaCallReviewRepository();
  const leadRepo = new PrismaLeadRepository();
  const assistantRepo = new PrismaAssistantRepository();
  const phoneNumberRepo = new PrismaPhoneNumberRepository();
  const log = deps.logger.child({ module: "call" });
  const assignCallReview = new AssignCallReviewUseCase(callReviewRepo);
  const submitCallReview = new SubmitCallReviewUseCase(callReviewRepo);
  const requestCallReReview = new RequestCallReReviewUseCase(callReviewRepo);
  const listCallReviewEvents = new ListCallReviewEventsUseCase(callReviewRepo);
  const getCampaignReviewCounts = new GetCampaignReviewCountsUseCase(
    callReviewRepo,
  );
  const bulkAssignCallReviews = new BulkAssignCallReviewsUseCase(
    assignCallReview,
    log,
  );
  const bulkReviewCalls = new BulkReviewCallsUseCase(submitCallReview, log);
  const addCallToReview = new AddCallToReviewUseCase(callReviewRepo);
  const bulkAddCallsToReview = new BulkAddCallsToReviewUseCase(
    addCallToReview,
    log,
  );
  const reviewController = new TenantCallReviewController(
    assignCallReview,
    submitCallReview,
    requestCallReReview,
    listCallReviewEvents,
    getCampaignReviewCounts,
    bulkAssignCallReviews,
    bulkReviewCalls,
    addCallToReview,
    bulkAddCallsToReview,
  );
  const listCalls = new ListCallsUseCase(callRepo);
  const exportCalls = new ExportCallsUseCase(callRepo);
  const getCall = new GetCallUseCase(callRepo);
  const getTranscript = new GetCallTranscriptUseCase(callRepo);
  const getStats = new GetCallStatsUseCase(callRepo);
  const getCallCenterStats = new GetCallCenterStatsUseCase(callRepo);
  const getAvailableFilters = new GetAvailableFiltersUseCase(callRepo);

  const archiveCall = new ArchiveCallUseCase(callRepo);
  const restoreCall = new RestoreCallUseCase(callRepo);

  const quickDialCall = new QuickDialCallUseCase(
    deps.bolnaClientFactory,
    deps.callWalletGuard,
    assistantRepo,
    leadRepo,
    callRepo,
    phoneNumberRepo,
    deps.voiceProviderService,
    log,
  );
  const stopCall = new StopCallUseCase(deps.bolnaClientFactory, log);

  const inboundCallerMatch = new InboundCallerMatchUseCase(
    assistantRepo,
    leadRepo,
    callRepo,
    deps.callWalletGuard,
    log,
  );
  const inboundCallerMatchController = new InboundCallerMatchController(
    inboundCallerMatch,
  );

  const syncBolnaExecution = new SyncBolnaExecutionUseCase(
    deps.bolnaClientFactory,
    deps.debitWalletForCall,
    deps.classifierQueue,
    log,
  );

  const reEvaluateClassifier =
    deps.processClassifierExtractionUseCase && deps.classifierRepo
      ? new ReEvaluateClassifierUseCase(
          callRepo,
          deps.processClassifierExtractionUseCase,
          deps.classifierRepo,
          log,
        )
      : undefined;

  const storage =
    deps.storage ??
    new CloudinaryStorageProvider(log.child({ module: "cloudinary" }));

  const sarvamRecordingClient =
    deps.sarvamRecordingClient ??
    new SarvamRecordingClient(log.child({ component: "SarvamRecordingClient" }));

  const fetchSarvamRecording = deps.sarvamEncryptionService
    ? new FetchSarvamRecordingUseCase(
        sarvamRecordingClient,
        deps.sarvamEncryptionService,
        storage,
        undefined,
        log.child({ useCase: "FetchSarvamRecordingUseCase" }),
      )
    : undefined;

  const sarvamRecordingWorker = fetchSarvamRecording
    ? new SarvamRecordingWorker(
        fetchSarvamRecording,
        log.child({ component: "SarvamRecordingWorker" }),
      )
    : undefined;

  const sarvamRecordingScheduler = sarvamRecordingWorker
    ? new SarvamRecordingScheduler(
        sarvamRecordingWorker,
        log.child({ component: "SarvamRecordingScheduler" }),
      )
    : undefined;

  const initiateOutboundCall = new InitiateOutboundCallUseCase(
    deps.bolnaClientFactory,
    deps.callWalletGuard,
    assistantRepo,
    leadRepo,
    callRepo,
    deps.voiceProviderService,
    log,
  );
  const outboundCallController = new TenantOutboundCallController(
    initiateOutboundCall,
  );

  return {
    tenantController: new TenantCallController(
      listCalls,
      getCall,
      getTranscript,
      getStats,
      getCallCenterStats,
      getAvailableFilters,
      archiveCall,
      quickDialCall,
      stopCall,
      exportCalls,
      deps.bolnaClientFactory,
    ),
    reviewController,
    adminController: new AdminCallController(
      listCalls,
      getCall,
      getTranscript,
      getStats,
      getAvailableFilters,
      archiveCall,
      restoreCall,
      syncBolnaExecution,
      deps.bolnaClientFactory,
      reEvaluateClassifier,
      fetchSarvamRecording,
    ),
    inboundCallerController: inboundCallerMatchController,
    outboundCallController,
    useCases: {
      fetchSarvamRecording,
    },
    schedulers: {
      sarvamRecording: sarvamRecordingScheduler,
    },
  };
}
