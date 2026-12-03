import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "../../../shared/config/database/prisma";
import { PrismaWalletRepository } from "../infrastructure/repositories/prisma-wallet.repository";
import { InsufficientBalanceError } from "../domain/errors/wallet.errors";
import { listTransactionsQuerySchema } from "../presentation/wallet.schema";

vi.mock("../../../shared/config/database/prisma", () => ({
  default: { $transaction: vi.fn() },
}));

describe("PrismaWalletRepository — CASH_ONLY debit for telephony rentals", () => {
  const tx = {
    $queryRaw: vi.fn(),
    walletTransaction: { findFirst: vi.fn(), create: vi.fn() },
    wallet: { update: vi.fn() },
  };

  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(prisma.$transaction).mockImplementation(
      async (callback: any) => callback(tx),
    );
    tx.walletTransaction.findFirst.mockResolvedValue(null);
    tx.wallet.update.mockImplementation(async ({ data }: any) => ({
      id: "w-1",
      tenantId: "tenant-1",
      cashBalance: data.cashBalance,
      bonusBalance: data.bonusBalance,
      currency: "INR",
    }));
    tx.walletTransaction.create.mockImplementation(async ({ data }: any) => ({
      id: "tx-new",
      ...data,
    }));
  });

  it("debits exclusively from cashBalance without touching unexpired bonusBalance", async () => {
    tx.$queryRaw.mockResolvedValue([
      {
        id: "w-1",
        tenantId: "tenant-1",
        cashBalance: 20_000,
        bonusBalance: 50_000,
        bonusExpiresAt: new Date(Date.now() + 86_400_000),
        isActive: true,
        currency: "INR",
      },
    ]);

    const repo = new PrismaWalletRepository();
    const result = await repo.debit({
      tenantId: "tenant-1",
      amount: 50_000,
      description: "Monthly telephony rental",
      sourceType: "TELEPHONY_RENTAL",
      sourceId: "bill-1",
      idempotencyKey: "telephony_rental:bill-1:cycle:1",
      allowOverdraft: true,
      deductFrom: "CASH_ONLY",
    });

    expect(tx.wallet.update).toHaveBeenCalledWith({
      where: { id: "w-1" },
      data: {
        cashBalance: -30_000,
        bonusBalance: 50_000,
      },
    });
    expect(result).toMatchObject({
      type: "DEBIT",
      amount: 50_000,
      cashDelta: -50_000,
      bonusDelta: 0,
      cashBalanceAfter: -30_000,
      bonusBalanceAfter: 50_000,
      sourceType: "TELEPHONY_RENTAL",
    });
  });

  it("rejects CASH_ONLY debit when allowOverdraft is false even if bonusBalance could cover it", async () => {
    tx.$queryRaw.mockResolvedValue([
      {
        id: "w-1",
        tenantId: "tenant-1",
        cashBalance: 10_000,
        bonusBalance: 100_000,
        bonusExpiresAt: null,
        isActive: true,
        currency: "INR",
      },
    ]);

    const repo = new PrismaWalletRepository();
    await expect(
      repo.debit({
        tenantId: "tenant-1",
        amount: 50_000,
        description: "Cash-only check",
        sourceType: "TELEPHONY_RENTAL",
        sourceId: "bill-1",
        idempotencyKey: "telephony_rental:bill-1:cycle:1",
        allowOverdraft: false,
        deductFrom: "CASH_ONLY",
      }),
    ).rejects.toBeInstanceOf(InsufficientBalanceError);
  });

  it("accepts TELEPHONY_RENTAL in listTransactionsQuerySchema", () => {
    const parsed = listTransactionsQuerySchema.parse({
      sourceType: "TELEPHONY_RENTAL",
    });
    expect(parsed.sourceType).toBe("TELEPHONY_RENTAL");
  });
});
