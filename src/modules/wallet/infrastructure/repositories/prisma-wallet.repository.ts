import prisma from "../../../../shared/config/database/prisma";
import type { Prisma, Wallet, WalletTransaction } from "@prisma/client";
import type {
  WalletRepository,
  CreateWalletData,
  CreditWalletData,
  DebitWalletData,
  ListTransactionsOptions,
  ExpiredBonusWallet,
  WalletTransactionSummary,
} from "../../application/interfaces/wallet-repository.interface";
import {
  computeBonusFirstDeduction,
  computeCashOnlyDeduction,
  hasAvailableBalance,
} from "../../domain/rules/bonus-first-deduction.rules";
import {
  InsufficientBalanceError,
  WalletNotFoundError,
  WalletInactiveError,
  InvalidTransactionAmountError,
} from "../../domain/errors/wallet.errors";

export class PrismaWalletRepository implements WalletRepository {
  async findByTenantId(tenantId: string): Promise<Wallet | null> {
    return prisma.wallet.findUnique({ where: { tenantId } });
  }

  async create(data: CreateWalletData): Promise<Wallet> {
    return prisma.wallet.create({
      data: {
        tenantId: data.tenantId,
        cashBalance: data.cashBalance ?? 0,
        bonusBalance: data.bonusBalance ?? 0,
        bonusExpiresAt: data.bonusExpiresAt ?? null,
        currency: data.currency ?? "INR",
      },
    });
  }

  async ensureWallet(tenantId: string): Promise<Wallet> {
    const existing = await this.findByTenantId(tenantId);
    if (existing) return existing;

    return prisma.wallet.upsert({
      where: { tenantId },
      create: { tenantId },
      update: {},
    });
  }

  /**
   * Atomic, row-locked wallet credit.
   */
  async credit(data: CreditWalletData): Promise<WalletTransaction> {
    if (!Number.isInteger(data.amount) || data.amount <= 0) {
      throw new InvalidTransactionAmountError();
    }

    return prisma.$transaction(async (tx) => {
      // 1. Idempotency Check
      if (data.idempotencyKey) {
        const existingTx = await tx.walletTransaction.findFirst({
          where: {
            tenantId: data.tenantId,
            idempotencyKey: data.idempotencyKey,
          },
        });
        if (existingTx) return existingTx;
      }

      // 2. Pessimistic Row Lock
      const wallets = await tx.$queryRaw<Wallet[]>`
        SELECT * FROM "Wallet" WHERE "tenantId" = ${data.tenantId} FOR UPDATE
      `;
      const wallet = wallets[0];
      if (!wallet) throw new WalletNotFoundError(data.tenantId);
      if (!wallet.isActive) throw new WalletInactiveError();

      const isBonus = data.type === "BONUS" || data.targetBalance === "BONUS";
      const cashDelta = isBonus ? 0 : data.amount;
      const bonusDelta = isBonus ? data.amount : 0;

      const newCashBalance = wallet.cashBalance + cashDelta;
      const newBonusBalance = wallet.bonusBalance + bonusDelta;

      const updatedWallet = await tx.wallet.update({
        where: { id: wallet.id },
        data: {
          cashBalance: newCashBalance,
          bonusBalance: newBonusBalance,
          ...(isBonus && data.bonusExpiresAt !== undefined
            ? { bonusExpiresAt: data.bonusExpiresAt }
            : {}),
        },
      });

      return tx.walletTransaction.create({
        data: {
          walletId: updatedWallet.id,
          tenantId: data.tenantId,
          type: data.type,
          amount: data.amount,
          cashDelta,
          bonusDelta,
          cashBalanceAfter: updatedWallet.cashBalance,
          bonusBalanceAfter: updatedWallet.bonusBalance,
          currency: updatedWallet.currency,
          description: data.description,
          sourceType: data.sourceType ?? null,
          sourceId: data.sourceId ?? null,
          idempotencyKey: data.idempotencyKey ?? null,
          createdBy: data.createdBy ?? null,
        },
      });
    });
  }

