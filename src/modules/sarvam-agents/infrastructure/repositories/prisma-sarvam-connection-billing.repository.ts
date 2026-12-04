import type { SarvamTelephonyConnectionBilling } from "@prisma/client";
import prisma from "../../../../shared/config/database/prisma";
import type { IEmailOutboxRepository } from "../../../../shared/config/external/email/outbox-repository.types";
import {
  telephonyRentalDunningSuspendedEmailHtml,
  telephonyRentalEmailHtml,
} from "../../../../shared/config/external/email/templates/telephony-rental.template";
import type { Logger } from "../../../../shared/logging/logger.interface";
import type { WalletRepository } from "../../../wallet/application/interfaces/wallet-repository.interface";
import { getEffectiveAvailableBalance } from "../../../wallet/domain/rules/bonus-first-deduction.rules";
import { SarvamAgentMapper } from "../../application/mappers/sarvam-agent.mapper";
import {
  computeNextCycleDueDate,
  formatRentalDescription,
  getIstDayOfMonth,
  shouldSuspendForDunning,
} from "../../domain/rules/telephony-billing.rules";
import type {
  ActiveTenantConnectionInput,
  ChargeConnectionCycleInput,
  ChargeConnectionCycleResult,
  DueTelephonyConnectionBilling,
  ISarvamConnectionBillingRepository,
  SharedConnectionConflict,
} from "../../application/interfaces/sarvam-connection-billing-repository.interface";

