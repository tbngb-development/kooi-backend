import type { PhoneNumber, Prisma } from "@prisma/client";
import prisma from "../../../../shared/config/database/prisma";
import type { IEmailOutboxRepository } from "../../../../shared/config/external/email/outbox-repository.types";
import {
  telephonyRentalDunningSuspendedEmailHtml,
  telephonyRentalEmailHtml,
} from "../../../../shared/config/external/email/templates/telephony-rental.template";
import {
  computeNextCycleDueDate,
  formatRentalDescription,
  getIstDayOfMonth,
  shouldSuspendForDunning,
} from "../../../../shared/utils/telephony-billing.rules";
import type { WalletRepository } from "../../../wallet/application/interfaces/wallet-repository.interface";
import { getEffectiveAvailableBalance } from "../../../wallet/domain/rules/bonus-first-deduction.rules";
import type {
  ChargePhoneNumberCycleInput,
  ChargePhoneNumberCycleResult,
  DuePhoneNumberRental,
  IPhoneNumberRepository,
} from "../../application/interfaces/phone-number-repository.interface";
import type {
  CreatePhoneNumberDto,
  UpdatePhoneNumberDto,
  AssignPhoneNumberDto,
  PhoneNumberFilterDto,
  PhoneNumberDetailDto,
  TenantInboundAssistantDto,
} from "../../application/dto/phone-number.dto";

const phoneInclude = {
  tenant: {
    select: {
      id: true,
      name: true,
      email: true,
    },
  },
  assistant: {
    select: {
      id: true,
      name: true,
      platformAgent: {
        select: {
          id: true,
          name: true,
          type: true,
        },
      },
    },
  },
} as const;

export class PrismaPhoneNumberRepository implements IPhoneNumberRepository {
  constructor(
    private readonly walletRepo?: WalletRepository,
    private readonly emailOutbox?: IEmailOutboxRepository,
  ) {}

  private format(item: any): PhoneNumberDetailDto {
    return {
      id: item.id,
      phoneNumber: item.phoneNumber,
      friendlyName: item.friendlyName,
      provider: item.provider,
      status: item.status,
      capabilities: item.capabilities,
      tenantId: item.tenantId,
      assistantId: item.assistantId,
      monthlyRentalPaisa: item.monthlyRentalPaisa ?? 0,
      billingPausedAt: item.billingPausedAt
        ? item.billingPausedAt.toISOString()
        : null,
      suspendedForNonPaymentAt: item.suspendedForNonPaymentAt
        ? item.suspendedForNonPaymentAt.toISOString()
        : null,
      nextDueDate: item.nextDueDate ? item.nextDueDate.toISOString() : null,
      lastBilledAt: item.lastBilledAt ? item.lastBilledAt.toISOString() : null,
      tenant: item.tenant ?? null,
      assistant: item.assistant ?? null,
      createdAt: item.createdAt.toISOString(),
      updatedAt: item.updatedAt.toISOString(),
    };
  }

  async create(
    dto: CreatePhoneNumberDto & { normalizedPhone: string },
  ): Promise<PhoneNumberDetailDto> {
    const created = await prisma.phoneNumber.create({
      data: {
        phoneNumber: dto.normalizedPhone,
        friendlyName: dto.friendlyName?.trim() || null,
        provider: dto.provider ?? "BOLNA",
        capabilities: dto.capabilities ?? "BOTH",
        status: dto.status ?? "ACTIVE",
        monthlyRentalPaisa: dto.monthlyRentalPaisa ?? 0,
        tenantId: dto.tenantId || null,
        assistantId: dto.assistantId || null,
      },
      include: phoneInclude,
    });

    return this.format(created);
  }

  async findById(id: string): Promise<PhoneNumberDetailDto | null> {
    const item = await prisma.phoneNumber.findUnique({
      where: { id },
      include: phoneInclude,
    });
    return item ? this.format(item) : null;
  }

  async findByPhoneNumber(
    phoneNumber: string,
  ): Promise<PhoneNumberDetailDto | null> {
    const item = await prisma.phoneNumber.findUnique({
      where: { phoneNumber },
      include: phoneInclude,
    });
    return item ? this.format(item) : null;
  }

