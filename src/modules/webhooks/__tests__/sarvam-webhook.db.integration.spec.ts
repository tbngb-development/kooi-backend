import { describe, it, expect, beforeAll, afterAll, beforeEach, afterEach, vi } from "vitest";
import { PrismaClient } from "@prisma/client";
import { randomUUID } from "crypto";
import { ProcessSarvamWebhookUseCase } from "../application/use-cases/process-sarvam-webhook.use-case";
import { PrismaSarvamWebhookRepository } from "../infrastructure/repositories/prisma-sarvam-webhook.repository";
import { SarvamLifecycleService } from "../application/services/sarvam-lifecycle.service";
import type { SarvamLeadCorrelationService } from "../application/services/sarvam-lead-correlation.service";
import type { SarvamWebhookAttemptPayload } from "../application/dto/sarvam-webhook.dto";
import { PrismaWalletRepository } from "../../wallet/infrastructure/repositories/prisma-wallet.repository";
import { DebitWalletForCallUseCase } from "../../wallet/application/use-cases/debit-wallet.use-case";
import type { PlanRepository } from "../../plans/application/interfaces/plan-repository.interface";
import type { CheckLowBalanceUseCase } from "../../wallet/application/use-cases/check-low-balance.use-case";
import type { CreditEnforcementOrchestrator } from "../../wallet/application/use-cases/credit-enforcement-orchestrator";
import type { Logger } from "../../../shared/logging/logger.interface";
import type { Queue } from "bull";

const DB_URL = (process.env.TEST_DATABASE_URL ?? process.env.DATABASE_URL ?? "").trim();

function assertSafeLocalTestDatabaseUrl(url: string): void {
  const lower = url.toLowerCase();
  if (["prod", "production", "staging"].some((m) => lower.includes(m))) {
    throw new Error(`Refusing to run DB integration test against non-test URL: ${url}`);
  }
  const parsed = new URL(url);
  if (!["localhost", "127.0.0.1"].includes(parsed.hostname)) {
    throw new Error(`Refusing to run DB integration test against non-local host: ${parsed.hostname}`);
  }
}

const describeWithDb = DB_URL ? describe : describe.skip;