  /**
   * Atomic, row-locked wallet debit with lazy bonus expiration.
   */
  async debit(data: DebitWalletData): Promise<WalletTransaction> {
    if (!Number.isInteger(data.amount) || data.amount <= 0) {
      throw new InvalidTransactionAmountError();
    }

    return prisma.$transaction((tx) => this.debitInTransaction(tx, data));
  }

  /**
   * Executes a row-locked wallet debit inside an existing Prisma transaction.
   * Callers are responsible for ensuring the transaction is atomic.
   */
  async debitInTransaction(
    tx: Prisma.TransactionClient,
    data: DebitWalletData,
  ): Promise<WalletTransaction> {
    if (!Number.isInteger(data.amount) || data.amount <= 0) {
      throw new InvalidTransactionAmountError();
    }

    // 1. Idempotency Check
    if (data.idempotencyKey) {
      const existingTx = await tx.walletTransaction.findFirst({
        where: {
          tenantId: data.tenantId,
          idempotencyKey: data.idempotencyKey,
        },
      });
      if (existingTx) return existingTx;
    }

    // 2. Pessimistic Row Lock (PostgreSQL FOR UPDATE)
    const wallets = await tx.$queryRaw<Wallet[]>`
      SELECT * FROM "Wallet" WHERE "tenantId" = ${data.tenantId} FOR UPDATE
    `;
    const wallet = wallets[0];
    if (!wallet) throw new WalletNotFoundError(data.tenantId);
    if (!wallet.isActive) throw new WalletInactiveError();

    const now = new Date();

    // 3. Lazy Bonus Expiration Check
    const currentCash = wallet.cashBalance;
    let currentBonus = wallet.bonusBalance;

    if (
      wallet.bonusExpiresAt &&
      wallet.bonusExpiresAt <= now &&
      wallet.bonusBalance > 0
    ) {
      const expiredAmount = wallet.bonusBalance;
      currentBonus = 0;

      // Record BONUS_EXPIRY ledger entry
      await tx.walletTransaction.create({
        data: {
          walletId: wallet.id,
          tenantId: data.tenantId,
          type: "BONUS_EXPIRY",
          amount: expiredAmount,
          cashDelta: 0,
          bonusDelta: -expiredAmount,
          cashBalanceAfter: currentCash,
          bonusBalanceAfter: 0,
          currency: wallet.currency,
          description: "Promotional bonus expired",
          sourceType: "BONUS_EXPIRY",
          sourceId: wallet.id,
          createdBy: "SYSTEM",
        },
      });
    }

    const deductFrom = data.deductFrom ?? "BONUS_FIRST";

    // 4. Validate Funds (allow overdraft when requested or for calls)
    const allowOverdraft =
      data.allowOverdraft ?? data.sourceType === "CALL";
    if (!allowOverdraft) {
      if (
        !hasAvailableBalance(
          {
            cashBalance: currentCash,
            bonusBalance: currentBonus,
            bonusExpiresAt: null,
          },
          data.amount,
          now,
          deductFrom,
        )
      ) {
        throw new InsufficientBalanceError();
      }
    }

    // 5. Compute Deduction Split
    const walletSnapshot = {
      cashBalance: currentCash,
      bonusBalance: currentBonus,
      bonusExpiresAt: null,
    };
    const split =
      deductFrom === "CASH_ONLY"
        ? computeCashOnlyDeduction(walletSnapshot, data.amount, now)
        : computeBonusFirstDeduction(walletSnapshot, data.amount, now);

    // 6. Mutate Wallet
    const updatedWallet = await tx.wallet.update({
      where: { id: wallet.id },
      data: {
        cashBalance: split.newCashBalance,
        bonusBalance: split.newBonusBalance,
        ...(currentBonus !== wallet.bonusBalance && { bonusExpiresAt: null }),
      },
    });

    // 7. Write DEBIT Ledger Entry
    return tx.walletTransaction.create({
      data: {
        walletId: updatedWallet.id,
        tenantId: data.tenantId,
        type: "DEBIT",
        amount: data.amount,
        cashDelta: split.cashDelta,
        bonusDelta: split.bonusDelta,
        cashBalanceAfter: updatedWallet.cashBalance,
        bonusBalanceAfter: updatedWallet.bonusBalance,
        currency: updatedWallet.currency,
        description: data.description,
        sourceType: data.sourceType,
        sourceId: data.sourceId,
        idempotencyKey: data.idempotencyKey,
        createdBy: data.createdBy ?? null,
      },
    });
  }

