import { describe, it, expect, vi, beforeEach } from "vitest";
import type {
  SarvamTelephonyConnectionBilling,
  WalletTransaction,
} from "@prisma/client";
import { SyncTenantTelephonyConnectionsUseCase } from "../application/use-cases/billing/sync-tenant-telephony-connections.use-case";
import { ChargeDueTelephonyRentalsUseCase } from "../application/use-cases/billing/charge-due-telephony-rentals.use-case";
import { CreateSarvamAgentUseCase } from "../application/use-cases/admin/create-sarvam-agent.use-case";
import { UpdateSarvamAgentUseCase } from "../application/use-cases/admin/update-sarvam-agent.use-case";
import { ArchiveSarvamAgentUseCase } from "../application/use-cases/admin/archive-sarvam-agent.use-case";
import { UpdateSarvamApiKeyUseCase } from "../../sarvam-api-keys/application/use-cases/update-sarvam-api-key.use-case";
import { SarvamAgentMapper } from "../application/mappers/sarvam-agent.mapper";
import type {
  ActiveTenantConnectionInput,
  ChargeConnectionCycleInput,
  ChargeConnectionCycleResult,
  DueTelephonyConnectionBilling,
  ISarvamConnectionBillingRepository,
} from "../application/interfaces/sarvam-connection-billing-repository.interface";
import type { WalletRepository } from "../../wallet/application/interfaces/wallet-repository.interface";
import type { CheckLowBalanceUseCase } from "../../wallet/application/use-cases/check-low-balance.use-case";
import type { CreditEnforcementOrchestrator } from "../../wallet/application/use-cases/credit-enforcement-orchestrator";
import type { IEmailOutboxRepository } from "../../../shared/config/external/email/outbox-repository.types";
import {
  computeNextCycleDueDate,
  getIstDayOfMonth,
  shouldSuspendForDunning,
} from "../domain/rules/telephony-billing.rules";
import { validateConnectionConfigs } from "../domain/rules/sarvam-agent-config.rules";
import { ValidationError } from "../../../shared/errors/validation.error";

class InMemoryBillingRepo implements ISarvamConnectionBillingRepository {
  public activeConnectionsByTenant = new Map<string, ActiveTenantConnectionInput[]>();
  public rows: SarvamTelephonyConnectionBilling[] = [];
  public inactiveTenants = new Set<string>();
  public cashBalanceByTenant = new Map<string, number>();
  public bonusBalanceByTenant = new Map<string, number>();
  public debits: Array<{
    tenantId: string;
    amount: number;
    idempotencyKey: string;
    cashBalanceAfter: number;
    bonusBalanceAfter: number;
  }> = [];
  public dunningNotices: Array<{ tenantId: string; billingId: string }> = [];

  async findByTenantId(tenantId: string) {
    return this.rows.filter((r) => r.tenantId === tenantId);
  }

  async findActiveByTenantId(tenantId: string) {
    return this.rows.filter((r) => r.tenantId === tenantId && r.isActive);
  }

  async findByTenantIds(tenantIds: string[]) {
    return this.rows.filter((r) => tenantIds.includes(r.tenantId));
  }

  async findActiveByTenantIds(tenantIds: string[]) {
    return this.rows.filter(
      (r) => tenantIds.includes(r.tenantId) && r.isActive,
    );
  }

  async listActiveConnectionsForTenant(tenantId: string) {
    return this.activeConnectionsByTenant.get(tenantId) ?? [];
  }