  async findFirstByTenantId(
    tenantId: string,
  ): Promise<PhoneNumberDetailDto | null> {
    const item = await prisma.phoneNumber.findFirst({
      where: { tenantId, status: "ACTIVE" },
      orderBy: { createdAt: "desc" },
      include: phoneInclude,
    });
    return item ? this.format(item) : null;
  }

  async findByTenantId(tenantId: string): Promise<PhoneNumberDetailDto[]> {
    const items = await prisma.phoneNumber.findMany({
      where: { tenantId },
      orderBy: { createdAt: "desc" },
      include: phoneInclude,
    });
    return items.map((i) => this.format(i));
  }

  async list(filter: PhoneNumberFilterDto): Promise<{
    phoneNumbers: PhoneNumberDetailDto[];
    total: number;
    stats: {
      total: number;
      assigned: number;
      available: number;
      active: number;
    };
  }> {
    const page = Math.max(Number(filter.page) || 1, 1);
    const limit = Math.min(Math.max(Number(filter.limit) || 20, 1), 100);
    const skip = (page - 1) * limit;

    const where: Prisma.PhoneNumberWhereInput = {};

    if (filter.search?.trim()) {
      const term = filter.search.trim();
      where.OR = [
        { phoneNumber: { contains: term, mode: "insensitive" } },
        { friendlyName: { contains: term, mode: "insensitive" } },
      ];
    }

    if (filter.status) {
      where.status = filter.status;
    }

    if (filter.provider) {
      where.provider = filter.provider;
    }

    if (filter.capabilities) {
      where.capabilities = filter.capabilities;
    }

    if (filter.isAssigned !== undefined) {
      where.tenantId = filter.isAssigned ? { not: null } : null;
    }

    if (filter.tenantId) {
      where.tenantId = filter.tenantId;
    }

    const [items, total, statTotal, statAssigned, statAvailable, statActive] =
      await Promise.all([
        prisma.phoneNumber.findMany({
          where,
          skip,
          take: limit,
          orderBy: { createdAt: "desc" },
          include: phoneInclude,
        }),
        prisma.phoneNumber.count({ where }),
        prisma.phoneNumber.count(),
        prisma.phoneNumber.count({ where: { tenantId: { not: null } } }),
        prisma.phoneNumber.count({
          where: { tenantId: null, status: "ACTIVE" },
        }),
        prisma.phoneNumber.count({ where: { status: "ACTIVE" } }),
      ]);

    return {
      phoneNumbers: items.map((i) => this.format(i)),
      total,
      stats: {
        total: statTotal,
        assigned: statAssigned,
        available: statAvailable,
        active: statActive,
      },
    };
  }

  async update(
    id: string,
    dto: UpdatePhoneNumberDto,
  ): Promise<PhoneNumberDetailDto> {
    const updated = await prisma.$transaction(async (tx) => {
      const existing = await tx.phoneNumber.findUnique({ where: { id } });
      if (!existing) {
        return tx.phoneNumber.update({
          where: { id },
          data: {},
          include: phoneInclude,
        });
      }

      const becomingInactive =
        dto.status !== undefined &&
        dto.status !== "ACTIVE" &&
        existing.status === "ACTIVE";

      let liftDunning = false;
      if (
        (dto.status === "ACTIVE" || dto.monthlyRentalPaisa !== undefined) &&
        existing.suspendedForNonPaymentAt &&
        existing.tenantId
      ) {
        const wallet = await tx.wallet.findUnique({
          where: { tenantId: existing.tenantId },
          select: { cashBalance: true },
        });
        if ((wallet?.cashBalance ?? 0) >= 0) {
          liftDunning = true;
        }
      }

      return tx.phoneNumber.update({
        where: { id },
        data: {
          ...(dto.friendlyName !== undefined
            ? { friendlyName: dto.friendlyName?.trim() || null }
            : {}),
          ...(dto.provider ? { provider: dto.provider } : {}),
          ...(dto.status ? { status: dto.status } : {}),
          ...(dto.capabilities ? { capabilities: dto.capabilities } : {}),
          ...(dto.monthlyRentalPaisa !== undefined
            ? { monthlyRentalPaisa: dto.monthlyRentalPaisa }
            : {}),
          ...(becomingInactive ? { billingPausedAt: new Date() } : {}),
          ...(liftDunning
            ? { suspendedForNonPaymentAt: null, consecutiveUnpaidCycles: 0 }
            : {}),
        },
        include: phoneInclude,
      });
    });
    return this.format(updated);
  }

