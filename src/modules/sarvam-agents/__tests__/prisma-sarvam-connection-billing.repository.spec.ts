import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "../../../shared/config/database/prisma";
import { PrismaSarvamConnectionBillingRepository } from "../infrastructure/repositories/prisma-sarvam-connection-billing.repository";
import { SarvamAgentMapper } from "../application/mappers/sarvam-agent.mapper";
import type { WalletRepository } from "../../wallet/application/interfaces/wallet-repository.interface";
import type { IEmailOutboxRepository } from "../../../shared/config/external/email/outbox-repository.types";

vi.mock("../../../shared/config/database/prisma", () => ({
  default: {
    $transaction: vi.fn(),
    sarvamTelephonyConnectionBilling: {
      findMany: vi.fn(),
    },
    sarvamAgent: {
      findMany: vi.fn(),
    },
  },
}));

const mockedPrisma = prisma as any;

describe("PrismaSarvamConnectionBillingRepository", () => {
  const tx = {
    $queryRaw: vi.fn(),
    tenant: { findUnique: vi.fn() },
    sarvamAgent: { findMany: vi.fn() },
    sarvamTelephonyConnectionBilling: { update: vi.fn() },
    wallet: { findUnique: vi.fn() },
    platformAdmin: { findMany: vi.fn() },
  };
  let walletRepo: WalletRepository;
  let emailOutbox: IEmailOutboxRepository;

  beforeEach(() => {
    vi.clearAllMocks();
    mockedPrisma.$transaction.mockImplementation(async (cb: any) => cb(tx));

    walletRepo = {
      debitInTransaction: vi.fn().mockResolvedValue({
        id: "wtx-1",
        cashBalanceAfter: 50000,
        bonusBalanceAfter: 10000,
      }),
    } as unknown as WalletRepository;

    emailOutbox = {
      enqueue: vi.fn().mockResolvedValue({ id: "mail-1" }),
    } as unknown as IEmailOutboxRepository;
  });

  it("queries findDueBillings including null nextDueDate and excluding dunning-suspended rows", async () => {
    mockedPrisma.sarvamTelephonyConnectionBilling.findMany.mockResolvedValue([]);
    const repo = new PrismaSarvamConnectionBillingRepository(
      walletRepo,
      new SarvamAgentMapper(),
      emailOutbox,
    );
    const now = new Date("2026-12-03T10:00:00.000Z");
    await repo.findDueBillings(now);

    expect(
      mockedPrisma.sarvamTelephonyConnectionBilling.findMany,
    ).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          isActive: true,
          suspendedForNonPaymentAt: null,
          monthlyRentalPaisa: { gt: 0 },
          OR: [{ nextDueDate: null }, { nextDueDate: { lte: now } }],
        }),
      }),
    );
  });

  it("locks row with FOR UPDATE, debits inside tx, and enqueues receipt email using the same tx", async () => {
    const now = new Date("2026-12-03T04:30:00.000Z");
    tx.$queryRaw.mockResolvedValue([
      {
        id: "bill-1",
        tenantId: "t1",
        connectionId: "conn_1",
        agentPhoneNumber: "+918000000001",
        monthlyRentalPaisa: 50000,
        isActive: true,
        billingAnchorDay: null,
        billingCycleCount: 0,
        consecutiveUnpaidCycles: 0,
        pausedAt: null,
        suspendedForNonPaymentAt: null,
        nextDueDate: null,
        lastBilledAt: null,
      },
    ]);
    tx.tenant.findUnique.mockResolvedValue({
      id: "t1",
      name: "Acme",
      email: "billing@acme.com",
      isActive: true,
      tenantPlan: { status: "ACTIVE" },
    });
    tx.sarvamAgent.findMany.mockResolvedValue([
      {
        connectionConfigs: [
          {
            connection_id: "conn_1",
            agent_phone_number: "+918000000001",
            monthly_rental_paisa: 50000,
          },
        ],
      },
    ]);
    tx.wallet.findUnique.mockResolvedValue({
      cashBalance: 100000,
      bonusBalance: 10000,
      bonusExpiresAt: null,
    });
    tx.sarvamTelephonyConnectionBilling.update.mockImplementation(
      async ({ data }: any) => ({
        id: "bill-1",
        tenantId: "t1",
        connectionId: "conn_1",
        agentPhoneNumber: "+918000000001",
        monthlyRentalPaisa: 50000,
        isActive: true,
        ...data,
      }),
    );

    const repo = new PrismaSarvamConnectionBillingRepository(
      walletRepo,
      new SarvamAgentMapper(),
      emailOutbox,
    );
    const res = await repo.chargeCycleAtomically({
      billingId: "bill-1",
      now,
      createdBy: "admin-1",
    });

    expect(res.charged).toBe(true);
    expect(tx.$queryRaw).toHaveBeenCalled();
    expect(walletRepo.debitInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        tenantId: "t1",
        amount: 50000,
        sourceType: "TELEPHONY_RENTAL",
        deductFrom: "CASH_ONLY",
        allowOverdraft: true,
        idempotencyKey: "telephony_rental:bill-1:cycle:1",
      }),
    );
    // Email outbox enqueue is called INSIDE the exact same Prisma tx
    expect(emailOutbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: "telephony_rental:bill-1:cycle:1:email",
        to: "billing@acme.com",
      }),
      tx,
    );
  });

  it("stamps pausedAt when tenantPlan is not ACTIVE and skips debit", async () => {
    const now = new Date("2026-12-03T04:30:00.000Z");
    tx.$queryRaw.mockResolvedValue([
      {
        id: "bill-1",
        tenantId: "t1",
        connectionId: "conn_1",
        agentPhoneNumber: "+918000000001",
        monthlyRentalPaisa: 50000,
        isActive: true,
        billingAnchorDay: 3,
        billingCycleCount: 1,
        consecutiveUnpaidCycles: 0,
        pausedAt: null,
        suspendedForNonPaymentAt: null,
        nextDueDate: now,
        lastBilledAt: null,
      },
    ]);
    tx.tenant.findUnique.mockResolvedValue({
      id: "t1",
      name: "Acme",
      email: "billing@acme.com",
      isActive: true,
      tenantPlan: { status: "EXPIRED" },
    });
    tx.sarvamTelephonyConnectionBilling.update.mockImplementation(
      async ({ data }: any) => ({ id: "bill-1", ...data }),
    );

    const repo = new PrismaSarvamConnectionBillingRepository(
      walletRepo,
      new SarvamAgentMapper(),
      emailOutbox,
    );
    const res = await repo.chargeCycleAtomically({
      billingId: "bill-1",
      now,
      requireActiveTenantPlan: true,
    });

    expect(res.charged).toBe(false);
    expect(res.reason).toBe("TENANT_OR_PLAN_INACTIVE");
    expect(tx.sarvamTelephonyConnectionBilling.update).toHaveBeenCalledWith({
      where: { id: "bill-1" },
      data: { pausedAt: now },
    });
    expect(walletRepo.debitInTransaction).not.toHaveBeenCalled();
  });

  it("deactivates orphaned billing rows when no active agent references the connection", async () => {
    const now = new Date("2026-12-03T04:30:00.000Z");
    tx.$queryRaw.mockResolvedValue([
      {
        id: "bill-1",
        tenantId: "t1",
        connectionId: "conn_1",
        agentPhoneNumber: "+918000000001",
        monthlyRentalPaisa: 50000,
        isActive: true,
        billingAnchorDay: 3,
        billingCycleCount: 1,
        consecutiveUnpaidCycles: 0,
        pausedAt: null,
        suspendedForNonPaymentAt: null,
        nextDueDate: now,
        lastBilledAt: null,
      },
    ]);
    tx.tenant.findUnique.mockResolvedValue({
      id: "t1",
      name: "Acme",
      email: "billing@acme.com",
      isActive: true,
      tenantPlan: { status: "ACTIVE" },
    });
    tx.sarvamAgent.findMany.mockResolvedValue([]);
    tx.sarvamTelephonyConnectionBilling.update.mockResolvedValue({
      id: "bill-1",
      isActive: false,
      pausedAt: now,
    });

    const repo = new PrismaSarvamConnectionBillingRepository(
      walletRepo,
      new SarvamAgentMapper(),
      emailOutbox,
    );
    const res = await repo.chargeCycleAtomically({ billingId: "bill-1", now });

    expect(res.charged).toBe(false);
    expect(res.reason).toBe("NO_ACTIVE_AGENT");
    expect(walletRepo.debitInTransaction).not.toHaveBeenCalled();
  });

  it("returns NOT_DUE when a concurrent worker already advanced nextDueDate", async () => {
    const now = new Date("2026-12-03T04:30:00.000Z");
    tx.$queryRaw.mockResolvedValue([
      {
        id: "bill-1",
        tenantId: "t1",
        connectionId: "conn_1",
        agentPhoneNumber: "+918000000001",
        monthlyRentalPaisa: 50000,
        isActive: true,
        billingAnchorDay: 3,
        billingCycleCount: 2,
        consecutiveUnpaidCycles: 0,
        pausedAt: null,
        suspendedForNonPaymentAt: null,
        nextDueDate: new Date("2027-01-03T04:30:00.000Z"),
        lastBilledAt: now,
      },
    ]);

    const repo = new PrismaSarvamConnectionBillingRepository(
      walletRepo,
      new SarvamAgentMapper(),
      emailOutbox,
    );
    const res = await repo.chargeCycleAtomically({ billingId: "bill-1", now });

    expect(res.charged).toBe(false);
    expect(res.reason).toBe("NOT_DUE");
    expect(walletRepo.debitInTransaction).not.toHaveBeenCalled();
  });
});