  async syncTenantConnections(
    tenantId: string,
    activeConnections: ActiveTenantConnectionInput[],
  ) {
    const now = new Date();
    const activeKeys = new Set(
      activeConnections.map((c) => `${c.connectionId}::${c.agentPhoneNumber}`),
    );
    for (const row of this.rows) {
      if (
        row.tenantId === tenantId &&
        row.isActive &&
        !activeKeys.has(`${row.connectionId}::${row.agentPhoneNumber}`)
      ) {
        row.isActive = false;
        row.pausedAt = now;
      }
    }

    const hasNonNegativeCash = (this.cashBalanceByTenant.get(tenantId) ?? 0) >= 0;
    const activeRows: SarvamTelephonyConnectionBilling[] = [];
    for (const conn of activeConnections) {
      let existing = this.rows.find(
        (r) =>
          r.tenantId === tenantId &&
          r.connectionId === conn.connectionId &&
          r.agentPhoneNumber === conn.agentPhoneNumber,
      );
      if (!existing) {
        existing = {
          id: `bill-${this.rows.length + 1}`,
          tenantId,
          connectionId: conn.connectionId,
          agentPhoneNumber: conn.agentPhoneNumber,
          monthlyRentalPaisa: conn.monthlyRentalPaisa,
          isActive: true,
          billingAnchorDay: null,
          billingCycleCount: 0,
          consecutiveUnpaidCycles: 0,
          pausedAt: null,
          suspendedForNonPaymentAt: null,
          nextDueDate: null,
          lastBilledAt: null,
          createdAt: now,
          updatedAt: now,
        };
        this.rows.push(existing);
      } else {
        existing.monthlyRentalPaisa = conn.monthlyRentalPaisa;
        if (existing.suspendedForNonPaymentAt && hasNonNegativeCash) {
          existing.suspendedForNonPaymentAt = null;
          existing.consecutiveUnpaidCycles = 0;
          existing.isActive = true;
        } else if (!existing.suspendedForNonPaymentAt) {
          existing.isActive = true;
        }
      }
      activeRows.push(existing);
    }
    return activeRows;
  }

  async findDueBillings(now = new Date()): Promise<DueTelephonyConnectionBilling[]> {
    return this.rows
      .filter(
        (r) =>
          r.isActive &&
          !r.suspendedForNonPaymentAt &&
          r.monthlyRentalPaisa > 0 &&
          (r.nextDueDate === null || r.nextDueDate <= now) &&
          !this.inactiveTenants.has(r.tenantId),
      )
      .map((r) => ({
        id: r.id,
        tenantId: r.tenantId,
        connectionId: r.connectionId,
        agentPhoneNumber: r.agentPhoneNumber,
        monthlyRentalPaisa: r.monthlyRentalPaisa,
        billingAnchorDay: r.billingAnchorDay,
        billingCycleCount: r.billingCycleCount,
        consecutiveUnpaidCycles: r.consecutiveUnpaidCycles,
        pausedAt: r.pausedAt,
        suspendedForNonPaymentAt: r.suspendedForNonPaymentAt,
        nextDueDate: r.nextDueDate,
        lastBilledAt: r.lastBilledAt,
        tenant: {
          id: r.tenantId,
          name: `Tenant ${r.tenantId}`,
          email: `${r.tenantId}@example.com`,
          isActive: true,
        },
      }));
  }

