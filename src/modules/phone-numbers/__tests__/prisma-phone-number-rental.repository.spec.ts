import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "../../../shared/config/database/prisma";
import { PrismaPhoneNumberRepository } from "../infrastructure/repositories/prisma-phone-number.repository";
import type { WalletRepository } from "../../wallet/application/interfaces/wallet-repository.interface";
import type { IEmailOutboxRepository } from "../../../shared/config/external/email/outbox-repository.types";

vi.mock("../../../shared/config/database/prisma", () => ({
  default: {
    $transaction: vi.fn(),
    phoneNumber: {
      findMany: vi.fn(),
      update: vi.fn(),
    },
  },
}));

const mockedPrisma = prisma as any;

describe("PrismaPhoneNumberRepository — monthly rental billing", () => {
  const tx = {
    $queryRaw: vi.fn(),
    phoneNumber: { findUnique: vi.fn(), update: vi.fn() },
    tenant: { findUnique: vi.fn() },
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
        cashBalanceAfter: 50_000,
        bonusBalanceAfter: 10_000,
      }),
    } as unknown as WalletRepository;
    emailOutbox = {
      enqueue: vi.fn().mockResolvedValue({ id: "mail-1" }),
    } as unknown as IEmailOutboxRepository;
  });

  it("resets billing fields when reassigning to a different tenant, and preserves them when only assistantId changes", async () => {
    const repo = new PrismaPhoneNumberRepository(walletRepo, emailOutbox);
    tx.phoneNumber.findUnique.mockResolvedValue({
      id: "pn-1",
      tenantId: "t1",
      suspendedForNonPaymentAt: null,
    });
    tx.phoneNumber.update.mockImplementation(async ({ data }: any) => ({
      id: "pn-1",
      phoneNumber: "+918000000001",
      friendlyName: null,
      provider: "BOLNA",
      status: "ACTIVE",
      capabilities: "BOTH",
      monthlyRentalPaisa: 50_000,
      createdAt: new Date(),
      updatedAt: new Date(),
      ...data,
    }));

    // Same tenant (assistantId change only) -> does NOT reset nextDueDate / cycle count
    await repo.assign("pn-1", { tenantId: "t1", assistantId: "ast-2" });
    expect(tx.phoneNumber.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: { tenantId: "t1", assistantId: "ast-2" },
      }),
    );

    // Different tenant -> resets billing cycle cleanly
    await repo.assign("pn-1", { tenantId: "t2", assistantId: null });
    expect(tx.phoneNumber.update).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          tenantId: "t2",
          nextDueDate: null,
          billingCycleCount: 0,
          consecutiveUnpaidCycles: 0,
        }),
      }),
    );
  });

  it("queries findDueRentalPhoneNumbers including null nextDueDate and active tenant plan", async () => {
    mockedPrisma.phoneNumber.findMany.mockResolvedValue([]);
    const repo = new PrismaPhoneNumberRepository(walletRepo, emailOutbox);
    const now = new Date("2026-12-03T10:00:00.000Z");

    await repo.findDueRentalPhoneNumbers(now);

    expect(mockedPrisma.phoneNumber.findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: expect.objectContaining({
          status: "ACTIVE",
          tenantId: { not: null },
          suspendedForNonPaymentAt: null,
          monthlyRentalPaisa: { gt: 0 },
          OR: [{ nextDueDate: null }, { nextDueDate: { lte: now } }],
        }),
      }),
    );
  });

  it("locks row with FOR UPDATE, debits CASH_ONLY, and enqueues receipt email inside tx", async () => {
    const now = new Date("2026-12-03T04:30:00.000Z");
    tx.$queryRaw.mockResolvedValue([
      {
        id: "pn-1",
        phoneNumber: "+918000000001",
        friendlyName: null,
        provider: "BOLNA",
        status: "ACTIVE",
        capabilities: "BOTH",
        tenantId: "t1",
        assistantId: null,
        monthlyRentalPaisa: 50_000,
        billingAnchorDay: null,
        billingCycleCount: 0,
        consecutiveUnpaidCycles: 0,
        billingPausedAt: null,
        suspendedForNonPaymentAt: null,
        nextDueDate: null,
        lastBilledAt: null,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    tx.tenant.findUnique.mockResolvedValue({
      id: "t1",
      name: "Acme",
      email: "billing@acme.com",
      isActive: true,
      tenantPlan: { status: "ACTIVE" },
    });
    tx.wallet.findUnique.mockResolvedValue({
      cashBalance: 100_000,
      bonusBalance: 10_000,
      bonusExpiresAt: null,
    });
    tx.phoneNumber.update.mockImplementation(async ({ data }: any) => ({
      id: "pn-1",
      phoneNumber: "+918000000001",
      friendlyName: null,
      provider: "BOLNA",
      status: "ACTIVE",
      capabilities: "BOTH",
      tenantId: "t1",
      assistantId: null,
      monthlyRentalPaisa: 50_000,
      createdAt: now,
      updatedAt: now,
      ...data,
    }));

    const repo = new PrismaPhoneNumberRepository(walletRepo, emailOutbox);
    const res = await repo.chargeRentalCycleAtomically({
      phoneNumberId: "pn-1",
      now,
    });

    expect(res.charged).toBe(true);
    expect(walletRepo.debitInTransaction).toHaveBeenCalledWith(
      tx,
      expect.objectContaining({
        tenantId: "t1",
        amount: 50_000,
        sourceType: "TELEPHONY_RENTAL",
        sourceId: "pn-1",
        deductFrom: "CASH_ONLY",
        allowOverdraft: true,
        idempotencyKey: "phone_number_rental:pn-1:t1:cycle:1",
      }),
    );
    expect(emailOutbox.enqueue).toHaveBeenCalledWith(
      expect.objectContaining({
        idempotencyKey: "phone_number_rental:pn-1:t1:cycle:1:email",
        to: "billing@acme.com",
      }),
      tx,
    );
  });

  it("suspends phone number billing after 2 consecutive unpaid cycles and notifies tenant + admins inside tx", async () => {
    const now = new Date("2026-12-03T04:30:00.000Z");
    tx.$queryRaw.mockResolvedValue([
      {
        id: "pn-1",
        phoneNumber: "+918000000001",
        friendlyName: null,
        provider: "BOLNA",
        status: "ACTIVE",
        capabilities: "BOTH",
        tenantId: "t1",
        assistantId: null,
        monthlyRentalPaisa: 50_000,
        billingAnchorDay: 3,
        billingCycleCount: 2,
        consecutiveUnpaidCycles: 2,
        billingPausedAt: null,
        suspendedForNonPaymentAt: null,
        nextDueDate: now,
        lastBilledAt: now,
        createdAt: now,
        updatedAt: now,
      },
    ]);
    tx.tenant.findUnique.mockResolvedValue({
      id: "t1",
      name: "Acme",
      email: "billing@acme.com",
      isActive: true,
      tenantPlan: { status: "ACTIVE" },
    });
    tx.wallet.findUnique.mockResolvedValue({
      cashBalance: -100_000,
      bonusBalance: 0,
      bonusExpiresAt: null,
    });
    tx.platformAdmin.findMany.mockResolvedValue([
      { user: { email: "admin@kooi.in" } },
    ]);
    tx.phoneNumber.update.mockImplementation(async ({ data }: any) => ({
      id: "pn-1",
      phoneNumber: "+918000000001",
      friendlyName: null,
      provider: "BOLNA",
      status: "ACTIVE",
      capabilities: "BOTH",
      tenantId: "t1",
      assistantId: null,
      monthlyRentalPaisa: 50_000,
      createdAt: now,
      updatedAt: now,
      ...data,
    }));

    const repo = new PrismaPhoneNumberRepository(walletRepo, emailOutbox);
    const res = await repo.chargeRentalCycleAtomically({
      phoneNumberId: "pn-1",
      now,
    });

    expect(res.charged).toBe(false);
    expect(res.reason).toBe("DUNNING_SUSPENDED");
    expect(res.dunningSuspended).toBe(true);
    expect(walletRepo.debitInTransaction).not.toHaveBeenCalled();
    expect(emailOutbox.enqueue).toHaveBeenCalledTimes(2);
  });
});
