import { PrismaAuthRepository } from "../modules/auth/infrastructure/repositories/prisma-auth.repository";
import { JwtTokenService } from "../modules/auth/infrastructure/services/jwt-token.service";
import { JwtPasswordResetTokenService } from "../modules/auth/infrastructure/services/jwt-password-reset-token.service";
import { JwtEmailVerificationTokenService } from "../modules/auth/infrastructure/services/jwt-email-verification-token.service";
import { BcryptPasswordService } from "../modules/auth/infrastructure/services/bcrypt-password.service";
import { AuthenticateMiddleware } from "../shared/middleware/authenticate";
import { AuthorizeMiddleware } from "../shared/middleware/authorize";
import { EnforcePlanMiddleware } from "../shared/middleware/enforce-plan";
import { EnforceTenantVerificationMiddleware } from "../shared/middleware/enforce-tenant-verification";
import redis from "../shared/config/database/redis";
import {
  BolnaClientFactory,
  type IBolnaClientFactory,
} from "../shared/config/external/bolna/bolna-client.factory";
import { ResendEmailService } from "../shared/config/external/email/resend.email";
import { ResendIdempotentEmailSender } from "../shared/config/external/email/resend-outbox-email.sender";
import { EmailOutboxRelay } from "../shared/config/external/email/outbox-relay";
import { PrismaEmailOutboxRepository } from "../shared/config/external/email/outbox-repository";
import {
  HttpDiscordEventsPublisher,
  type IDiscordEventsPublisher,
} from "../shared/config/external/notifications/discordevents-publisher";
import { OutboxDiscordEventsPublisher } from "../shared/config/external/notifications/outbox-publisher";
import { DiscordOutboxRelay } from "../shared/config/external/notifications/outbox-relay";
import { PrismaDiscordOutboxRepository } from "../shared/config/external/notifications/outbox-repository";
import { RedisOtpService } from "../modules/auth/infrastructure/services/redis-otp.service";

// Module container builders
import { buildAuthModule, type AuthModule } from "../modules/auth/container";
import {
  buildAssistantModule,
  type AssistantModule,
} from "../modules/assistants/container";
import {
  buildTenantModule,
  type TenantModule,
} from "../modules/tenants/container";
import {
  buildCampaignModule,
  type CampaignModule,
} from "../modules/campaigns/container";
import { SarvamCampaignClient } from "../modules/campaigns/infrastructure/clients/sarvam-campaign.client";
import { SarvamCohortClient } from "../modules/batches/infrastructure/clients/sarvam-cohort.client";
import {
  buildBatchModule,
  type BatchModule,
} from "../modules/batches/container";
import { buildLeadModule, type LeadModule } from "../modules/leads/container";
import {
  buildContactsModule,
  type ContactsModule,
} from "../modules/contacts/container";
import { buildCallModule, type CallModule } from "../modules/calls/container";
import {
  buildDashboardModule,
  type DashboardModule,
} from "../modules/dashboard/container";
import { buildUserModule, type UserModule } from "../modules/users/container";
import {
  buildWebhookModule,
  type WebhookModule,
} from "../modules/webhooks/container";
import { buildPlanModule, type PlanModule } from "../modules/plans/container";
import {
  buildSarvamApiKeyModule,
  type SarvamApiKeyModule,
} from "../modules/sarvam-api-keys/container";
import {
  buildSarvamAgentModule,
  type SarvamAgentModule,
} from "../modules/sarvam-agents/container";
import { env } from "../shared/config/env";
import {
  buildBolnaApiKeyModule,
  type BolnaApiKeyModule,
} from "../modules/bolna-api-keys/container";
import {
  buildWalletModule,
  type WalletModule,
} from "../modules/wallet/container";
import {
  buildPaymentModule,
  type PaymentModule,
} from "../modules/payments/container";
import {
  buildInviteModule,
  type InviteModule,
} from "../modules/invites/container";
import {
  buildTeamInvitationModule,
  type TeamInvitationModule,
} from "../modules/team-invitations/container";
import {
  buildPlatformAgentModule,
  type PlatformAgentModule,
} from "../modules/platform-agents/container";
import {
  buildExtractionModule,
  type ExtractionModule,
} from "../modules/extractions/container";
import {
  buildIndustryPackModule,
  type IndustryPackModule,
} from "../modules/industry-packs/container";
import {
  buildClassifierModule,
  type ClassifierModule,
} from "../modules/classifier/container";
import {
  buildPhoneNumberModule,
  type PhoneNumberModule,
} from "../modules/phone-numbers/container";
import {
  buildContactModule,
  type ContactModule,
} from "../modules/contact/container";
import {
  buildTenantApiKeyModule,
  type TenantApiKeyModule,
} from "../modules/tenant-api-keys/container";
import type { TenantApiKeyAuthMiddleware } from "../shared/middleware/tenant-api-key-auth";