  async chargeCycleAtomically(
    input: ChargeConnectionCycleInput,
  ): Promise<ChargeConnectionCycleResult> {
    const now = input.now ?? new Date();
    const row = this.rows.find((r) => r.id === input.billingId);
    if (!row) return { charged: false, reason: "NOT_FOUND", billing: null };
    if (row.suspendedForNonPaymentAt) {
      return {
        charged: false,
        reason: "DUNNING_SUSPENDED",
        billing: row,
        dunningSuspended: true,
      };
    }
    if (!row.isActive) return { charged: false, reason: "INACTIVE", billing: row };
    if (row.monthlyRentalPaisa <= 0) {
      return { charged: false, reason: "ZERO_RENTAL", billing: row };
    }
    if (row.nextDueDate && row.nextDueDate > now) {
      return { charged: false, reason: "NOT_DUE", billing: row };
    }
    if (
      (input.requireActiveTenantPlan ?? true) &&
      this.inactiveTenants.has(row.tenantId)
    ) {
      row.pausedAt = row.pausedAt ?? now;
      return { charged: false, reason: "TENANT_OR_PLAN_INACTIVE", billing: row };
    }

    const cashBefore = this.cashBalanceByTenant.get(row.tenantId) ?? 0;
    const bonusBefore = this.bonusBalanceByTenant.get(row.tenantId) ?? 0;
    if (
      shouldSuspendForDunning({
        consecutiveUnpaidCycles: row.consecutiveUnpaidCycles,
        cashBalancePaisa: cashBefore,
        effectiveAvailableBalancePaisa: cashBefore + bonusBefore,
      })
    ) {
      row.isActive = false;
      row.pausedAt = now;
      row.suspendedForNonPaymentAt = now;
      this.dunningNotices.push({ tenantId: row.tenantId, billingId: row.id });
      return {
        charged: false,
        reason: "DUNNING_SUSPENDED",
        billing: { ...row },
        dunningSuspended: true,
      };
    }

    const isInitialCharge = row.nextDueDate === null;
    const anchor = row.billingAnchorDay ?? getIstDayOfMonth(now);
    const nextDueDate = computeNextCycleDueDate({
      currentDueDate: row.nextDueDate,
      pausedAt: row.pausedAt,
      anchorDay: anchor,
      now,
    });
    const nextCycle = row.billingCycleCount + 1;
    const idempotencyKey = `telephony_rental:${row.id}:cycle:${nextCycle}`;

    const cashAfter = cashBefore - row.monthlyRentalPaisa;
    this.cashBalanceByTenant.set(row.tenantId, cashAfter);

    const totalAfter = cashAfter + bonusBefore;
    row.billingAnchorDay = anchor;
    row.billingCycleCount = nextCycle;
    row.consecutiveUnpaidCycles =
      cashAfter < 0 && totalAfter <= 0 ? row.consecutiveUnpaidCycles + 1 : 0;
    row.pausedAt = null;
    row.nextDueDate = nextDueDate;
    row.lastBilledAt = now;

    this.debits.push({
      tenantId: row.tenantId,
      amount: row.monthlyRentalPaisa,
      idempotencyKey,
      cashBalanceAfter: cashAfter,
      bonusBalanceAfter: bonusBefore,
    });

    const tx = {
      id: `tx-${this.debits.length}`,
      walletId: `w-${row.tenantId}`,
      tenantId: row.tenantId,
      type: "DEBIT",
      amount: row.monthlyRentalPaisa,
      cashDelta: -row.monthlyRentalPaisa,
      bonusDelta: 0,
      cashBalanceAfter: cashAfter,
      bonusBalanceAfter: bonusBefore,
      currency: "INR",
      description: "Monthly telephony rental",
      sourceType: "TELEPHONY_RENTAL",
      sourceId: row.id,
      idempotencyKey,
      createdAt: now,
      createdBy: input.createdBy ?? "SYSTEM",
    } as WalletTransaction;

    return {
      charged: true,
      billing: { ...row },
      transaction: tx,
      tenant: {
        id: row.tenantId,
        name: `Tenant ${row.tenantId}`,
        email: `${row.tenantId}@example.com`,
      },
      billedAt: now,
      nextDueDate,
      isInitialCharge,
    };
  }
}