describeWithDb("Sarvam webhook per-attempt PostgreSQL integration", () => {
  let prisma: PrismaClient;
  let webhookRepo: PrismaSarvamWebhookRepository;
  let walletRepo: PrismaWalletRepository;
  let debitUseCase: DebitWalletForCallUseCase;
  let useCase: ProcessSarvamWebhookUseCase;
  let mockQueue: Queue;

  const testSecret = "db-int-sarvam-secret";
  const sarvamCostPerMinutePaisa = 120;

  let tenantId: string;
  let planId: string;
  let planVersionId: string;
  let sarvamApiKeyId: string;
  let sarvamAgentId: string;
  let campaignId: string;
  let batchId: string;
  let leadId: string;
  let sarvamCampaignId: string;
  let sarvamCohortId: string;
  let userPhone: string;
  let initialBalance: number;

  const mockLogger: Logger = {
    info: vi.fn(),
    warn: vi.fn(),
    error: vi.fn(),
    debug: vi.fn(),
    child: vi.fn().mockReturnThis(),
  };

  function makeCorrelationService(): SarvamLeadCorrelationService {
    return {
      correlate: vi.fn().mockImplementation(async () => {
        const campaign = await prisma.campaign.findUniqueOrThrow({ where: { id: campaignId } });
        const batch = await prisma.leadBatch.findUniqueOrThrow({ where: { id: batchId } });
        const lead = await prisma.lead.findUniqueOrThrow({ where: { id: leadId } });
        return {
          success: true,
          data: {
            tenantId,
            campaign: {
              id: campaign.id,
              name: campaign.name,
              provider: "SARVAM" as const,
              sarvamCampaignId,
              sarvamAgentId,
              status: campaign.status,
            },
            batch: {
              id: batch.id,
              name: batch.name,
              provider: "SARVAM" as const,
              sarvamCohortId,
              status: batch.status,
            },
            lead: {
              id: lead.id,
              phone: lead.phone,
              name: lead.name,
              status: lead.status,
              metadata: {},
            },
            normalizedPhone: lead.phone,
          },
        };
      }),
    } as unknown as SarvamLeadCorrelationService;
  }

  function makePayload(
    overrides: Partial<SarvamWebhookAttemptPayload> & { attempt_id: string },
  ): SarvamWebhookAttemptPayload {
    return {
      app_id: `app-${sarvamAgentId}`,
      app_version: 1,
      campaign_id: sarvamCampaignId,
      cohort_id: sarvamCohortId,
      completion_status: "completed",
      connectivity_status: "connected",
      next_action_status: null,
      failure_reason: null,
      user_identifier: userPhone,
      user_phone_number: userPhone,
      agent_phone_number: "+918041234567",
      duration: 45,
      interaction_id: `inter-${overrides.attempt_id}`,
      retry_attempt: 0,
      executed_at: "2026-06-01T10:00:00.000Z",
      start_datetime: "2026-06-01T10:00:01.000Z",
      end_datetime: "2026-06-01T10:00:46.000Z",
      interaction_transcript: [
        { role: "agent", en_text: `Hello from ${overrides.attempt_id}` },
      ],
      output_agent_variables: { interest: "yes" },
      metadata: { secret: testSecret },
      ...overrides,
    };
  }

  beforeAll(async () => {
    assertSafeLocalTestDatabaseUrl(DB_URL);
    prisma = new PrismaClient({ datasources: { db: { url: DB_URL } } });
    await prisma.$connect();
  });

  afterAll(async () => {
    await prisma?.$disconnect();
  });

  beforeEach(async () => {
    vi.clearAllMocks();
    const suffix = randomUUID().slice(0, 8);
    tenantId = randomUUID();
    planId = randomUUID();
    planVersionId = randomUUID();
    sarvamApiKeyId = randomUUID();
    sarvamAgentId = randomUUID();
    campaignId = randomUUID();
    batchId = randomUUID();
    leadId = randomUUID();
    sarvamCampaignId = `sc-${suffix}`;
    sarvamCohortId = `sco-${suffix}`;
    userPhone = `+9198${String(Math.floor(Math.random() * 1e8)).padStart(8, "0")}`;
    initialBalance = 10000;

    await prisma.tenant.create({
      data: {
        id: tenantId,
        name: `Sarvam DB Test ${suffix}`,
        email: `sarvam-db-${suffix}@test.local`,
        voiceProvider: "SARVAM",
      },
    });
    await prisma.plan.create({
      data: { id: planId, name: `Plan ${suffix}`, slug: `plan-${suffix}` },
    });
    await prisma.planVersion.create({
      data: {
        id: planVersionId,
        planId,
        version: 1,
        status: "PUBLISHED",
        onboardingFee: 0,
        perMinuteRate: 150,
        billingMinimumSec: 30,
        billingIncrementSec: 15,
      },
    });
    await prisma.tenantPlan.create({
      data: {
        tenantId,
        planId,
        planVersionId,
        status: "ACTIVE",
      },
    });
    await prisma.wallet.create({
      data: {
        tenantId,
        cashBalance: initialBalance,
        bonusBalance: 0,
      },
    });
    await prisma.sarvamApiKey.create({
      data: {
        id: sarvamApiKeyId,
        tenantId,
        apiKeyEncrypted: "enc",
        workspaceId: `ws-${suffix}`,
        organizationId: `org-${suffix}`,
        createdBy: "test",
      },
    });
    await prisma.sarvamAgent.create({
      data: {
        id: sarvamAgentId,
        name: `Agent ${suffix}`,
        apiKeyId: sarvamApiKeyId,
        appId: `app-${suffix}`,
        createdBy: "test",
        outputVariables: [{ name: "interest", type: "string" }],
      },
    });
    await prisma.campaign.create({
      data: {
        id: campaignId,
        name: `Campaign ${suffix}`,
        tenantId,
        sarvamAgentId,
        provider: "SARVAM",
        sarvamCampaignId,
        status: "RUNNING",
      },
    });
    await prisma.leadBatch.create({
      data: {
        id: batchId,
        campaignId,
        tenantId,
        provider: "SARVAM",
        sarvamCohortId,
        status: "RUNNING",
      },
    });
    await prisma.lead.create({
      data: {
        id: leadId,
        phone: userPhone,
        tenantId,
        campaignId,
        batchId,
        status: "PENDING",
      },
    });

    const planRepo: Pick<PlanRepository, "getActivePlanForTenant"> = {
      getActivePlanForTenant: async (tId: string) => {
        const tp = await prisma.tenantPlan.findUnique({
          where: { tenantId: tId },
          include: { planVersion: true },
        });
        if (!tp) return null;
        return {
          tenantPlanId: tp.id,
          planId: tp.planId,
          planVersionId: tp.planVersionId,
          status: tp.status,
          perMinuteRate: tp.planVersion.perMinuteRate,
          onboardingFee: tp.planVersion.onboardingFee,
          billingMinimumSec: tp.planVersion.billingMinimumSec,
          billingIncrementSec: tp.planVersion.billingIncrementSec,
          creditLimit: tp.planVersion.creditLimit,
          warningThreshold: tp.planVersion.warningThreshold,
          isTrial: tp.planVersion.isTrial,
          currency: tp.planVersion.currency,
        } as any;
      },
    };

    walletRepo = new PrismaWalletRepository();
    const checkLowBalance = { execute: vi.fn().mockResolvedValue(undefined) } as unknown as CheckLowBalanceUseCase;
    const enforcement = { enforce: vi.fn().mockResolvedValue(undefined) } as unknown as CreditEnforcementOrchestrator;
    debitUseCase = new DebitWalletForCallUseCase(
      walletRepo,
      planRepo as PlanRepository,
      checkLowBalance,
      enforcement,
      mockLogger,
    );

    webhookRepo = new PrismaSarvamWebhookRepository(prisma);
    mockQueue = { add: vi.fn().mockResolvedValue({ id: "job-1" }) } as unknown as Queue;
    useCase = new ProcessSarvamWebhookUseCase(
      makeCorrelationService(),
      webhookRepo,
      mockLogger,
      testSecret,
      mockQueue,
      debitUseCase,
      sarvamCostPerMinutePaisa,
      new SarvamLifecycleService(webhookRepo, mockLogger),
    );
  });

  afterEach(async () => {
    await prisma.callGoalResult.deleteMany({ where: { call: { tenantId } } });
    await prisma.callAnalysis.deleteMany({ where: { tenantId } });
    await prisma.callReviewEvent.deleteMany({ where: { tenantId } });
    await prisma.call.deleteMany({ where: { tenantId } });
    await prisma.lead.deleteMany({ where: { tenantId } });
    await prisma.leadBatch.deleteMany({ where: { tenantId } });
    await prisma.campaign.deleteMany({ where: { tenantId } });
    await prisma.sarvamAgent.deleteMany({ where: { id: sarvamAgentId } });
    await prisma.sarvamApiKey.deleteMany({ where: { id: sarvamApiKeyId } });
    await prisma.walletTransaction.deleteMany({ where: { tenantId } });
    await prisma.wallet.deleteMany({ where: { tenantId } });
    await prisma.tenantPlan.deleteMany({ where: { tenantId } });
    await prisma.planVersion.deleteMany({ where: { id: planVersionId } });
    await prisma.plan.deleteMany({ where: { id: planId } });
    await prisma.tenant.deleteMany({ where: { id: tenantId } });
  });

  it("creates 3 separate Call rows for busy -> no_answer -> connected with independent data and single debit", async () => {
    const base = randomUUID().slice(0, 8);
    await useCase.execute(
      makePayload({
        attempt_id: `busy-${base}`,
        retry_attempt: 0,
        connectivity_status: "busy",
        completion_status: "failed",
        next_action_status: "retry",
        duration: 0,
        interaction_id: null,
        interaction_transcript: null,
        output_agent_variables: null,
        executed_at: "2026-06-01T10:00:00.000Z",
      }),
    );
    await useCase.execute(
      makePayload({
        attempt_id: `na-${base}`,
        retry_attempt: 1,
        connectivity_status: "no_answer",
        completion_status: "failed",
        next_action_status: "retry",
        duration: 0,
        interaction_id: null,
        interaction_transcript: null,
        output_agent_variables: null,
        executed_at: "2026-06-01T10:05:00.000Z",
      }),
    );
    await useCase.execute(
      makePayload({
        attempt_id: `conn-${base}`,
        retry_attempt: 2,
        connectivity_status: "connected",
        completion_status: "completed",
        next_action_status: null,
        duration: 45,
        executed_at: "2026-06-01T10:10:00.000Z",
      }),
    );

    const calls = await prisma.call.findMany({
      where: { leadId, batchId },
      orderBy: { createdAt: "asc" },
    });
    expect(calls).toHaveLength(3);
    expect(calls.map((c) => c.status)).toEqual(["BUSY", "NO_ANSWER", "COMPLETED"]);
    expect(calls.map((c) => c.reviewStatus)).toEqual([null, null, "PENDING"]);
    expect(calls.map((c) => (c.callHistory as any[]).length)).toEqual([1, 1, 1]);
    expect(calls.map((c) => (c.callHistory as any[])[0].retry_attempt + 1)).toEqual([1, 2, 3]);
    expect(calls[0].chargedAmount).toBeNull();
    expect(calls[1].chargedAmount).toBeNull();
    expect(calls[2].chargedAmount).toBe(113); // 45s @ 150p/min = ceil(45/60 * 150) = 113

    const debits = await prisma.walletTransaction.findMany({
      where: { tenantId, type: "DEBIT", sourceType: "CALL" },
    });
    expect(debits).toHaveLength(1);
    expect(debits[0].sourceId).toBe(calls[2].id);
    expect(debits[0].idempotencyKey).toBe(`sarvam:call:${tenantId}:conn-${base}`);

    const batch = await prisma.leadBatch.findUniqueOrThrow({ where: { id: batchId } });
    expect(batch.status).toBe("COMPLETED");
  });

  it("after a transaction rollback and redelivery, leaves one debit linked to the saved Call row with charge set", async () => {
    const attemptId = `rollback-${randomUUID().slice(0, 8)}`;
    const payload = makePayload({ attempt_id: attemptId, duration: 60 });

    // Force rollback AFTER debitInTransaction has executed inside the real DB transaction.
    let shouldFail = true;
    const flakyRepo: PrismaSarvamWebhookRepository = Object.create(webhookRepo);
    flakyRepo.executeInAdvisoryLock = (lockKey, operation) =>
      webhookRepo.executeInAdvisoryLock(lockKey, async (txRepo) => {
        const wrapped: typeof txRepo = Object.create(txRepo);
        wrapped.updateLeadStatus = async (lId, status) => {
          if (shouldFail) {
            shouldFail = false;
            throw new Error("Simulated failure after debit before commit");
          }
          return txRepo.updateLeadStatus(lId, status);
        };
        return operation(wrapped);
      });

    const flakyUseCase = new ProcessSarvamWebhookUseCase(
      makeCorrelationService(),
      flakyRepo,
      mockLogger,
      testSecret,
      mockQueue,
      debitUseCase,
      sarvamCostPerMinutePaisa,
      new SarvamLifecycleService(flakyRepo, mockLogger),
    );

    await expect(flakyUseCase.execute(payload)).rejects.toThrow(
      "Simulated failure after debit before commit",
    );

    // Rollback must leave zero Call rows, zero debits, and unchanged wallet balance.
    expect(await prisma.call.count({ where: { tenantId } })).toBe(0);
    expect(await prisma.walletTransaction.count({ where: { tenantId, type: "DEBIT" } })).toBe(0);
    expect((await prisma.wallet.findUniqueOrThrow({ where: { tenantId } })).cashBalance).toBe(
      initialBalance,
    );

    // Redelivery succeeds atomically with one debit linked to the saved Call row.
    const redelivered = await flakyUseCase.execute(payload);
    expect(redelivered.status).toBe("SUCCESS");

    const calls = await prisma.call.findMany({ where: { tenantId } });
    expect(calls).toHaveLength(1);
    const savedCall = calls[0];
    expect(savedCall.id).toBe(redelivered.callId);
    expect(savedCall.chargedAmount).toBe(150);
    expect(savedCall.billableSeconds).toBe(60);

    const debits = await prisma.walletTransaction.findMany({
      where: { tenantId, type: "DEBIT", sourceType: "CALL" },
    });
    expect(debits).toHaveLength(1);
    expect(debits[0].sourceId).toBe(savedCall.id);
    expect(debits[0].amount).toBe(150);
    expect(debits[0].idempotencyKey).toBe(`sarvam:call:${tenantId}:${attemptId}`);

    const walletAfter = await prisma.wallet.findUniqueOrThrow({ where: { tenantId } });
    expect(walletAfter.cashBalance).toBe(initialBalance - 150);
  });

  it("handles concurrent delivery of the same attempt_id with one Call row and one debit", async () => {
    const attemptId = `concurrent-${randomUUID().slice(0, 8)}`;
    const payload = makePayload({ attempt_id: attemptId, duration: 60 });

    const results = await Promise.all([
      useCase.execute(payload),
      useCase.execute(payload),
      useCase.execute(payload),
    ]);

    const successes = results.filter((r) => r.status === "SUCCESS");
    const ignored = results.filter((r) => r.status === "IDEMPOTENT_IGNORED");
    expect(successes).toHaveLength(1);
    expect(ignored).toHaveLength(2);

    expect(await prisma.call.count({ where: { sarvamAttemptId: attemptId } })).toBe(1);
    expect(await prisma.walletTransaction.count({ where: { tenantId, type: "DEBIT" } })).toBe(1);
  });

  it("ignores redelivery of an attempt_id found only in a legacy multi-entry callHistory", async () => {
    const oldAttemptId = `legacy-0-${randomUUID().slice(0, 8)}`;
    const latestAttemptId = `legacy-1-${randomUUID().slice(0, 8)}`;

    await prisma.call.create({
      data: {
        tenantId,
        campaignId,
        batchId,
        leadId,
        provider: "SARVAM",
        status: "COMPLETED",
        sarvamAttemptId: latestAttemptId,
        callHistory: [
          { attempt_id: oldAttemptId, retry_attempt: 0, status: "BUSY" },
          { attempt_id: latestAttemptId, retry_attempt: 1, status: "COMPLETED" },
        ],
      },
    });

    const res = await useCase.execute(
      makePayload({
        attempt_id: oldAttemptId,
        retry_attempt: 0,
        connectivity_status: "busy",
        completion_status: "failed",
        duration: 0,
      }),
    );

    expect(res.status).toBe("IDEMPOTENT_IGNORED");
    expect(await prisma.call.count({ where: { leadId, batchId } })).toBe(1);
  });

  it("handles out-of-order delivery without moving lead status or batch completion backwards", async () => {
    const base = randomUUID().slice(0, 8);
    await useCase.execute(
      makePayload({
        attempt_id: `ooo-1-${base}`,
        retry_attempt: 1,
        connectivity_status: "connected",
        completion_status: "completed",
        next_action_status: null,
        duration: 60,
        executed_at: "2026-06-01T10:10:00.000Z",
      }),
    );

    expect((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).status).toBe("CALLED");
    expect((await prisma.leadBatch.findUniqueOrThrow({ where: { id: batchId } })).status).toBe("COMPLETED");

    await useCase.execute(
      makePayload({
        attempt_id: `ooo-0-${base}`,
        retry_attempt: 0,
        connectivity_status: "busy",
        completion_status: "failed",
        next_action_status: "retry",
        duration: 0,
        interaction_id: null,
        interaction_transcript: null,
        output_agent_variables: null,
        executed_at: "2026-06-01T10:00:00.000Z",
      }),
    );

    expect(await prisma.call.count({ where: { leadId, batchId } })).toBe(2);
    expect((await prisma.lead.findUniqueOrThrow({ where: { id: leadId } })).status).toBe("CALLED");
    expect((await prisma.leadBatch.findUniqueOrThrow({ where: { id: batchId } })).status).toBe("COMPLETED");
  });

  it("keeps batch RUNNING when latest attempt is connected COMPLETED with short_duration_retry", async () => {
    const attemptId = `sdr-${randomUUID().slice(0, 8)}`;
    await useCase.execute(
      makePayload({
        attempt_id: attemptId,
        retry_attempt: 0,
        connectivity_status: "connected",
        completion_status: "completed",
        next_action_status: "short_duration_retry",
        duration: 4,
      }),
    );

    const saved = await prisma.call.findUniqueOrThrow({ where: { sarvamAttemptId: attemptId } });
    expect(saved.status).toBe("COMPLETED");
    expect(saved.reviewStatus).toBe("PENDING");
    expect((await prisma.leadBatch.findUniqueOrThrow({ where: { id: batchId } })).status).toBe("RUNNING");
  });
});
