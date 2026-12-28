import type { Prisma } from "@prisma/client";
import type { WalletRepository } from "../interfaces/wallet-repository.interface";
import type { PlanRepository } from "../../../plans/application/interfaces/plan-repository.interface";
import { calculateCallCost } from "../../../plans/domain/rules/billing-calculator";
import {
  TenantPlanNotFoundError,
  PlanNotActiveError,
} from "../../../plans/domain/errors/plan.errors";
import type { CreditEnforcementOrchestrator } from "./credit-enforcement-orchestrator";
import type { CheckLowBalanceUseCase } from "./check-low-balance.use-case";
import type { Logger } from "../../../../shared/logging/logger.interface";

export interface DebitCallInput {
  tenantId: string;
  callId: string;
  bolnaCallId?: string;
  callAttemptId?: string;
  idempotencyKey?: string;
  durationSec: number;
}

export interface DebitCallResult {
  amountPaisa: number;
  billableSeconds: number;
  planVersionId: string;
  appliedRate: number;
  appliedMinSec: number;
  appliedIncrementSec: number;
}

export class DebitWalletForCallUseCase {
  constructor(
    private readonly walletRepo: WalletRepository,
    private readonly planRepo: PlanRepository,
    private readonly checkLowBalance: CheckLowBalanceUseCase,
    private readonly enforcement: CreditEnforcementOrchestrator,
    private readonly logger: Logger,
  ) {}

  async execute(input: DebitCallInput): Promise<DebitCallResult | null> {
    if (input.durationSec <= 0) return null;

    // 1. Resolve Effective Terms from DB
    const activePlan = await this.planRepo.getActivePlanForTenant(
      input.tenantId,
    );
    if (!activePlan) {
      throw new TenantPlanNotFoundError(input.tenantId);
    }
    if (activePlan.status !== "ACTIVE") {
      throw new PlanNotActiveError();
    }

    // 2. Calculate Call Cost (Deterministic Integer Math)
    const { billableSeconds, costPaisa } = calculateCallCost({
      durationSec: input.durationSec,
      perMinuteRate: activePlan.perMinuteRate,
      billingMinimumSec: activePlan.billingMinimumSec,
      billingIncrementSec: activePlan.billingIncrementSec,
    });

    if (costPaisa <= 0) return null;

    // 3. Perform Idempotent, Atomic Debit (with overdraft allowed for calls)
    await this.walletRepo.debit({
      tenantId: input.tenantId,
      amount: costPaisa,
      description: `AI Call ${input.callId} (${billableSeconds}s billable @ ₹${(activePlan.perMinuteRate / 100).toFixed(2)}/min)`,
      sourceType: "CALL",
      sourceId: input.callId,
      idempotencyKey:
        input.idempotencyKey ??
        `call:${input.callId}:${input.callAttemptId ?? input.bolnaCallId ?? "default"}`,
      createdBy: "SYSTEM",
      allowOverdraft: true,
    });

    this.logger.info("Wallet debited for call", {
      action: "wallet.debit",
      tenantId: input.tenantId,
      callId: input.callId,
      amountPaisa: costPaisa,
      billableSeconds,
    });

    // 4. Threshold & enforcement checks (single awaited path). Email/enforcement
    // failures must not invalidate a successful settlement debit.
    await this.runPostDebitChecks(input.tenantId);

    // 5. Return Full Historical Breakdown for Call Snapshot
    return {
      amountPaisa: costPaisa,
      billableSeconds,
      planVersionId: activePlan.planVersionId,
      appliedRate: activePlan.perMinuteRate,
      appliedMinSec: activePlan.billingMinimumSec,
      appliedIncrementSec: activePlan.billingIncrementSec,
    };
  }

  /**
   * Executes the idempotent wallet debit inside an existing Prisma transaction
   * so the Call row and its WalletTransaction commit or roll back atomically.
   * Callers should invoke `runPostDebitChecks(tenantId)` after commit.
   */
  async executeInTransaction(
    tx: Prisma.TransactionClient,
    input: DebitCallInput,
  ): Promise<DebitCallResult | null> {
    if (input.durationSec <= 0) return null;

    const activePlan = await this.planRepo.getActivePlanForTenant(
      input.tenantId,
    );
    if (!activePlan) {
      throw new TenantPlanNotFoundError(input.tenantId);
    }
    if (activePlan.status !== "ACTIVE") {
      throw new PlanNotActiveError();
    }

    const { billableSeconds, costPaisa } = calculateCallCost({
      durationSec: input.durationSec,
      perMinuteRate: activePlan.perMinuteRate,
      billingMinimumSec: activePlan.billingMinimumSec,
      billingIncrementSec: activePlan.billingIncrementSec,
    });

    if (costPaisa <= 0) return null;

    await this.walletRepo.debitInTransaction(tx, {
      tenantId: input.tenantId,
      amount: costPaisa,
      description: `AI Call ${input.callId} (${billableSeconds}s billable @ ₹${(activePlan.perMinuteRate / 100).toFixed(2)}/min)`,
      sourceType: "CALL",
      sourceId: input.callId,
      idempotencyKey:
        input.idempotencyKey ??
        `call:${input.callId}:${input.callAttemptId ?? input.bolnaCallId ?? "default"}`,
      createdBy: "SYSTEM",
      allowOverdraft: true,
    });

    this.logger.info("Wallet debited for call (in transaction)", {
      action: "wallet.debit",
      tenantId: input.tenantId,
      callId: input.callId,
      amountPaisa: costPaisa,
      billableSeconds,
    });

    return {
      amountPaisa: costPaisa,
      billableSeconds,
      planVersionId: activePlan.planVersionId,
      appliedRate: activePlan.perMinuteRate,
      appliedMinSec: activePlan.billingMinimumSec,
      appliedIncrementSec: activePlan.billingIncrementSec,
    };
  }

  async runPostDebitChecks(tenantId: string): Promise<void> {
    try {
      await this.checkLowBalance.execute({ tenantId });
    } catch (err) {
      this.logger.error("Low balance check failed", err, {
        action: "wallet.low_balance_check",
        tenantId,
      });
    }
    try {
      await this.enforcement.enforce({ tenantId });
    } catch (err) {
      this.logger.error("Credit enforcement failed", err, {
        action: "wallet.enforcement_check",
        tenantId,
      });
    }
  }
}