describe("Sarvam Telephony Connection Rental Billing", () => {
  let billingRepo: InMemoryBillingRepo;
  let walletRepo: WalletRepository;
  let checkLowBalance: CheckLowBalanceUseCase;
  let creditEnforcement: CreditEnforcementOrchestrator;
  let emailOutbox: IEmailOutboxRepository;

  beforeEach(() => {
    billingRepo = new InMemoryBillingRepo();
    walletRepo = {
      ensureWallet: vi.fn().mockResolvedValue({}),
    } as unknown as WalletRepository;
    checkLowBalance = {
      execute: vi.fn().mockResolvedValue(undefined),
    } as unknown as CheckLowBalanceUseCase;
    creditEnforcement = {
      enforce: vi.fn().mockResolvedValue({ action: "RESOLVED" }),
    } as unknown as CreditEnforcementOrchestrator;
    emailOutbox = {
      enqueue: vi.fn().mockResolvedValue({}),
    } as unknown as IEmailOutboxRepository;
  });

  it("rejects duplicate (connection_id, agent_phone_number) within one agent but allows same connection_id with different numbers", () => {
    const valid = validateConnectionConfigs([
      {
        connection_id: "conn_1",
        agent_phone_number: "+918000000001",
        monthly_rental_paisa: 50000,
      },
      {
        connection_id: "conn_1",
        agent_phone_number: "+918000000002",
        monthly_rental_paisa: 30000,
      },
    ]);
    expect(valid).toHaveLength(2);
    expect(valid[0].monthly_rental_paisa).toBe(50000);

    expect(() =>
      validateConnectionConfigs([
        { connection_id: "conn_1", agent_phone_number: "+918000000001" },
        { connection_id: "conn_1", agent_phone_number: "+918000000001" },
      ]),
    ).toThrow(ValidationError);
  });

  it("charges 1 month upfront per unique pair, deduplicates post-hooks to once per tenant, and skips zero-rental rows", async () => {
    billingRepo.cashBalanceByTenant.set("t1", 100000);
    billingRepo.bonusBalanceByTenant.set("t1", 50000);
    billingRepo.activeConnectionsByTenant.set("t1", [
      {
        connectionId: "conn_1",
        agentPhoneNumber: "+918000000001",
        monthlyRentalPaisa: 50000,
      },
      {
        connectionId: "conn_1",
        agentPhoneNumber: "+918000000002",
        monthlyRentalPaisa: 30000,
      },
      {
        connectionId: "conn_free",
        agentPhoneNumber: "+918000000003",
        monthlyRentalPaisa: 0,
      },
    ]);

    const syncUseCase = new SyncTenantTelephonyConnectionsUseCase(
      billingRepo,
      walletRepo,
      checkLowBalance,
      creditEnforcement,
      emailOutbox,
    );

    const rows = await syncUseCase.execute({ tenantId: "t1", triggeredBy: "admin-1" });

    expect(billingRepo.debits).toHaveLength(2);
    expect(billingRepo.cashBalanceByTenant.get("t1")).toBe(20000);
    expect(billingRepo.bonusBalanceByTenant.get("t1")).toBe(50000);
    // Deduped once per tenant even when 2 connections were charged
    expect(checkLowBalance.execute).toHaveBeenCalledTimes(1);
    expect(creditEnforcement.enforce).toHaveBeenCalledTimes(1);

    const freeRow = rows.find((r) => r.connectionId === "conn_free");
    expect(freeRow?.nextDueDate).toBeNull();
  });

  it("defers upfront charge when TenantPlan is inactive and picks up nextDueDate = null once plan activates", async () => {
    billingRepo.inactiveTenants.add("t1");
    billingRepo.cashBalanceByTenant.set("t1", 100000);
    billingRepo.activeConnectionsByTenant.set("t1", [
      {
        connectionId: "conn_1",
        agentPhoneNumber: "+918000000001",
        monthlyRentalPaisa: 50000,
      },
    ]);

    const syncUseCase = new SyncTenantTelephonyConnectionsUseCase(
      billingRepo,
      walletRepo,
      checkLowBalance,
      creditEnforcement,
      emailOutbox,
    );
    const deferredRows = await syncUseCase.execute({ tenantId: "t1" });
    expect(billingRepo.debits).toHaveLength(0);
    expect(deferredRows[0].nextDueDate).toBeNull();

    // Tenant plan becomes ACTIVE -> recurring sweep sees nextDueDate = null and charges initial cycle
    billingRepo.inactiveTenants.delete("t1");
    const chargeDue = new ChargeDueTelephonyRentalsUseCase(
      billingRepo,
      walletRepo,
      checkLowBalance,
      creditEnforcement,
      emailOutbox,
    );
    const sweep = await chargeDue.execute(new Date("2026-12-03T06:00:00.000Z"));
    expect(sweep).toEqual({ processed: 1, skipped: 0, failed: 0 });
    expect(billingRepo.debits).toHaveLength(1);
    expect(billingRepo.rows[0].nextDueDate).not.toBeNull();
  });

  it("catches up missed active cycles (bounded to max 3 per sweep) instead of forgiving downtime", async () => {
    billingRepo.cashBalanceByTenant.set("t1", 500000);
    billingRepo.rows.push({
      id: "bill-catchup",
      tenantId: "t1",
      connectionId: "conn_1",
      agentPhoneNumber: "+918000000001",
      monthlyRentalPaisa: 50000,
      isActive: true,
      billingAnchorDay: 10,
      billingCycleCount: 1,
      consecutiveUnpaidCycles: 0,
      pausedAt: null,
      suspendedForNonPaymentAt: null,
      nextDueDate: new Date("2026-01-10T04:30:00.000Z"),
      lastBilledAt: new Date("2025-12-10T04:30:00.000Z"),
      createdAt: new Date("2025-12-10T04:30:00.000Z"),
      updatedAt: new Date("2025-12-10T04:30:00.000Z"),
    });

    const chargeDue = new ChargeDueTelephonyRentalsUseCase(
      billingRepo,
      walletRepo,
      checkLowBalance,
      creditEnforcement,
      emailOutbox,
    );

    // 4 months overdue -> bounded to 3 catchup cycles in a single run
    const res = await chargeDue.execute(new Date("2026-04-15T04:30:00.000Z"));
    expect(res).toEqual({ processed: 3, skipped: 0, failed: 0 });
    expect(billingRepo.debits).toHaveLength(3);
    expect(billingRepo.rows[0].nextDueDate?.toISOString()).toBe(
      "2026-04-10T04:30:00.000Z",
    );
    expect(checkLowBalance.execute).toHaveBeenCalledTimes(1);
  });

  it("suspends billing after 2 consecutive unpaid cycles instead of accruing unbounded overdraft", async () => {
    billingRepo.cashBalanceByTenant.set("t1", 10000); // Will overdraft on cycle 1 (-40000)
    billingRepo.activeConnectionsByTenant.set("t1", [
      {
        connectionId: "conn_1",
        agentPhoneNumber: "+918000000001",
        monthlyRentalPaisa: 50000,
      },
    ]);

    const syncUseCase = new SyncTenantTelephonyConnectionsUseCase(
      billingRepo,
      walletRepo,
      checkLowBalance,
      creditEnforcement,
      emailOutbox,
    );
    await syncUseCase.execute({ tenantId: "t1" });
    expect(billingRepo.rows[0].consecutiveUnpaidCycles).toBe(1);
    expect(billingRepo.cashBalanceByTenant.get("t1")).toBe(-40000);

    const chargeDue = new ChargeDueTelephonyRentalsUseCase(
      billingRepo,
      walletRepo,
      checkLowBalance,
      creditEnforcement,
      emailOutbox,
    );

    // Cycle 2 unpaid -> -90000, consecutiveUnpaidCycles = 2
    const due2 = new Date(billingRepo.rows[0].nextDueDate!.getTime() + 1000);
    await chargeDue.execute(due2);
    expect(billingRepo.rows[0].consecutiveUnpaidCycles).toBe(2);
    expect(billingRepo.cashBalanceByTenant.get("t1")).toBe(-90000);

    // Cycle 3 -> dunning limit stops further overdraft and suspends row
    const due3 = new Date(billingRepo.rows[0].nextDueDate!.getTime() + 1000);
    const res3 = await chargeDue.execute(due3);
    expect(res3).toEqual({ processed: 0, skipped: 1, failed: 0 });
    expect(billingRepo.rows[0].isActive).toBe(false);
    expect(billingRepo.rows[0].suspendedForNonPaymentAt).not.toBeNull();
    expect(billingRepo.cashBalanceByTenant.get("t1")).toBe(-90000);
    expect(billingRepo.dunningNotices).toHaveLength(1);
  });

  it("isolates billing errors so create/update/archive/API-key mutations do not fail", async () => {
    const failingSync = {
      execute: vi.fn().mockRejectedValue(new Error("DB transient outage")),
    } as unknown as SyncTenantTelephonyConnectionsUseCase;
    const logger = {
      info: vi.fn(),
      warn: vi.fn(),
      error: vi.fn(),
      debug: vi.fn(),
      child: vi.fn().mockReturnThis(),
    };
    const mapper = new SarvamAgentMapper();
    const baseAgent = {
      id: "agent-1",
      name: "Agent A",
      apiKeyId: "key-1",
      appId: "app-1",
      appVersion: 1,
      attemptsPerSecond: 1,
      gender: null,
      type: "OUTBOUND",
      audioUrl: null,
      audioRecordings: [],
      agentVariables: [],
      welcomeMessage: { defaultMessage: "Hi" },
      outputVariables: [],
      connectionConfigs: [
        {
          connection_id: "conn_1",
          agent_phone_number: "+918000000001",
          monthly_rental_paisa: 50000,
        },
      ],
      retryConfig: { max_retries: 0 },
      allowedSchedule: null,
      allowTenantVisible: true,
      status: "ACTIVE",
      createdBy: "admin-1",
      createdAt: new Date(),
      updatedAt: new Date(),
      goals: [],
      apiKey: {
        id: "key-1",
        tenantId: "t1",
        workspaceId: "w1",
        organizationId: "o1",
        isActive: true,
        tenant: { id: "t1", name: "Acme", email: "a@b.com" },
      },
    };

    const repo = {
      existsForApiKeyAndAppId: vi.fn().mockResolvedValue(false),
      create: vi.fn().mockResolvedValue(baseAgent),
      findById: vi.fn().mockResolvedValue(baseAgent),
      update: vi.fn().mockResolvedValue(baseAgent),
      archive: vi.fn().mockResolvedValue({ ...baseAgent, status: "ARCHIVED" }),
      hasDependentRecords: vi.fn().mockResolvedValue({
        hasDependents: false,
        campaignCount: 0,
        callCount: 0,
      }),
    } as any;
    const apiKeyRepo = {
      findById: vi.fn().mockResolvedValue({
        id: "key-1",
        tenantId: "t1",
        isActive: true,
      }),
    } as any;

    const createUC = new CreateSarvamAgentUseCase(
      repo,
      apiKeyRepo,
      mapper,
      logger,
      failingSync,
    );
    await expect(
      createUC.execute({
        name: "Agent A",
        apiKeyId: "key-1",
        appId: "app-1",
        appVersion: 1,
        connectionConfigs: [
          { connection_id: "conn_1", agent_phone_number: "+918000000001" },
        ],
        createdBy: "admin-1",
      }),
    ).resolves.toMatchObject({ id: "agent-1" });

    const updateUC = new UpdateSarvamAgentUseCase(
      repo,
      apiKeyRepo,
      mapper,
      logger,
      undefined,
      failingSync,
    );
    await expect(
      updateUC.execute({
        id: "agent-1",
        status: "ARCHIVED",
        updatedBy: "admin-1",
      }),
    ).resolves.toMatchObject({ id: "agent-1" });

    const archiveUC = new ArchiveSarvamAgentUseCase(
      repo,
      mapper,
      logger,
      failingSync,
    );
    await expect(archiveUC.execute("agent-1", "admin-1")).resolves.toMatchObject({
      id: "agent-1",
    });

    const apiKeyUpdateUC = new UpdateSarvamApiKeyUseCase(
      {
        findById: vi.fn().mockResolvedValue({
          id: "key-1",
          tenantId: "t1",
          isActive: true,
        }),
        update: vi.fn().mockResolvedValue({
          id: "key-1",
          tenantId: "t1",
          workspaceId: "w1",
          organizationId: "o1",
          isActive: false,
          createdAt: new Date(),
          updatedAt: new Date(),
          createdBy: "admin-1",
          updatedBy: "admin-1",
          tenant: { id: "t1", name: "Acme", email: "a@b.com" },
        }),
      } as any,
      { encrypt: vi.fn() } as any,
      { toResponseDTO: vi.fn((x) => x) } as any,
      logger,
    );
    apiKeyUpdateUC.setOnStatusChanged(async () => {
      throw new Error("sync failure");
    });
    await expect(
      apiKeyUpdateUC.execute({ id: "key-1", isActive: false, updatedBy: "admin-1" }),
    ).resolves.toMatchObject({ id: "key-1", isActive: false });
  });

  it("preserves omitted monthly_rental_paisa on agent update and rejects mismatched shared pairs", async () => {
    const mapper = new SarvamAgentMapper();
    const existingAgent = {
      id: "agent-1",
      name: "Agent A",
      apiKeyId: "key-1",
      appId: "app-1",
      appVersion: 1,
      attemptsPerSecond: 1,
      gender: null,
      type: "OUTBOUND",
      audioUrl: null,
      audioRecordings: [],
      agentVariables: [],
      welcomeMessage: { defaultMessage: "Hi" },
      outputVariables: [],
      connectionConfigs: [
        {
          connection_id: "conn_1",
          agent_phone_number: "+918000000001",
          monthly_rental_paisa: 50000,
        },
      ],
      retryConfig: { max_retries: 0 },
      allowedSchedule: null,
      allowTenantVisible: true,
      status: "ACTIVE",
      createdBy: "admin-1",
      createdAt: new Date(),
      updatedAt: new Date(),
      goals: [],
      apiKey: {
        id: "key-1",
        tenantId: "t1",
        workspaceId: "w1",
        organizationId: "o1",
        isActive: true,
        tenant: { id: "t1", name: "Acme", email: "a@b.com" },
      },
    };

    const repo = {
      findById: vi.fn().mockResolvedValue(existingAgent),
      update: vi.fn().mockImplementation(async (_id, data) => ({
        ...existingAgent,
        ...data,
      })),
    } as any;
    const apiKeyRepo = { findById: vi.fn() } as any;
    const sharedConflictBillingRepo = {
      findSharedConnectionConflicts: vi.fn().mockResolvedValue([
        {
          connectionId: "conn_1",
          agentPhoneNumber: "+918000000001",
          conflictingAgentId: "agent-2",
          conflictingAgentName: "Agent B",
          existingRentalPaisa: 75000,
          incomingRentalPaisa: 50000,
        },
      ]),
      findActiveByTenantId: vi.fn().mockResolvedValue([]),
    } as unknown as ISarvamConnectionBillingRepository;

    // 1. Omitting monthly_rental_paisa preserves 50000 from existing agent
    const updatePreserveUC = new UpdateSarvamAgentUseCase(
      repo,
      apiKeyRepo,
      mapper,
    );
    const preserved = await updatePreserveUC.execute({
      id: "agent-1",
      connectionConfigs: [
        { connection_id: "conn_1", agent_phone_number: "+918000000001" },
      ],
    });
    expect(preserved.connectionConfigs[0].monthly_rental_paisa).toBe(50000);

    // 2. Shared connection mismatch rejects with ValidationError
    const updateConflictUC = new UpdateSarvamAgentUseCase(
      repo,
      apiKeyRepo,
      mapper,
      undefined,
      undefined,
      undefined,
      sharedConflictBillingRepo,
    );
    await expect(
      updateConflictUC.execute({
        id: "agent-1",
        connectionConfigs: [
          {
            connection_id: "conn_1",
            agent_phone_number: "+918000000001",
            monthly_rental_paisa: 50000,
          },
        ],
      }),
    ).rejects.toBeInstanceOf(ValidationError);
  });
});
