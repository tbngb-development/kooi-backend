import type { WalletRepository } from "../../../wallet/application/interfaces/wallet-repository.interface";
import type { CheckLowBalanceUseCase } from "../../../wallet/application/use-cases/check-low-balance.use-case";
import type { CreditEnforcementOrchestrator } from "../../../wallet/application/use-cases/credit-enforcement-orchestrator";
import type { Logger } from "../../../../shared/logging/logger.interface";
import { MAX_CATCHUP_CYCLES_PER_RUN } from "../../../../shared/utils/telephony-billing.rules";
import type { PhoneNumberDetailDto } from "../dto/phone-number.dto";
import type { IPhoneNumberRepository } from "../interfaces/phone-number-repository.interface";

export interface ChargeDuePhoneNumberRentalsResult {
  processed: number;
  skipped: number;
  failed: number;
}

export class ChargePhoneNumberRentalsUseCase {
  constructor(
    private readonly repo: IPhoneNumberRepository,
    private readonly walletRepo: WalletRepository,
    private readonly checkLowBalance?: CheckLowBalanceUseCase,
    private readonly creditEnforcement?: CreditEnforcementOrchestrator,
    private readonly logger?: Logger,
  ) {}

  /**
   * Non-fatal upfront rental charge after phone creation, assignment, or update.
   * Returns updated PhoneNumberDetailDto if charged, or null if skipped/deferred.
   */
  async chargeSingleIfDue(params: {
    phoneNumberId: string;
    tenantId: string;
    triggeredBy?: string;
    now?: Date;
  }): Promise<PhoneNumberDetailDto | null> {
    if (!this.repo.chargeRentalCycleAtomically) return null;

    try {
      await this.walletRepo.ensureWallet(params.tenantId);

      const result = await this.repo.chargeRentalCycleAtomically({
        phoneNumberId: params.phoneNumberId,
        now: params.now ?? new Date(),
        createdBy: params.triggeredBy ?? "SYSTEM",
      });

      if (result.charged && result.tenantId) {
        this.logger?.info("Upfront phone number rental debited", {
          action: "phone_number_rental.initial_debited",
          phoneNumberId: params.phoneNumberId,
          tenantId: result.tenantId,
          nextDueDate: result.nextDueDate?.toISOString(),
        });
        await this.runPostHooksForTenant(result.tenantId);
      }

      return result.phoneNumber ?? null;
    } catch (err) {
      this.logger?.error("Non-fatal phone number rental charge error", err, {
        action: "phone_number_rental.initial_charge_failed",
        phoneNumberId: params.phoneNumberId,
        tenantId: params.tenantId,
      });
      return null;
    }
  }

  /**
   * Recurring sweep for all due assigned ACTIVE phone numbers (including nextDueDate = null).
   */
  async chargeAllDue(
    now = new Date(),
  ): Promise<ChargeDuePhoneNumberRentalsResult> {
    if (
      !this.repo.findDueRentalPhoneNumbers ||
      !this.repo.chargeRentalCycleAtomically
    ) {
      return { processed: 0, skipped: 0, failed: 0 };
    }

    const dueRows = await this.repo.findDueRentalPhoneNumbers(now);
    if (dueRows.length === 0) {
      return { processed: 0, skipped: 0, failed: 0 };
    }

    this.logger?.info("Phone number rental sweep started", {
      action: "phone_number_rental.sweep_start",
      dueCount: dueRows.length,
    });

    let processed = 0;
    let skipped = 0;
    let failed = 0;
    const debitedTenants = new Set<string>();
    const ensuredWallets = new Set<string>();

    for (const row of dueRows) {
      try {
        if (!ensuredWallets.has(row.tenantId)) {
          await this.walletRepo.ensureWallet(row.tenantId);
          ensuredWallets.add(row.tenantId);
        }

        for (let cycle = 0; cycle < MAX_CATCHUP_CYCLES_PER_RUN; cycle++) {
          const result = await this.repo.chargeRentalCycleAtomically({
            phoneNumberId: row.id,
            now,
            createdBy: "SYSTEM",
          });

          if (!result.charged) {
            if (cycle === 0) skipped++;
            if (result.dunningSuspended) {
              this.logger?.warn(
                "Phone number billing suspended by dunning limit",
                {
                  action: "phone_number_rental.dunning_suspended",
                  phoneNumberId: row.id,
                  tenantId: row.tenantId,
                  phoneNumber: row.phoneNumber,
                },
              );
            }
            break;
          }

          debitedTenants.add(row.tenantId);
          processed++;

          this.logger?.info("Recurring phone number rental debited", {
            action: "phone_number_rental.recurring_debited",
            phoneNumberId: row.id,
            tenantId: row.tenantId,
            phoneNumber: row.phoneNumber,
            amountPaisa: row.monthlyRentalPaisa,
            nextDueDate: result.nextDueDate?.toISOString(),
          });

          if (!result.nextDueDate || result.nextDueDate > now) {
            break;
          }

          if (cycle === MAX_CATCHUP_CYCLES_PER_RUN - 1) {
            this.logger?.warn("Phone number catch-up cycle cap reached", {
              action: "phone_number_rental.catchup_cap_reached",
              phoneNumberId: row.id,
              tenantId: row.tenantId,
              maxCyclesPerRow: MAX_CATCHUP_CYCLES_PER_RUN,
              nextDueDate: result.nextDueDate.toISOString(),
            });
          }
        }
      } catch (err) {
        this.logger?.error("Failed to charge due phone number rental", err, {
          action: "phone_number_rental.charge_failed",
          phoneNumberId: row.id,
          tenantId: row.tenantId,
          phoneNumber: row.phoneNumber,
        });
        failed++;
      }
    }

    for (const tenantId of debitedTenants) {
      await this.runPostHooksForTenant(tenantId);
    }

    this.logger?.info("Phone number rental sweep completed", {
      action: "phone_number_rental.sweep_complete",
      processed,
      skipped,
      failed,
    });

    return { processed, skipped, failed };
  }

  private async runPostHooksForTenant(tenantId: string): Promise<void> {
    if (this.checkLowBalance) {
      try {
        await this.checkLowBalance.execute({ tenantId });
      } catch (err) {
        this.logger?.error(
          "Low balance check failed after phone number rental debit",
          err,
          {
            action: "phone_number_rental.low_balance_check_failed",
            tenantId,
          },
        );
      }
    }

    if (this.creditEnforcement) {
      try {
        await this.creditEnforcement.enforce({
          tenantId,
          reason: "phone_number_rental_debit",
        });
      } catch (err) {
        this.logger?.error(
          "Credit enforcement failed after phone number rental debit",
          err,
          {
            action: "phone_number_rental.credit_enforcement_failed",
            tenantId,
          },
        );
      }
    }
  }
}