// Repository Concrete Implementations for DI Wiring
import { PrismaRechargeRepository } from "../modules/payments/infrastructure/repositories/prisma-recharge.repository";
import { PrismaBolnaApiKeyRepository } from "../modules/bolna-api-keys/infrastructure/repositories/prisma-bolna-api-key.repository";
import { PrismaAssistantRepository } from "../modules/assistants/infrastructure/repositories/prisma-assistant.repository";
import { PrismaPlatformAgentRepository } from "../modules/platform-agents/infrastructure/repositories/prisma-platform-agent.repository";
import { PrismaPlanRepository } from "../modules/plans/infrastructure/repositories/prisma-plan.repository";
import { BolnaTemplateProviderImpl } from "../modules/platform-agents/infrastructure/services/bolna-template.provider";

// Logging
import type { Logger } from "../shared/logging/logger.interface";
import { createLogger } from "../shared/config/logging/winston.logger";

export interface AppContainer {
  logger: Logger;
  auth: AuthModule;
  assistants: AssistantModule;
  tenants: TenantModule;
  campaigns: CampaignModule;
  batches: BatchModule;
  contacts: ContactsModule;
  leads: LeadModule;
  calls: CallModule;
  dashboard: DashboardModule;
  users: UserModule;
  webhooks: WebhookModule;

  plans: PlanModule;
  bolnaApiKeys: BolnaApiKeyModule;
  wallet: WalletModule;
  payments: PaymentModule;
  invites: InviteModule;
  teamInvitations: TeamInvitationModule;
  platformAgents: PlatformAgentModule;
  extractions: ExtractionModule;
  industryPacks: IndustryPackModule;
  classifier: ClassifierModule;
  phoneNumbers: PhoneNumberModule;
  contact: ContactModule;
  tenantApiKeys: TenantApiKeyModule;
  sarvamApiKeys: SarvamApiKeyModule;
  sarvamAgents: SarvamAgentModule;
  tenantApiKeyAuth: TenantApiKeyAuthMiddleware;
  discordOutboxRelay: DiscordOutboxRelay;
  emailOutboxRelay: EmailOutboxRelay;

  // Backwards compatibility references
  assistantModule: AssistantModule;
  platformAgentModule: PlatformAgentModule;
  bolnaApiKeyModule: BolnaApiKeyModule;

  authenticate: AuthenticateMiddleware;
  authorize: AuthorizeMiddleware;
  enforcePlan: EnforcePlanMiddleware;
  enforceTenantVerification: EnforceTenantVerificationMiddleware;

  bolnaClientFactory: IBolnaClientFactory;
}

