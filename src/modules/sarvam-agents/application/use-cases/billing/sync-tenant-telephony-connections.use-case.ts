import type { SarvamTelephonyConnectionBilling } from "@prisma/client";
import type { WalletRepository } from "../../../../wallet/application/interfaces/wallet-repository.interface";
import type { CheckLowBalanceUseCase } from "../../../../wallet/application/use-cases/check-low-balance.use-case";
import type { CreditEnforcementOrchestrator } from "../../../../wallet/application/use-cases/credit-enforcement-orchestrator";
import type { IEmailOutboxRepository } from "../../../../../shared/config/external/email/outbox-repository.types";
import type { Logger } from "../../../../../shared/logging/logger.interface";
import type { ISarvamConnectionBillingRepository } from "../../interfaces/sarvam-connection-billing-repository.interface";
import { processBillingCharges } from "./charge-billing-rows.helper";

export interface SyncTenantTelephonyConnectionsInput {
  tenantId: string;
  triggeredBy?: string;
}

export class SyncTenantTelephonyConnectionsUseCase {
  constructor(
    private readonly billingRepo: ISarvamConnectionBillingRepository,
    private readonly walletRepo: WalletRepository,
    private readonly checkLowBalance?: CheckLowBalanceUseCase,
    private readonly creditEnforcement?: CreditEnforcementOrchestrator,
    private readonly _emailOutbox?: IEmailOutboxRepository,
    private readonly logger?: Logger,
  ) {}

  /**
   * Reconciles active connection billing rows and attempts initial charges.
   * Non-fatal by design: any failure is logged and deferred to the resilient
   * recurring sweep so already-persisted agent/API-key updates never 500.
   */
  async execute(
    input: SyncTenantTelephonyConnectionsInput,
  ): Promise<SarvamTelephonyConnectionBilling[]> {
    let syncedRows: SarvamTelephonyConnectionBilling[] = [];
    try {
      const activeConnections =
        await this.billingRepo.listActiveConnectionsForTenant(input.tenantId);

      syncedRows = await this.billingRepo.syncTenantConnections(
        input.tenantId,
        activeConnections,
      );
    } catch (err) {
      this.logger?.error("Failed to sync tenant telephony connections", err, {
        action: "sarvam_telephony.sync_failed",
        tenantId: input.tenantId,
      });
      try {
        return await this.billingRepo.findActiveByTenantId(input.tenantId);
      } catch {
        return [];
      }
    }

    const now = new Date();
    const dueRows = syncedRows.filter(
      (row) =>
        row.isActive &&
        !row.suspendedForNonPaymentAt &&
        row.monthlyRentalPaisa > 0 &&
        (row.nextDueDate === null || row.nextDueDate <= now),
    );

    if (dueRows.length === 0) {
      return syncedRows;
    }

    const result = await processBillingCharges({
      targets: dueRows,
      billingRepo: this.billingRepo,
      walletRepo: this.walletRepo,
      checkLowBalance: this.checkLowBalance,
      creditEnforcement: this.creditEnforcement,
      logger: this.logger,
      now,
      createdBy: input.triggeredBy ?? "SYSTEM",
      maxCyclesPerRow: 1,
      logAction: "sarvam_telephony.initial_rental_debited",
    });

    const merged = new Map(syncedRows.map((r) => [r.id, r]));
    for (const [id, updated] of result.updatedBillings.entries()) {
      merged.set(id, updated);
    }

    return Array.from(merged.values());
  }
}