  async listTransactions(
    tenantId: string,
    opts: ListTransactionsOptions,
  ): Promise<{ items: WalletTransaction[]; total: number }> {
    const skip = (opts.page - 1) * opts.limit;
    const where: Prisma.WalletTransactionWhereInput = {
      tenantId,
      ...(opts.type && { type: opts.type }),
      ...(opts.sourceType && { sourceType: opts.sourceType }),
      ...(opts.excludeRecharge && { NOT: { sourceType: "RECHARGE" } }),
      ...((opts.startDate || opts.endDate) && {
        createdAt: {
          ...(opts.startDate && { gte: opts.startDate }),
          ...(opts.endDate && { lte: opts.endDate }),
        },
      }),
    };

    if (opts.search && opts.search.trim()) {
      const term = opts.search.trim();
      where.OR = [
        { id: { contains: term, mode: "insensitive" } },
        { description: { contains: term, mode: "insensitive" } },
        { sourceId: { contains: term, mode: "insensitive" } },
      ];
    }

    const [items, total] = await prisma.$transaction([
      prisma.walletTransaction.findMany({
        where,
        orderBy: { createdAt: "desc" },
        skip,
        take: opts.limit,
      }),
      prisma.walletTransaction.count({ where }),
    ]);

    return { items, total };
  }

  /**
   * Finds wallets where bonus has expired but balance is still > 0.
   * Joins Tenant (must be active) and TenantPlan (must be ACTIVE).
   */
  async findWalletsWithExpiredBonus(): Promise<ExpiredBonusWallet[]> {
    const now = new Date();

    return prisma.wallet.findMany({
      where: {
        bonusBalance: { gt: 0 },
        bonusExpiresAt: { lte: now },
        isActive: true,
        tenant: {
          isActive: true,
          tenantPlan: {
            status: "ACTIVE",
          },
        },
      },
      select: {
        id: true,
        tenantId: true,
        bonusBalance: true,
        bonusExpiresAt: true,
        currency: true,
        tenant: {
          select: {
            name: true,
            email: true,
          },
        },
      },
    }) as Promise<ExpiredBonusWallet[]>;
    // Cast needed because Prisma's generated type includes `tenant`
    // as a nested object which matches our interface shape.
  }

  /**
   * Atomically expires bonus credits for a single tenant wallet.
   * Idempotent: returns null if bonus is already zeroed or not expired.
   */
  async expireBonus(tenantId: string): Promise<WalletTransaction | null> {
    return prisma.$transaction(async (tx) => {
      // 1. Pessimistic Row Lock
      const wallets = await tx.$queryRaw<Wallet[]>`
        SELECT * FROM "Wallet" WHERE "tenantId" = ${tenantId} FOR UPDATE
      `;
      const wallet = wallets[0];
      if (!wallet) return null;

      // 2. Re-check conditions (idempotent guard)
      const now = new Date();
      if (
        !wallet.bonusExpiresAt ||
        wallet.bonusExpiresAt > now ||
        wallet.bonusBalance <= 0
      ) {
        return null;
      }

      const expiredAmount = wallet.bonusBalance;

      // 3. Idempotency key derived from wallet + expiry timestamp
      const idempotencyKey = `bonus_expiry:${wallet.id}:${wallet.bonusExpiresAt.toISOString()}`;

      const existingTx = await tx.walletTransaction.findFirst({
        where: {
          walletId: wallet.id,
          idempotencyKey,
        },
      });
      if (existingTx) return existingTx;

      // 4. Zero out bonus balance
      const updatedWallet = await tx.wallet.update({
        where: { id: wallet.id },
        data: {
          bonusBalance: 0,
          bonusExpiresAt: null,
        },
      });

      // 5. Create BONUS_EXPIRY ledger entry
      return tx.walletTransaction.create({
        data: {
          walletId: wallet.id,
          tenantId,
          type: "BONUS_EXPIRY",
          amount: expiredAmount,
          cashDelta: 0,
          bonusDelta: -expiredAmount,
          cashBalanceAfter: updatedWallet.cashBalance,
          bonusBalanceAfter: 0,
          currency: updatedWallet.currency,
          description: "Promotional bonus credits expired",
          sourceType: "BONUS_EXPIRY",
          sourceId: wallet.id,
          idempotencyKey,
          createdBy: "SYSTEM",
        },
      });
    });
  }