  async assign(
    id: string,
    dto: AssignPhoneNumberDto,
  ): Promise<PhoneNumberDetailDto> {
    const updated = await prisma.$transaction(async (tx) => {
      const existing = await tx.phoneNumber.findUnique({ where: { id } });
      const tenantChanged = !existing || existing.tenantId !== dto.tenantId;

      let liftDunning = false;
      if (!tenantChanged && existing?.suspendedForNonPaymentAt) {
        const wallet = await tx.wallet.findUnique({
          where: { tenantId: dto.tenantId },
          select: { cashBalance: true },
        });
        if ((wallet?.cashBalance ?? 0) >= 0) {
          liftDunning = true;
        }
      }

      return tx.phoneNumber.update({
        where: { id },
        data: {
          tenantId: dto.tenantId,
          assistantId: dto.assistantId ?? null,
          ...(tenantChanged
            ? {
                billingAnchorDay: null,
                billingCycleCount: 0,
                consecutiveUnpaidCycles: 0,
                billingPausedAt: null,
                suspendedForNonPaymentAt: null,
                nextDueDate: null,
                lastBilledAt: null,
              }
            : liftDunning
              ? {
                  suspendedForNonPaymentAt: null,
                  consecutiveUnpaidCycles: 0,
                }
              : {}),
        },
        include: phoneInclude,
      });
    });
    return this.format(updated);
  }

  async unassign(id: string): Promise<PhoneNumberDetailDto> {
    const updated = await prisma.phoneNumber.update({
      where: { id },
      data: {
        tenantId: null,
        assistantId: null,
        billingPausedAt: new Date(),
      },
      include: phoneInclude,
    });
    return this.format(updated);
  }

  async delete(id: string): Promise<void> {
    await prisma.phoneNumber.delete({ where: { id } });
  }

  async countCallsByPhoneNumber(phoneNumber: string): Promise<number> {
    return prisma.call.count({
      where: {
        agentNumber: phoneNumber,
        isDeleted: false,
      },
    });
  }

  async getTenantInboundAssistants(
    tenantId: string,
  ): Promise<TenantInboundAssistantDto[]> {
    const assistants = await prisma.assistant.findMany({
      where: {
        tenantId,
        isDeleted: false,
        platformAgent: {
          type: { in: ["INBOUND", "BOTH"] },
        },
      },
      include: {
        platformAgent: {
          select: {
            id: true,
            name: true,
            type: true,
          },
        },
      },
      orderBy: { name: "asc" },
    });

    return assistants.map((a) => ({
      id: a.id,
      name: a.name,
      platformAgentName: a.platformAgent?.name,
      platformAgentType: a.platformAgent?.type,
    }));
  }

  async checkTenantExists(tenantId: string): Promise<boolean> {
    const tenant = await prisma.tenant.findUnique({
      where: { id: tenantId },
      select: { id: true },
    });
    return Boolean(tenant);
  }

  async checkAssistantBelongsToTenant(
    assistantId: string,
    tenantId: string,
  ): Promise<boolean> {
    const assistant = await prisma.assistant.findFirst({
      where: {
        id: assistantId,
        tenantId,
        isDeleted: false,
      },
      select: { id: true },
    });
    return Boolean(assistant);
  }

  async findOutboundPhoneNumbers(tenantId: string): Promise<string[]> {
    const phones = await prisma.phoneNumber.findMany({
      where: {
        tenantId,
        status: "ACTIVE",
        capabilities: { in: ["OUTBOUND", "BOTH"] },
      },
      select: { phoneNumber: true },
      orderBy: { createdAt: "asc" },
    });

    return phones.map((p) => p.phoneNumber);
  }