export class PrismaSarvamConnectionBillingRepository
  implements ISarvamConnectionBillingRepository
{
  constructor(
    private readonly walletRepo: WalletRepository,
    private readonly mapper = new SarvamAgentMapper(),
    private readonly emailOutbox?: IEmailOutboxRepository,
    private readonly logger?: Logger,
  ) {}

  async findByTenantId(
    tenantId: string,
  ): Promise<SarvamTelephonyConnectionBilling[]> {
    return prisma.sarvamTelephonyConnectionBilling.findMany({
      where: { tenantId },
      orderBy: [{ connectionId: "asc" }, { agentPhoneNumber: "asc" }],
    });
  }

  async findActiveByTenantId(
    tenantId: string,
  ): Promise<SarvamTelephonyConnectionBilling[]> {
    return prisma.sarvamTelephonyConnectionBilling.findMany({
      where: { tenantId, isActive: true },
      orderBy: [{ connectionId: "asc" }, { agentPhoneNumber: "asc" }],
    });
  }

  async findByTenantIds(
    tenantIds: string[],
  ): Promise<SarvamTelephonyConnectionBilling[]> {
    if (tenantIds.length === 0) return [];
    return prisma.sarvamTelephonyConnectionBilling.findMany({
      where: { tenantId: { in: tenantIds } },
    });
  }

  async findActiveByTenantIds(
    tenantIds: string[],
  ): Promise<SarvamTelephonyConnectionBilling[]> {
    if (tenantIds.length === 0) return [];
    return prisma.sarvamTelephonyConnectionBilling.findMany({
      where: { tenantId: { in: tenantIds }, isActive: true },
    });
  }

  async findSharedConnectionConflicts(
    tenantId: string,
    excludeAgentId: string | undefined,
    pairs: ActiveTenantConnectionInput[],
  ): Promise<SharedConnectionConflict[]> {
    if (pairs.length === 0) return [];

    const incomingByKey = new Map(
      pairs.map((p) => [`${p.connectionId}::${p.agentPhoneNumber}`, p]),
    );

    const otherActiveAgents = await prisma.sarvamAgent.findMany({
      where: {
        status: "ACTIVE",
        ...(excludeAgentId ? { id: { not: excludeAgentId } } : {}),
        apiKey: {
          tenantId,
          isActive: true,
        },
      },
      select: {
        id: true,
        name: true,
        connectionConfigs: true,
      },
    });

    const conflicts: SharedConnectionConflict[] = [];
    for (const agent of otherActiveAgents) {
      const configs = this.mapper.parseConnectionConfigs(agent.connectionConfigs);
      for (const cfg of configs) {
        const connectionId = cfg.connection_id.trim();
        const agentPhoneNumber = (cfg.agent_phone_number ?? "").trim();
        const key = `${connectionId}::${agentPhoneNumber}`;
        const incoming = incomingByKey.get(key);
        if (!incoming) continue;

        const existingRentalPaisa = Math.max(
          0,
          Math.floor(cfg.monthly_rental_paisa ?? 0),
        );
        if (existingRentalPaisa !== incoming.monthlyRentalPaisa) {
          conflicts.push({
            connectionId,
            agentPhoneNumber,
            conflictingAgentId: agent.id,
            conflictingAgentName: agent.name,
            existingRentalPaisa,
            incomingRentalPaisa: incoming.monthlyRentalPaisa,
          });
        }
      }
    }

    return conflicts;
  }

  async listActiveConnectionsForTenant(
    tenantId: string,
  ): Promise<ActiveTenantConnectionInput[]> {
    const activeAgents = await prisma.sarvamAgent.findMany({
      where: {
        status: "ACTIVE",
        apiKey: {
          tenantId,
          isActive: true,
        },
      },
      select: {
        id: true,
        connectionConfigs: true,
        updatedAt: true,
      },
      orderBy: [{ updatedAt: "desc" }, { id: "asc" }],
    });

    const byKey = new Map<string, ActiveTenantConnectionInput>();
    for (const agent of activeAgents) {
      const configs = this.mapper.parseConnectionConfigs(
        agent.connectionConfigs,
      );
      for (const cfg of configs) {
        const connectionId = cfg.connection_id.trim();
        const agentPhoneNumber = (cfg.agent_phone_number ?? "").trim();
        if (!connectionId || !agentPhoneNumber) continue;

        const rental = Math.max(
          0,
          Math.floor(cfg.monthly_rental_paisa ?? 0),
        );
        const key = `${connectionId}::${agentPhoneNumber}`;
        const prev = byKey.get(key);
        if (!prev) {
          byKey.set(key, {
            connectionId,
            agentPhoneNumber,
            monthlyRentalPaisa: rental,
          });
        } else if (prev.monthlyRentalPaisa !== rental) {
          this.logger?.warn(
            "Shared Sarvam connection pair has mismatched monthly_rental_paisa; using higher value",
            {
              action: "sarvam_telephony.shared_rental_mismatch",
              tenantId,
              agentId: agent.id,
              connectionId,
              agentPhoneNumber,
              previousRentalPaisa: prev.monthlyRentalPaisa,
              otherRentalPaisa: rental,
            },
          );
          prev.monthlyRentalPaisa = Math.max(prev.monthlyRentalPaisa, rental);
        }
      }
    }

    return Array.from(byKey.values());
  }

  async syncTenantConnections(
    tenantId: string,
    activeConnections: ActiveTenantConnectionInput[],
  ): Promise<SarvamTelephonyConnectionBilling[]> {
    const now = new Date();

    return prisma.$transaction(async (tx) => {
      const existing = await tx.sarvamTelephonyConnectionBilling.findMany({
        where: { tenantId },
      });

      const wallet = await tx.wallet.findUnique({
        where: { tenantId },
        select: { cashBalance: true },
      });
      const hasNonNegativeCash = (wallet?.cashBalance ?? 0) >= 0;

      const activeKeys = new Set(
        activeConnections.map(
          (c) => `${c.connectionId}::${c.agentPhoneNumber}`,
        ),
      );

      const toDeactivateIds = existing
        .filter(
          (row) =>
            row.isActive &&
            !activeKeys.has(`${row.connectionId}::${row.agentPhoneNumber}`),
        )
        .map((row) => row.id);

      if (toDeactivateIds.length > 0) {
        await tx.sarvamTelephonyConnectionBilling.updateMany({
          where: { id: { in: toDeactivateIds } },
          data: { isActive: false, pausedAt: now },
        });
      }

      const existingByKey = new Map(
        existing.map((r) => [`${r.connectionId}::${r.agentPhoneNumber}`, r]),
      );

      const activeRows: SarvamTelephonyConnectionBilling[] = [];
      for (const conn of activeConnections) {
        const key = `${conn.connectionId}::${conn.agentPhoneNumber}`;
        const prev = existingByKey.get(key);
        const canLiftDunning =
          prev?.suspendedForNonPaymentAt != null && hasNonNegativeCash;
        const remainSuspended =
          prev?.suspendedForNonPaymentAt != null && !hasNonNegativeCash;

        const upserted = await tx.sarvamTelephonyConnectionBilling.upsert({
          where: {
            uniq_sarvam_conn_billing: {
              tenantId,
              connectionId: conn.connectionId,
              agentPhoneNumber: conn.agentPhoneNumber,
            },
          },
          create: {
            tenantId,
            connectionId: conn.connectionId,
            agentPhoneNumber: conn.agentPhoneNumber,
            monthlyRentalPaisa: conn.monthlyRentalPaisa,
            isActive: true,
          },
          update: {
            monthlyRentalPaisa: conn.monthlyRentalPaisa,
            isActive: remainSuspended ? false : true,
            ...(canLiftDunning && {
              suspendedForNonPaymentAt: null,
              consecutiveUnpaidCycles: 0,
            }),
          },
        });
        activeRows.push(upserted);
      }

      return activeRows;
    });
  }

  async findDueBillings(
    now = new Date(),
  ): Promise<DueTelephonyConnectionBilling[]> {
    return prisma.sarvamTelephonyConnectionBilling.findMany({
      where: {
        isActive: true,
        suspendedForNonPaymentAt: null,
        monthlyRentalPaisa: { gt: 0 },
        OR: [{ nextDueDate: null }, { nextDueDate: { lte: now } }],
        tenant: {
          isActive: true,
          tenantPlan: {
            is: {
              status: "ACTIVE",
            },
          },
        },
      },
      select: {
        id: true,
        tenantId: true,
        connectionId: true,
        agentPhoneNumber: true,
        monthlyRentalPaisa: true,
        billingAnchorDay: true,
        billingCycleCount: true,
        consecutiveUnpaidCycles: true,
        pausedAt: true,
        suspendedForNonPaymentAt: true,
        nextDueDate: true,
        lastBilledAt: true,
        tenant: {
          select: {
            id: true,
            name: true,
            email: true,
            isActive: true,
          },
        },
      },
      orderBy: [{ nextDueDate: "asc" }, { createdAt: "asc" }],
    });
  }

  async chargeCycleAtomically(
    input: ChargeConnectionCycleInput,
  ): Promise<ChargeConnectionCycleResult> {
    const now = input.now ?? new Date();
    const requireActivePlan = input.requireActiveTenantPlan ?? true;

    return prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<SarvamTelephonyConnectionBilling[]>`
        SELECT * FROM "SarvamTelephonyConnectionBilling"
        WHERE "id" = ${input.billingId}
        FOR UPDATE
      `;
      const billing = locked[0];
      if (!billing) {
        return { charged: false, reason: "NOT_FOUND", billing: null };
      }

      if (billing.suspendedForNonPaymentAt) {
        return {
          charged: false,
          reason: "DUNNING_SUSPENDED",
          billing,
          dunningSuspended: true,
        };
      }

      if (!billing.isActive) {
        return { charged: false, reason: "INACTIVE", billing };
      }

      if (billing.monthlyRentalPaisa <= 0) {
        return { charged: false, reason: "ZERO_RENTAL", billing };
      }

      if (billing.nextDueDate && billing.nextDueDate > now) {
        return { charged: false, reason: "NOT_DUE", billing };
      }

      const tenant = await tx.tenant.findUnique({
        where: { id: billing.tenantId },
        select: {
          id: true,
          name: true,
          email: true,
          isActive: true,
          tenantPlan: { select: { status: true } },
        },
      });

      if (
        requireActivePlan &&
        (!tenant ||
          !tenant.isActive ||
          tenant.tenantPlan?.status !== "ACTIVE")
      ) {
        const pausedBilling = billing.pausedAt
          ? billing
          : await tx.sarvamTelephonyConnectionBilling.update({
              where: { id: billing.id },
              data: { pausedAt: now },
            });
        return {
          charged: false,
          reason: "TENANT_OR_PLAN_INACTIVE",
          billing: pausedBilling,
        };
      }

      const activeAgents = await tx.sarvamAgent.findMany({
        where: {
          status: "ACTIVE",
          apiKey: {
            tenantId: billing.tenantId,
            isActive: true,
          },
        },
        select: { connectionConfigs: true },
      });
      const stillReferenced = activeAgents.some((a) =>
        this.mapper
          .parseConnectionConfigs(a.connectionConfigs)
          .some(
            (c) =>
              c.connection_id === billing.connectionId &&
              (c.agent_phone_number ?? "") === billing.agentPhoneNumber,
          ),
      );

      if (!stillReferenced) {
        const deactivated = await tx.sarvamTelephonyConnectionBilling.update({
          where: { id: billing.id },
          data: { isActive: false, pausedAt: billing.pausedAt ?? now },
        });
        return {
          charged: false,
          reason: "NO_ACTIVE_AGENT",
          billing: deactivated,
        };
      }

      // Dunning check before accruing an additional unpaid cycle.
      const walletBefore = await tx.wallet.findUnique({
        where: { tenantId: billing.tenantId },
        select: {
          cashBalance: true,
          bonusBalance: true,
          bonusExpiresAt: true,
        },
      });
      if (walletBefore) {
        const effectiveAvailableBefore = getEffectiveAvailableBalance(
          walletBefore,
          now,
        );
        if (
          shouldSuspendForDunning({
            consecutiveUnpaidCycles: billing.consecutiveUnpaidCycles,
            cashBalancePaisa: walletBefore.cashBalance,
            effectiveAvailableBalancePaisa: effectiveAvailableBefore,
          })
        ) {
          const suspended = await tx.sarvamTelephonyConnectionBilling.update({
            where: { id: billing.id },
            data: {
              isActive: false,
              pausedAt: now,
              suspendedForNonPaymentAt: now,
            },
          });

          if (this.emailOutbox && tenant) {
            if (tenant.email) {
              await this.emailOutbox.enqueue(
                {
                  idempotencyKey: `telephony_rental:${billing.id}:dunning:${billing.billingCycleCount}:tenant`,
                  to: tenant.email,
                  subject: `KOOI — Telephony Connection Billing Suspended (${billing.agentPhoneNumber})`,
                  html: telephonyRentalDunningSuspendedEmailHtml({
                    tenantName: tenant.name,
                    connectionId: billing.connectionId,
                    agentPhoneNumber: billing.agentPhoneNumber,
                    monthlyRentalPaisa: billing.monthlyRentalPaisa,
                    cashBalancePaisa: walletBefore.cashBalance,
                    consecutiveUnpaidCycles: billing.consecutiveUnpaidCycles,
                    suspendedAt: now,
                    isAdminCopy: false,
                  }),
                },
                tx,
              );
            }

            const admins = await tx.platformAdmin.findMany({
              where: { user: { is: { isActive: true } } },
              select: { user: { select: { email: true } } },
            });
            for (const admin of admins) {
              if (!admin.user.email) continue;
              await this.emailOutbox.enqueue(
                {
                  idempotencyKey: `telephony_rental:${billing.id}:dunning:${billing.billingCycleCount}:admin:${admin.user.email}`,
                  to: admin.user.email,
                  subject: `KOOI Admin Alert — Telephony Billing Suspended for ${tenant.name}`,
                  html: telephonyRentalDunningSuspendedEmailHtml({
                    tenantName: tenant.name,
                    connectionId: billing.connectionId,
                    agentPhoneNumber: billing.agentPhoneNumber,
                    monthlyRentalPaisa: billing.monthlyRentalPaisa,
                    cashBalancePaisa: walletBefore.cashBalance,
                    consecutiveUnpaidCycles: billing.consecutiveUnpaidCycles,
                    suspendedAt: now,
                    isAdminCopy: true,
                  }),
                },
                tx,
              );
            }
          }

          return {
            charged: false,
            reason: "DUNNING_SUSPENDED",
            billing: suspended,
            tenant: tenant
              ? { id: tenant.id, name: tenant.name, email: tenant.email }
              : undefined,
            dunningSuspended: true,
          };
        }
      }

      const isInitialCharge = billing.nextDueDate === null;
      const effectiveAnchor =
        billing.billingAnchorDay ?? getIstDayOfMonth(now);
      const nextDueDate = computeNextCycleDueDate({
        currentDueDate: billing.nextDueDate,
        pausedAt: billing.pausedAt,
        anchorDay: effectiveAnchor,
        now,
      });
      const nextCycle = billing.billingCycleCount + 1;
      const idempotencyKey = `telephony_rental:${billing.id}:cycle:${nextCycle}`;
      const periodStart =
        billing.nextDueDate && !billing.pausedAt ? billing.nextDueDate : now;
      const description = formatRentalDescription({
        connectionId: billing.connectionId,
        agentPhoneNumber: billing.agentPhoneNumber,
        billedAt: periodStart,
        nextDueDate,
      });

      const transaction = await this.walletRepo.debitInTransaction(tx, {
        tenantId: billing.tenantId,
        amount: billing.monthlyRentalPaisa,
        description,
        sourceType: "TELEPHONY_RENTAL",
        sourceId: billing.id,
        idempotencyKey,
        createdBy: input.createdBy ?? "SYSTEM",
        allowOverdraft: true,
        deductFrom: "CASH_ONLY",
      });

      const totalBalanceAfterPaisa =
        transaction.cashBalanceAfter + transaction.bonusBalanceAfter;
      const nextUnpaidCount =
        transaction.cashBalanceAfter < 0 && totalBalanceAfterPaisa <= 0
          ? billing.consecutiveUnpaidCycles + 1
          : 0;

      const updatedBilling = await tx.sarvamTelephonyConnectionBilling.update({
        where: { id: billing.id },
        data: {
          billingAnchorDay: effectiveAnchor,
          billingCycleCount: nextCycle,
          consecutiveUnpaidCycles: nextUnpaidCount,
          pausedAt: null,
          nextDueDate,
          lastBilledAt: now,
        },
      });

      if (this.emailOutbox && tenant?.email) {
        const subject = isInitialCharge
          ? `KOOI — Telephony Connection Activation Rental Debited (₹${(billing.monthlyRentalPaisa / 100).toFixed(2)})`
          : `KOOI — Monthly Telephony Rental Debited (₹${(billing.monthlyRentalPaisa / 100).toFixed(2)})`;

        await this.emailOutbox.enqueue(
          {
            idempotencyKey: `telephony_rental:${billing.id}:cycle:${nextCycle}:email`,
            to: tenant.email,
            subject,
            html: telephonyRentalEmailHtml({
              tenantName: tenant.name,
              connectionId: billing.connectionId,
              agentPhoneNumber: billing.agentPhoneNumber,
              amountPaisa: billing.monthlyRentalPaisa,
              cashBalanceAfterPaisa: transaction.cashBalanceAfter,
              totalBalanceAfterPaisa,
              billedAt: periodStart,
              nextDueDate,
              isInitialCharge,
            }),
          },
          tx,
        );
      }

      return {
        charged: true,
        billing: updatedBilling,
        transaction,
        tenant: tenant
          ? { id: tenant.id, name: tenant.name, email: tenant.email }
          : undefined,
        billedAt: periodStart,
        nextDueDate,
        isInitialCharge,
      };
    });
  }
}