  async findTransactionByIdempotencyKey(
    walletId: string,
    idempotencyKey: string,
  ): Promise<WalletTransaction | null> {
    return prisma.walletTransaction.findFirst({
      where: { walletId, idempotencyKey },
    });
  }

  async getTransactionSummary(
    tenantId: string,
  ): Promise<WalletTransactionSummary> {
    const wallet = await this.findByTenantId(tenantId);
    const cashBalance = wallet?.cashBalance ?? 0;
    const bonusBalance = wallet?.bonusBalance ?? 0;

    const [
      creditsAddedAgg,
      purchasedCreditsAgg,
      debitsAgg,
      callDebitsAgg,
      otherDebitsAgg,
      bonusExpiryAgg,
    ] = await Promise.all([
      // Positive non-recharge credits: bonuses, refunds and manual adjustments.
      prisma.walletTransaction.aggregate({
        where: {
          tenantId,
          NOT: { sourceType: "RECHARGE" },
          OR: [{ cashDelta: { gt: 0 } }, { bonusDelta: { gt: 0 } }],
        },
        _sum: {
          cashDelta: true,
          bonusDelta: true,
        },
      }),
      // Purchased credits actually added to cash by successful top-ups.
      prisma.walletTransaction.aggregate({
        where: {
          tenantId,
          sourceType: "RECHARGE",
          cashDelta: { gt: 0 },
        },
        _sum: {
          cashDelta: true,
        },
      }),
      // Legacy all-debit total, kept for API compatibility.
      prisma.walletTransaction.aggregate({
        where: {
          tenantId,
          type: "DEBIT",
        },
        _sum: {
          amount: true,
        },
      }),
      prisma.walletTransaction.aggregate({
        where: {
          tenantId,
          type: "DEBIT",
          sourceType: "CALL",
        },
        _sum: {
          amount: true,
        },
      }),
      prisma.walletTransaction.aggregate({
        where: {
          tenantId,
          type: "DEBIT",
          NOT: { sourceType: "CALL" },
        },
        _sum: {
          amount: true,
        },
      }),
      prisma.walletTransaction.aggregate({
        where: {
          tenantId,
          type: "BONUS_EXPIRY",
        },
        _sum: {
          amount: true,
        },
      }),
    ]);

    const cashAdded = Math.max(creditsAddedAgg._sum.cashDelta ?? 0, 0);
    const bonusAdded = Math.max(creditsAddedAgg._sum.bonusDelta ?? 0, 0);

    return {
      totalCreditsAddedPaisa: cashAdded + bonusAdded,
      totalCreditsUsedPaisa: debitsAgg._sum.amount ?? 0,
      totalPurchasedCreditsPaisa: Math.max(
        purchasedCreditsAgg._sum.cashDelta ?? 0,
        0,
      ),
      totalCallSpendPaisa: callDebitsAgg._sum.amount ?? 0,
      totalOtherDebitsPaisa: otherDebitsAgg._sum.amount ?? 0,
      totalBonusExpiredPaisa: bonusExpiryAgg._sum.amount ?? 0,
      cashBalance,
      bonusBalance,
    };
  }

  async findTransactionByIdAndTenant(
    id: string,
    tenantId: string,
  ): Promise<WalletTransaction | null> {
    return prisma.walletTransaction.findFirst({
      where: { id, tenantId },
    });
  }
}
