import type { ISarvamApiKeyRepository } from "../sarvam-api-keys/application/interfaces/sarvam-api-key-repository.interface";
import type { WalletRepository } from "../wallet/application/interfaces/wallet-repository.interface";
import type { CheckLowBalanceUseCase } from "../wallet/application/use-cases/check-low-balance.use-case";
import type { CreditEnforcementOrchestrator } from "../wallet/application/use-cases/credit-enforcement-orchestrator";
import type { IEmailOutboxRepository } from "../../shared/config/external/email/outbox-repository.types";
import type { AuthenticateMiddleware } from "../../shared/middleware/authenticate";
import type { AuthorizeMiddleware } from "../../shared/middleware/authorize";
import type { Logger } from "../../shared/logging/logger.interface";
import {
  type IDiscordEventsPublisher,
  noopDiscordEventsPublisher,
} from "../../shared/config/external/notifications/discordevents-publisher";
import { PrismaSarvamAgentRepository } from "./infrastructure/repositories/prisma-sarvam-agent.repository";
import { PrismaSarvamAgentOverrideRepository } from "./infrastructure/repositories/prisma-sarvam-agent-override.repository";
import { PrismaSarvamConnectionBillingRepository } from "./infrastructure/repositories/prisma-sarvam-connection-billing.repository";
import { SarvamAgentMapper } from "./application/mappers/sarvam-agent.mapper";
import { CreateSarvamAgentUseCase } from "./application/use-cases/admin/create-sarvam-agent.use-case";
import { GetSarvamAgentUseCase } from "./application/use-cases/admin/get-sarvam-agent.use-case";
import { ListSarvamAgentsUseCase } from "./application/use-cases/admin/list-sarvam-agents.use-case";
import { UpdateSarvamAgentUseCase } from "./application/use-cases/admin/update-sarvam-agent.use-case";
import { ArchiveSarvamAgentUseCase } from "./application/use-cases/admin/archive-sarvam-agent.use-case";
import { UploadSarvamAgentAudioUseCase } from "./application/use-cases/admin/upload-sarvam-agent-audio.use-case";
import { SyncTenantTelephonyConnectionsUseCase } from "./application/use-cases/billing/sync-tenant-telephony-connections.use-case";
import { ChargeDueTelephonyRentalsUseCase } from "./application/use-cases/billing/charge-due-telephony-rentals.use-case";
import { TelephonyRentalScheduler } from "./infrastructure/jobs/telephony-rental.scheduler";
import { cloudinaryService } from "../../shared/services/cloudinary.service";
import { ListTenantSarvamAgentsUseCase } from "./application/use-cases/tenant/list-tenant-sarvam-agents.use-case";
import { GetTenantSarvamAgentUseCase } from "./application/use-cases/tenant/get-tenant-sarvam-agent.use-case";
import { UpdateTenantSarvamAgentVariablesUseCase } from "./application/use-cases/tenant/update-tenant-sarvam-agent-variables.use-case";
import { UpdateTenantSarvamAgentWelcomeMessageUseCase } from "./application/use-cases/tenant/update-tenant-sarvam-agent-welcome-message.use-case";
import { AdminSarvamAgentController } from "./presentation/admin/admin-sarvam-agent.controller";
import { TenantSarvamAgentController } from "./presentation/tenant/tenant-sarvam-agent.controller";
import { buildAdminSarvamAgentRoutes } from "./presentation/admin/admin-sarvam-agent.routes";
import { buildTenantSarvamAgentRoutes } from "./presentation/tenant/tenant-sarvam-agent.routes";

export interface SarvamAgentModuleConfig {
  sarvamApiKeyRepository: ISarvamApiKeyRepository;
  walletRepository: WalletRepository;
  checkLowBalance: CheckLowBalanceUseCase;
  creditEnforcement: CreditEnforcementOrchestrator;
  emailOutboxRepository: IEmailOutboxRepository;
  authenticate: AuthenticateMiddleware;
  authorize: AuthorizeMiddleware;
  logger?: Logger;
  eventPublisher?: IDiscordEventsPublisher;
}

