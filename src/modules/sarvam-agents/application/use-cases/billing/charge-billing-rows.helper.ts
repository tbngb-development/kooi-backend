import type { SarvamTelephonyConnectionBilling } from "@prisma/client";
import type { WalletRepository } from "../../../../wallet/application/interfaces/wallet-repository.interface";
import type { CheckLowBalanceUseCase } from "../../../../wallet/application/use-cases/check-low-balance.use-case";
import type { CreditEnforcementOrchestrator } from "../../../../wallet/application/use-cases/credit-enforcement-orchestrator";
import type { Logger } from "../../../../../shared/logging/logger.interface";
import type { ISarvamConnectionBillingRepository } from "../../interfaces/sarvam-connection-billing-repository.interface";
import { MAX_CATCHUP_CYCLES_PER_RUN } from "../../../domain/rules/telephony-billing.rules";

export interface BillingChargeTarget {
  id: string;
  tenantId: string;
  connectionId: string;
  agentPhoneNumber: string;
}

export interface ProcessBillingChargesResult {
  processed: number;
  skipped: number;
  failed: number;
  updatedBillings: Map<string, SarvamTelephonyConnectionBilling>;
}

/**
 * Shared resilient billing loop used by both upfront sync and recurring sweeps.
 * - Isolates per-row errors so one failure never aborts remaining rows or caller writes.
 * - Supports bounded multi-cycle catch-up when an active connection fell behind.
 * - Deduplicates CheckLowBalance and CreditEnforcement to once per debited tenant.
 */
export async function processBillingCharges(params: {
  targets: BillingChargeTarget[];
  billingRepo: ISarvamConnectionBillingRepository;
  walletRepo: WalletRepository;
  checkLowBalance?: CheckLowBalanceUseCase;
  creditEnforcement?: CreditEnforcementOrchestrator;
  logger?: Logger;
  now: Date;
  createdBy: string;
  maxCyclesPerRow?: number;
  logAction: string;
}): Promise<ProcessBillingChargesResult> {
  const {
    targets,
    billingRepo,
    walletRepo,
    checkLowBalance,
    creditEnforcement,
    logger,
    now,
    createdBy,
    maxCyclesPerRow = MAX_CATCHUP_CYCLES_PER_RUN,
    logAction,
  } = params;

  let processed = 0;
  let skipped = 0;
  let failed = 0;
  const updatedBillings = new Map<string, SarvamTelephonyConnectionBilling>();
  const debitedTenants = new Set<string>();
  const ensuredWallets = new Set<string>();

  for (const target of targets) {
    try {
      if (!ensuredWallets.has(target.tenantId)) {
        await walletRepo.ensureWallet(target.tenantId);
        ensuredWallets.add(target.tenantId);
      }

      let chargedForTarget = false;
      for (let cycle = 0; cycle < maxCyclesPerRow; cycle++) {
        const result = await billingRepo.chargeCycleAtomically({
          billingId: target.id,
          now,
          createdBy,
          requireActiveTenantPlan: true,
        });

        if (result.billing) {
          updatedBillings.set(result.billing.id, result.billing);
        }

        if (!result.charged || !result.billing) {
          if (cycle === 0) {
            skipped++;
          }
          if (result.dunningSuspended) {
            logger?.warn("Telephony connection suspended by dunning limit", {
              action: "sarvam_telephony.dunning_suspended",
              tenantId: target.tenantId,
              billingId: target.id,
              connectionId: target.connectionId,
              agentPhoneNumber: target.agentPhoneNumber,
            });
          }
          break;
        }

        chargedForTarget = true;
        debitedTenants.add(target.tenantId);
        processed++;

        logger?.info("Telephony connection rental debited", {
          action: logAction,
          tenantId: target.tenantId,
          billingId: result.billing.id,
          connectionId: result.billing.connectionId,
          agentPhoneNumber: result.billing.agentPhoneNumber,
          amountPaisa: result.billing.monthlyRentalPaisa,
          cycle: result.billing.billingCycleCount,
          nextDueDate: result.nextDueDate?.toISOString(),
        });

        if (!result.nextDueDate || result.nextDueDate > now) {
          break;
        }

        if (cycle === maxCyclesPerRow - 1) {
          logger?.warn("Telephony catch-up cycle cap reached for this run", {
            action: "sarvam_telephony.catchup_cap_reached",
            tenantId: target.tenantId,
            billingId: result.billing.id,
            maxCyclesPerRow,
            nextDueDate: result.nextDueDate.toISOString(),
          });
        }
      }

      if (!chargedForTarget) {
        continue;
      }
    } catch (err) {
      logger?.error("Failed to charge telephony connection rental", err, {
        action: "sarvam_telephony.rental_charge_failed",
        tenantId: target.tenantId,
        billingId: target.id,
        connectionId: target.connectionId,
        agentPhoneNumber: target.agentPhoneNumber,
      });
      failed++;
    }
  }

  for (const tenantId of debitedTenants) {
    if (checkLowBalance) {
      try {
        await checkLowBalance.execute({ tenantId });
      } catch (err) {
        logger?.error("Low balance check failed after telephony rental debit", err, {
          action: "sarvam_telephony.low_balance_check_failed",
          tenantId,
        });
      }
    }

    if (creditEnforcement) {
      try {
        await creditEnforcement.enforce({
          tenantId,
          reason: "telephony_rental_debit",
        });
      } catch (err) {
        logger?.error("Credit enforcement failed after telephony rental debit", err, {
          action: "sarvam_telephony.credit_enforcement_failed",
          tenantId,
        });
      }
    }
  }

  return { processed, skipped, failed, updatedBillings };
}
