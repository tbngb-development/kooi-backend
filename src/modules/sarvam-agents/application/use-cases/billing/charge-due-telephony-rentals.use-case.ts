import type { WalletRepository } from "../../../../wallet/application/interfaces/wallet-repository.interface";
import type { CheckLowBalanceUseCase } from "../../../../wallet/application/use-cases/check-low-balance.use-case";
import type { CreditEnforcementOrchestrator } from "../../../../wallet/application/use-cases/credit-enforcement-orchestrator";
import type { IEmailOutboxRepository } from "../../../../../shared/config/external/email/outbox-repository.types";
import type { Logger } from "../../../../../shared/logging/logger.interface";
import type { ISarvamConnectionBillingRepository } from "../../interfaces/sarvam-connection-billing-repository.interface";
import { MAX_CATCHUP_CYCLES_PER_RUN } from "../../../domain/rules/telephony-billing.rules";
import { processBillingCharges } from "./charge-billing-rows.helper";

export interface ChargeDueTelephonyRentalsResult {
  processed: number;
  skipped: number;
  failed: number;
}

export class ChargeDueTelephonyRentalsUseCase {
  constructor(
    private readonly billingRepo: ISarvamConnectionBillingRepository,
    private readonly walletRepo: WalletRepository,
    private readonly checkLowBalance?: CheckLowBalanceUseCase,
    private readonly creditEnforcement?: CreditEnforcementOrchestrator,
    private readonly _emailOutbox?: IEmailOutboxRepository,
    private readonly logger?: Logger,
  ) {}

  async execute(now = new Date()): Promise<ChargeDueTelephonyRentalsResult> {
    const dueBillings = await this.billingRepo.findDueBillings(now);
    if (dueBillings.length === 0) {
      return { processed: 0, skipped: 0, failed: 0 };
    }

    this.logger?.info("Telephony connection rental sweep started", {
      action: "sarvam_telephony.rental_sweep_start",
      dueCount: dueBillings.length,
    });

    const result = await processBillingCharges({
      targets: dueBillings,
      billingRepo: this.billingRepo,
      walletRepo: this.walletRepo,
      checkLowBalance: this.checkLowBalance,
      creditEnforcement: this.creditEnforcement,
      logger: this.logger,
      now,
      createdBy: "SYSTEM",
      maxCyclesPerRow: MAX_CATCHUP_CYCLES_PER_RUN,
      logAction: "sarvam_telephony.recurring_rental_debited",
    });

    this.logger?.info("Telephony connection rental sweep completed", {
      action: "sarvam_telephony.rental_sweep_complete",
      processed: result.processed,
      skipped: result.skipped,
      failed: result.failed,
    });

    return {
      processed: result.processed,
      skipped: result.skipped,
      failed: result.failed,
    };
  }
}