export interface SarvamAgentModule {
  adminController: AdminSarvamAgentController;
  tenantController: TenantSarvamAgentController;
  repository: PrismaSarvamAgentRepository;
  overrideRepository: PrismaSarvamAgentOverrideRepository;
  billingRepository: PrismaSarvamConnectionBillingRepository;
  useCases: {
    syncTelephonyConnections: SyncTenantTelephonyConnectionsUseCase;
    chargeDueTelephonyRentals: ChargeDueTelephonyRentalsUseCase;
  };
  schedulers: {
    telephonyRental: TelephonyRentalScheduler;
  };
  buildAdminRoutes: () => ReturnType<typeof buildAdminSarvamAgentRoutes>;
  buildTenantRoutes: () => ReturnType<typeof buildTenantSarvamAgentRoutes>;
}

export function buildSarvamAgentModule(
  config: SarvamAgentModuleConfig,
): SarvamAgentModule {
  const repository = new PrismaSarvamAgentRepository();
  const overrideRepository = new PrismaSarvamAgentOverrideRepository();
  const mapper = new SarvamAgentMapper();
  const log = config.logger?.child({ module: "sarvam-agents" });
  const billingRepository = new PrismaSarvamConnectionBillingRepository(
    config.walletRepository,
    mapper,
    config.emailOutboxRepository,
    log,
  );

  const syncTelephonyConnections = new SyncTenantTelephonyConnectionsUseCase(
    billingRepository,
    config.walletRepository,
    config.checkLowBalance,
    config.creditEnforcement,
    config.emailOutboxRepository,
    log,
  );

  const chargeDueTelephonyRentals = new ChargeDueTelephonyRentalsUseCase(
    billingRepository,
    config.walletRepository,
    config.checkLowBalance,
    config.creditEnforcement,
    config.emailOutboxRepository,
    log,
  );

  const telephonyRentalScheduler = new TelephonyRentalScheduler(
    chargeDueTelephonyRentals,
    log,
  );

  // Admin Use Cases
  const createUseCase = new CreateSarvamAgentUseCase(
    repository,
    config.sarvamApiKeyRepository,
    mapper,
    log,
    syncTelephonyConnections,
    billingRepository,
  );
  const getUseCase = new GetSarvamAgentUseCase(
    repository,
    mapper,
    billingRepository,
  );
  const listUseCase = new ListSarvamAgentsUseCase(
    repository,
    mapper,
    billingRepository,
  );
  const updateUseCase = new UpdateSarvamAgentUseCase(
    repository,
    config.sarvamApiKeyRepository,
    mapper,
    log,
    config.eventPublisher ?? noopDiscordEventsPublisher,
    syncTelephonyConnections,
    billingRepository,
  );
  const archiveUseCase = new ArchiveSarvamAgentUseCase(
    repository,
    mapper,
    log,
    syncTelephonyConnections,
  );
  const uploadAudioUseCase = new UploadSarvamAgentAudioUseCase(
    cloudinaryService,
    config.logger,
  );

  // Tenant Use Cases
  const listTenantUseCase = new ListTenantSarvamAgentsUseCase(repository, mapper);
  const getTenantUseCase = new GetTenantSarvamAgentUseCase(
    repository,
    overrideRepository,
    mapper,
  );
  const updateVariablesUseCase = new UpdateTenantSarvamAgentVariablesUseCase(
    repository,
    overrideRepository,
    mapper,
    config.logger,
  );
  const updateWelcomeMessageUseCase =
    new UpdateTenantSarvamAgentWelcomeMessageUseCase(
      repository,
      overrideRepository,
      mapper,
      config.logger,
    );

  // Controllers
  const adminController = new AdminSarvamAgentController(
    createUseCase,
    updateUseCase,
    getUseCase,
    listUseCase,
    archiveUseCase,
    uploadAudioUseCase,
  );

  const tenantController = new TenantSarvamAgentController(
    listTenantUseCase,
    getTenantUseCase,
    updateVariablesUseCase,
    updateWelcomeMessageUseCase,
  );

  return {
    adminController,
    tenantController,
    repository,
    overrideRepository,
    billingRepository,
    useCases: {
      syncTelephonyConnections,
      chargeDueTelephonyRentals,
    },
    schedulers: {
      telephonyRental: telephonyRentalScheduler,
    },
    buildAdminRoutes: () =>
      buildAdminSarvamAgentRoutes(
        adminController,
        config.authenticate,
        config.authorize,
      ),
    buildTenantRoutes: () =>
      buildTenantSarvamAgentRoutes(tenantController, config.authenticate),
  };
}