  async findDueRentalPhoneNumbers(
    now = new Date(),
  ): Promise<DuePhoneNumberRental[]> {
    const rows = await prisma.phoneNumber.findMany({
      where: {
        status: "ACTIVE",
        tenantId: { not: null },
        suspendedForNonPaymentAt: null,
        monthlyRentalPaisa: { gt: 0 },
        OR: [{ nextDueDate: null }, { nextDueDate: { lte: now } }],
        tenant: {
          is: {
            isActive: true,
            tenantPlan: { is: { status: "ACTIVE" } },
          },
        },
      },
      select: {
        id: true,
        phoneNumber: true,
        provider: true,
        tenantId: true,
        monthlyRentalPaisa: true,
        billingAnchorDay: true,
        billingCycleCount: true,
        consecutiveUnpaidCycles: true,
        billingPausedAt: true,
        suspendedForNonPaymentAt: true,
        nextDueDate: true,
        lastBilledAt: true,
      },
      orderBy: [{ nextDueDate: "asc" }, { createdAt: "asc" }],
    });

    return rows
      .filter((r) => Boolean(r.tenantId))
      .map((r) => ({
        ...r,
        tenantId: r.tenantId!,
      }));
  }

  async chargeRentalCycleAtomically(
    input: ChargePhoneNumberCycleInput,
  ): Promise<ChargePhoneNumberCycleResult> {
    const walletRepo = this.walletRepo;
    if (!walletRepo) {
      throw new Error(
        "WalletRepository is required to charge phone number rentals",
      );
    }

    const now = input.now ?? new Date();

    return prisma.$transaction(async (tx) => {
      const locked = await tx.$queryRaw<PhoneNumber[]>`
        SELECT * FROM "PhoneNumber"
        WHERE "id" = ${input.phoneNumberId}
        FOR UPDATE
      `;
      const phone = locked[0];
      if (!phone) {
        return { charged: false, reason: "NOT_FOUND", phoneNumber: null };
      }

      if (phone.suspendedForNonPaymentAt) {
        return {
          charged: false,
          reason: "DUNNING_SUSPENDED",
          tenantId: phone.tenantId,
          dunningSuspended: true,
        };
      }

      if (phone.status !== "ACTIVE") {
        return {
          charged: false,
          reason: "INACTIVE",
          tenantId: phone.tenantId,
        };
      }

      if (!phone.tenantId) {
        return { charged: false, reason: "UNASSIGNED", tenantId: null };
      }

      if (phone.monthlyRentalPaisa <= 0) {
        return {
          charged: false,
          reason: "ZERO_RENTAL",
          tenantId: phone.tenantId,
        };
      }

      if (phone.nextDueDate && phone.nextDueDate > now) {
        return {
          charged: false,
          reason: "NOT_DUE",
          tenantId: phone.tenantId,
        };
      }

      const tenant = await tx.tenant.findUnique({
        where: { id: phone.tenantId },
        select: {
          id: true,
          name: true,
          email: true,
          isActive: true,
          tenantPlan: { select: { status: true } },
        },
      });

      if (
        !tenant ||
        !tenant.isActive ||
        tenant.tenantPlan?.status !== "ACTIVE"
      ) {
        if (!phone.billingPausedAt) {
          await tx.phoneNumber.update({
            where: { id: phone.id },
            data: { billingPausedAt: now },
          });
        }
        return {
          charged: false,
          reason: "TENANT_OR_PLAN_INACTIVE",
          tenantId: phone.tenantId,
        };
      }

      const walletBefore = await tx.wallet.findUnique({
        where: { tenantId: phone.tenantId },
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
            consecutiveUnpaidCycles: phone.consecutiveUnpaidCycles,
            cashBalancePaisa: walletBefore.cashBalance,
            effectiveAvailableBalancePaisa: effectiveAvailableBefore,
          })
        ) {
          const suspended = await tx.phoneNumber.update({
            where: { id: phone.id },
            data: {
              billingPausedAt: now,
              suspendedForNonPaymentAt: now,
            },
            include: phoneInclude,
          });

          if (this.emailOutbox) {
            if (tenant.email) {
              await this.emailOutbox.enqueue(
                {
                  idempotencyKey: `phone_number_rental:${phone.id}:${phone.tenantId}:dunning:${phone.billingCycleCount}:tenant`,
                  to: tenant.email,
                  subject: `KOOI — Phone Number Rental Billing Suspended (${phone.phoneNumber})`,
                  html: telephonyRentalDunningSuspendedEmailHtml({
                    tenantName: tenant.name,
                    connectionId: phone.provider,
                    resourceLabel: "Provider",
                    agentPhoneNumber: phone.phoneNumber,
                    monthlyRentalPaisa: phone.monthlyRentalPaisa,
                    cashBalancePaisa: walletBefore.cashBalance,
                    consecutiveUnpaidCycles: phone.consecutiveUnpaidCycles,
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
                  idempotencyKey: `phone_number_rental:${phone.id}:${phone.tenantId}:dunning:${phone.billingCycleCount}:admin:${admin.user.email}`,
                  to: admin.user.email,
                  subject: `KOOI Admin Alert — Phone Number Billing Suspended for ${tenant.name}`,
                  html: telephonyRentalDunningSuspendedEmailHtml({
                    tenantName: tenant.name,
                    connectionId: phone.provider,
                    resourceLabel: "Provider",
                    agentPhoneNumber: phone.phoneNumber,
                    monthlyRentalPaisa: phone.monthlyRentalPaisa,
                    cashBalancePaisa: walletBefore.cashBalance,
                    consecutiveUnpaidCycles: phone.consecutiveUnpaidCycles,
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
            phoneNumber: this.format(suspended),
            tenantId: phone.tenantId,
            dunningSuspended: true,
          };
        }
      }

      const isInitialCharge = phone.nextDueDate === null;
      const effectiveAnchor = phone.billingAnchorDay ?? getIstDayOfMonth(now);
      const nextDueDate = computeNextCycleDueDate({
        currentDueDate: phone.nextDueDate,
        pausedAt: phone.billingPausedAt,
        anchorDay: effectiveAnchor,
        now,
      });
      const nextCycle = phone.billingCycleCount + 1;
      const idempotencyKey = `phone_number_rental:${phone.id}:${phone.tenantId}:cycle:${nextCycle}`;
      const periodStart =
        phone.nextDueDate && !phone.billingPausedAt ? phone.nextDueDate : now;
      const description = formatRentalDescription({
        connectionId: phone.provider,
        agentPhoneNumber: phone.phoneNumber,
        billedAt: periodStart,
        nextDueDate,
      });

      const transaction = await walletRepo.debitInTransaction(tx, {
        tenantId: phone.tenantId,
        amount: phone.monthlyRentalPaisa,
        description,
        sourceType: "TELEPHONY_RENTAL",
        sourceId: phone.id,
        idempotencyKey,
        createdBy: input.createdBy ?? "SYSTEM",
        allowOverdraft: true,
        deductFrom: "CASH_ONLY",
      });

      const totalBalanceAfterPaisa =
        transaction.cashBalanceAfter + transaction.bonusBalanceAfter;
      const nextUnpaidCount =
        transaction.cashBalanceAfter < 0 && totalBalanceAfterPaisa <= 0
          ? phone.consecutiveUnpaidCycles + 1
          : 0;

      const updatedPhone = await tx.phoneNumber.update({
        where: { id: phone.id },
        data: {
          billingAnchorDay: effectiveAnchor,
          billingCycleCount: nextCycle,
          consecutiveUnpaidCycles: nextUnpaidCount,
          billingPausedAt: null,
          nextDueDate,
          lastBilledAt: now,
        },
        include: phoneInclude,
      });

      if (this.emailOutbox && tenant.email) {
        const subject = isInitialCharge
          ? `KOOI — Phone Number Activation Rental Debited (₹${(phone.monthlyRentalPaisa / 100).toFixed(2)})`
          : `KOOI — Monthly Phone Number Rental Debited (₹${(phone.monthlyRentalPaisa / 100).toFixed(2)})`;

        await this.emailOutbox.enqueue(
          {
            idempotencyKey: `phone_number_rental:${phone.id}:${phone.tenantId}:cycle:${nextCycle}:email`,
            to: tenant.email,
            subject,
            html: telephonyRentalEmailHtml({
              tenantName: tenant.name,
              connectionId: phone.provider,
              resourceLabel: "Provider",
              agentPhoneNumber: phone.phoneNumber,
              amountPaisa: phone.monthlyRentalPaisa,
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
        phoneNumber: this.format(updatedPhone),
        tenantId: phone.tenantId,
        transaction,
        nextDueDate,
        isInitialCharge,
      };
    });
  }
}