export function buildContainer(): AppContainer {
  const logger = createLogger();

  // Discord notification plumbing is shared by every emitting module.
  const discordHttpPublisher = new HttpDiscordEventsPublisher(
    env.discordNotifications,
    logger,
  );
  const discordOutboxRepository = new PrismaDiscordOutboxRepository();
  const discordEventsPublisher: IDiscordEventsPublisher =
    env.discordNotifications.outboxEnabled
      ? new OutboxDiscordEventsPublisher(
          discordOutboxRepository,
          logger,
          env.discordNotifications.enabled,
          env.discordNotifications.environment,
        )
      : discordHttpPublisher;
  const discordOutboxRelay = new DiscordOutboxRelay({
    outbox: discordOutboxRepository,
    sender: discordHttpPublisher,
    logger,
    enabled:
      env.discordNotifications.enabled &&
      env.discordNotifications.outboxEnabled,
    pollMs: env.discordNotifications.outboxPollMs,
    batchSize: env.discordNotifications.outboxBatchSize,
  });

  // ── Infrastructure & Shared Drivers ──────────────────────────────────
  const authRepository = new PrismaAuthRepository();
  const tokenService = new JwtTokenService();
  const passwordService = new BcryptPasswordService();
  const email = new ResendEmailService(logger.child({ module: "email" }));
  const emailOutboxRepository = new PrismaEmailOutboxRepository();
  const emailOutboxRelay = new EmailOutboxRelay({
    outbox: emailOutboxRepository,
    sender: new ResendIdempotentEmailSender(
      logger.child({ module: "email-outbox" }),
    ),
    logger,
    enabled: env.emailOutbox.enabled,
    pollMs: env.emailOutbox.pollMs,
    batchSize: env.emailOutbox.batchSize,
    maxAttempts: env.emailOutbox.maxAttempts,
    baseBackoffMs: env.emailOutbox.baseBackoffMs,
    staleAfterMs: env.emailOutbox.staleAfterMs,
  });
  const otpService = new RedisOtpService(redis);
  const passwordResetTokenService = new JwtPasswordResetTokenService(redis);
  const emailVerificationTokenService = new JwtEmailVerificationTokenService(redis);

  const apiKeyRepository = new PrismaBolnaApiKeyRepository();
  const bolnaClientFactory = new BolnaClientFactory(
    apiKeyRepository,
    logger.child({ module: "bolna-factory" }),
  );

  const rechargeRepository = new PrismaRechargeRepository();

  // ── Core Repositories Instantiated for Cross-Module Wiring ───────────
  const assistantRepo = new PrismaAssistantRepository();
  const platformAgentRepo = new PrismaPlatformAgentRepository();
  const templateProvider = new BolnaTemplateProviderImpl(apiKeyRepository);

  // ── Module Construction ─────────────────────────────────────────────

  // 1. Auth Module
  const auth = buildAuthModule({
    authRepository,
    tokenService,
    passwordService,
    otpService,
    passwordResetTokenService,
    emailVerificationTokenService,
    emailService: email,
    logger,
  });

  // 2. Core Repositories & Platform Agents Module
  const planRepo = new PrismaPlanRepository();

  const platformAgents = buildPlatformAgentModule({
    platformAgentRepo,
    templateProvider,
    logger,
  });

  // 3. Bolna API Keys Module (requires cross-module cloning parameters)
  const bolnaApiKeys = buildBolnaApiKeyModule({
    assistantRepo,
    platformAgentRepo,
    templateProvider,
    cloneAgentUseCase: platformAgents.cloneAgentToWorkspaceUseCase,
    logger,
  });

  const enforcePlan = new EnforcePlanMiddleware(planRepo);

  const sarvamApiKeys = buildSarvamApiKeyModule({
    encryptionSecret: env.sarvam.encryptionSecret,
    logger,
  });

  const sarvamCampaignClient = new SarvamCampaignClient(
    env.sarvam.apiUrl,
    logger,
  );

  // 4. Wallet Module
  const wallet = buildWalletModule({
    planRepository: planRepo,
    email,
    emailOutboxRepository,
    logger,
    eventPublisher: discordEventsPublisher,
    bolnaClientFactory,
    sarvamCampaignClient,
    sarvamEncryptionService: sarvamApiKeys.encryptionService,
  });

  // 5. Plans Module (with wallet and Bolna key auto-assignment for free trial onboarding)
  const plans = buildPlanModule({
    repository: planRepo,
    walletRepository: wallet.repository,
    autoAssignKey: bolnaApiKeys.useCases.autoAssignKey,
    logger,
  });

  // 6. Payments Module — durable outbox for Discord notifications
  const payments = buildPaymentModule({
    walletRepository: wallet.repository,
    planRepository: planRepo,
    autoAssignKey: bolnaApiKeys.useCases.autoAssignKey,
    email,
    logger,
    paymentEventPublisher: discordEventsPublisher,
  });

  // 7. Invites Module
  const invites = buildInviteModule({
    planRepository: plans.repository,
    authRepository,
    walletRepository: wallet.repository,
    rechargeRepository,
    autoAssignKeyUseCase: bolnaApiKeys.useCases.autoAssignKey,
    passwordService,
    tokenService,
    emailService: email,
  });

  // Team invitations — full lifecycle, sharing the canonical session issuer.
  const teamInvitations = buildTeamInvitationModule({
    planRepository: plans.repository,
    authRepository,
    passwordService,
    sessionIssuer: auth.selectTenantUseCase,
    logger,
  });

  // 8. Assistants Module
  const assistants = buildAssistantModule({ bolnaClientFactory });

  const classifier = buildClassifierModule({ logger });
  const extractions = buildExtractionModule({ logger });

  const tenantApiKeys = buildTenantApiKeyModule(logger);

  const tenants = buildTenantModule({
    otpService,
    emailService: email,
    redis,
    logger,
    bolnaApiKeyRepository: bolnaApiKeys.repository,
    sarvamApiKeyRepository: sarvamApiKeys.repository,
  });

  const calls = buildCallModule({
    bolnaClientFactory,
    callWalletGuard: wallet.guards.callWalletGuard,
    voiceProviderService: tenants.voiceProviderService,
    walletRepo: wallet.repository,
    debitWalletForCall: wallet.useCases.debitWalletForCall,
    classifierQueue: classifier.queue,
    processClassifierExtractionUseCase:
      classifier.useCases.processClassifierExtraction,
    classifierRepo: classifier.repository,
    sarvamEncryptionService: sarvamApiKeys.encryptionService,
    logger,
  });

  const enforceTenantVerification = new EnforceTenantVerificationMiddleware(
    planRepo,
    tenants.repository,
    logger,
  );

  const authenticate = new AuthenticateMiddleware(tokenService, authRepository);
  const authorize = new AuthorizeMiddleware();

  const sarvamAgents = buildSarvamAgentModule({
    sarvamApiKeyRepository: sarvamApiKeys.repository,
    walletRepository: wallet.repository,
    checkLowBalance: wallet.useCases.checkLowBalance,
    creditEnforcement: wallet.useCases.creditEnforcement,
    emailOutboxRepository,
    authenticate,
    authorize,
    logger,
    eventPublisher: discordEventsPublisher,
  });

  sarvamApiKeys.useCases.update.setOnStatusChanged(
    async (tenantId, updatedBy) => {
      await sarvamAgents.useCases.syncTelephonyConnections.execute({
        tenantId,
        triggeredBy: updatedBy,
      });
    },
  );

  const sarvamCohortClient = new SarvamCohortClient(env.sarvam.apiUrl, logger?.child({ component: "SarvamCohortClient" }));

  const campaigns = buildCampaignModule({
    logger,
    voiceProviderService: tenants.voiceProviderService,
    sarvamCampaignClient,
    sarvamEncryptionService: sarvamApiKeys.encryptionService,
    eventPublisher: discordEventsPublisher,
  });

  // Built after campaigns so lifecycle notifications can be shared with the
  // webhook reconciliation services.
  const webhooks = buildWebhookModule({
    debitWalletForCall: wallet.useCases.debitWalletForCall,
    creditEnforcement: wallet.useCases.creditEnforcement,
    classifierQueue: classifier.queue,
    materializeCallExtractions: extractions.useCases.materializeCallExtractions,
    campaignNotifications: campaigns.notifications,
    logger,
  });

  const batches = buildBatchModule({
    bolnaClientFactory,
    checkBalanceForBatch: wallet.useCases.checkBalanceForBatch,
    logger,
    sarvamCohortClient,
    sarvamCampaignClient,
    sarvamEncryptionService: sarvamApiKeys.encryptionService,
    syncCampaignLifecycle: campaigns.useCases.syncSarvamCampaignLifecycle,
    callingWindowService: campaigns.useCases.callingWindow,
    eventPublisher: discordEventsPublisher,
  });

  return {
    logger,
    auth,
    assistants,
    tenants,
    campaigns,
    batches,
    contacts: buildContactsModule(),
    leads: buildLeadModule(),
    calls,
    dashboard: buildDashboardModule(),
    users: buildUserModule(),
    webhooks,

    platformAgents,
    extractions,
    industryPacks: buildIndustryPackModule(),

    plans,
    bolnaApiKeys,
    wallet,
    payments,
    invites,
    teamInvitations,
    classifier,
    phoneNumbers: buildPhoneNumberModule({
      walletRepository: wallet.repository,
      checkLowBalance: wallet.useCases.checkLowBalance,
      creditEnforcement: wallet.useCases.creditEnforcement,
      emailOutboxRepository,
      logger,
    }),
    contact: buildContactModule(logger),
    tenantApiKeys,
    sarvamApiKeys,
    sarvamAgents,
    tenantApiKeyAuth: tenantApiKeys.authMiddleware,
    discordOutboxRelay,
    emailOutboxRelay,

    // Aliased references preserving clean DI architecture
    assistantModule: assistants,
    platformAgentModule: platformAgents,
    bolnaApiKeyModule: bolnaApiKeys,

    authenticate,
    authorize,
    enforcePlan,
    enforceTenantVerification,
    bolnaClientFactory,
  };
}
