import { describe, it, expect, vi, beforeEach } from "vitest";
import { CreatePhoneNumberUseCase } from "../application/use-cases/create-phone-number.use-case";
import { AssignPhoneNumberUseCase } from "../application/use-cases/assign-phone-number.use-case";
import { UpdatePhoneNumberUseCase } from "../application/use-cases/update-phone-number.use-case";
import { ChargePhoneNumberRentalsUseCase } from "../application/use-cases/charge-phone-number-rentals.use-case";
import type {
  ChargePhoneNumberCycleInput,
  ChargePhoneNumberCycleResult,
  DuePhoneNumberRental,
  IPhoneNumberRepository,
} from "../application/interfaces/phone-number-repository.interface";
import type { PhoneNumberDetailDto } from "../application/dto/phone-number.dto";
import type { WalletRepository } from "../../wallet/application/interfaces/wallet-repository.interface";
import type { CheckLowBalanceUseCase } from "../../wallet/application/use-cases/check-low-balance.use-case";
import type { CreditEnforcementOrchestrator } from "../../wallet/application/use-cases/credit-enforcement-orchestrator";

describe("PhoneNumber Monthly Rental Lifecycle & Sweeps", () => {
  let repo: IPhoneNumberRepository;
  let walletRepo: WalletRepository;
  let checkLowBalance: CheckLowBalanceUseCase;
  let creditEnforcement: CreditEnforcementOrchestrator;
  let chargeRentals: ChargePhoneNumberRentalsUseCase;

  const basePhone = (
    overrides: Partial<PhoneNumberDetailDto> = {},
  ): PhoneNumberDetailDto => ({
    id: "pn-1",
    phoneNumber: "+918000000001",
    friendlyName: "Main Line",
    provider: "BOLNA",
    status: "ACTIVE",
    capabilities: "BOTH",
    tenantId: null,
    assistantId: null,
    monthlyRentalPaisa: 50_000,
    billingPausedAt: null,
    suspendedForNonPaymentAt: null,
    nextDueDate: null,
    lastBilledAt: null,
    tenant: null,
    assistant: null,
    createdAt: new Date().toISOString(),
    updatedAt: new Date().toISOString(),
    ...overrides,
  });

  beforeEach(() => {
    repo = {
      create: vi.fn(),
      findById: vi.fn(),
      findByPhoneNumber: vi.fn().mockResolvedValue(null),
      findFirstByTenantId: vi.fn(),
      findByTenantId: vi.fn(),
      list: vi.fn(),
      update: vi.fn(),
      assign: vi.fn(),
      unassign: vi.fn(),
      delete: vi.fn(),
      countCallsByPhoneNumber: vi.fn(),
      getTenantInboundAssistants: vi.fn(),
      checkTenantExists: vi.fn().mockResolvedValue(true),
      checkAssistantBelongsToTenant: vi.fn().mockResolvedValue(true),
      findOutboundPhoneNumbers: vi.fn(),
      findDueRentalPhoneNumbers: vi.fn().mockResolvedValue([]),
      chargeRentalCycleAtomically: vi.fn(),
    };
    walletRepo = {
      ensureWallet: vi.fn().mockResolvedValue({}),
    } as unknown as WalletRepository;
    checkLowBalance = {
      execute: vi.fn().mockResolvedValue(undefined),
    } as unknown as CheckLowBalanceUseCase;
    creditEnforcement = {
      enforce: vi.fn().mockResolvedValue({ action: "RESOLVED" }),
    } as unknown as CreditEnforcementOrchestrator;

    chargeRentals = new ChargePhoneNumberRentalsUseCase(
      repo,
      walletRepo,
      checkLowBalance,
      creditEnforcement,
    );
  });

  it("charges upfront on CreatePhoneNumber when assigned, ACTIVE, and rental > 0", async () => {
    const created = basePhone({ tenantId: "t1", monthlyRentalPaisa: 50_000 });
    const charged = basePhone({
      tenantId: "t1",
      monthlyRentalPaisa: 50_000,
      nextDueDate: "2027-01-03T04:30:00.000Z",
    });
    vi.mocked(repo.create).mockResolvedValue(created);
    vi.mocked(repo.chargeRentalCycleAtomically!).mockResolvedValue({
      charged: true,
      phoneNumber: charged,
      tenantId: "t1",
      nextDueDate: new Date("2027-01-03T04:30:00.000Z"),
      isInitialCharge: true,
    });

    const uc = new CreatePhoneNumberUseCase(repo, undefined, chargeRentals);
    const res = await uc.execute({
      phoneNumber: "+918000000001",
      tenantId: "t1",
      monthlyRentalPaisa: 50_000,
    });

    expect(res.nextDueDate).toBe("2027-01-03T04:30:00.000Z");
    expect(checkLowBalance.execute).toHaveBeenCalledTimes(1);
    expect(creditEnforcement.enforce).toHaveBeenCalledTimes(1);
  });

  it("does not fail CreatePhoneNumber or AssignPhoneNumber if billing charge throws (non-fatal)", async () => {
    const created = basePhone({ tenantId: "t1", monthlyRentalPaisa: 50_000 });
    vi.mocked(repo.create).mockResolvedValue(created);
    vi.mocked(repo.findById).mockResolvedValue(created);
    vi.mocked(repo.assign).mockResolvedValue(created);
    vi.mocked(repo.chargeRentalCycleAtomically!).mockRejectedValue(
      new Error("transient DB error"),
    );

    const createUC = new CreatePhoneNumberUseCase(repo, undefined, chargeRentals);
    await expect(
      createUC.execute({
        phoneNumber: "+918000000001",
        tenantId: "t1",
        monthlyRentalPaisa: 50_000,
      }),
    ).resolves.toMatchObject({ id: "pn-1" });

    const assignUC = new AssignPhoneNumberUseCase(repo, undefined, chargeRentals);
    await expect(
      assignUC.execute("pn-1", { tenantId: "t1", assistantId: "ast-1" }),
    ).resolves.toMatchObject({ id: "pn-1" });
  });

  it("charges on UpdatePhoneNumber when status becomes ACTIVE or rental > 0 while assigned", async () => {
    const existing = basePhone({
      tenantId: "t1",
      status: "INACTIVE",
      monthlyRentalPaisa: 50_000,
    });
    const updated = basePhone({
      tenantId: "t1",
      status: "ACTIVE",
      monthlyRentalPaisa: 50_000,
    });
    vi.mocked(repo.findById).mockResolvedValue(existing);
    vi.mocked(repo.update).mockResolvedValue(updated);
    vi.mocked(repo.chargeRentalCycleAtomically!).mockResolvedValue({
      charged: true,
      phoneNumber: {
        ...updated,
        nextDueDate: "2027-01-03T04:30:00.000Z",
      },
      tenantId: "t1",
      nextDueDate: new Date("2027-01-03T04:30:00.000Z"),
    });

    const uc = new UpdatePhoneNumberUseCase(repo, undefined, chargeRentals);
    const res = await uc.execute("pn-1", { status: "ACTIVE" });

    expect(res.nextDueDate).toBe("2027-01-03T04:30:00.000Z");
    expect(repo.chargeRentalCycleAtomically).toHaveBeenCalledTimes(1);
  });

  it("deduplicates post-hooks per tenant and bounds catch-up cycles in chargeAllDue", async () => {
    const dueRows: DuePhoneNumberRental[] = [
      {
        id: "pn-1",
        phoneNumber: "+918000000001",
        provider: "BOLNA",
        tenantId: "t1",
        monthlyRentalPaisa: 50_000,
        billingAnchorDay: 1,
        billingCycleCount: 1,
        consecutiveUnpaidCycles: 0,
        billingPausedAt: null,
        suspendedForNonPaymentAt: null,
        nextDueDate: new Date("2026-01-01T00:00:00.000Z"),
        lastBilledAt: null,
      },
      {
        id: "pn-2",
        phoneNumber: "+918000000002",
        provider: "BOLNA",
        tenantId: "t1",
        monthlyRentalPaisa: 30_000,
        billingAnchorDay: 1,
        billingCycleCount: 0,
        consecutiveUnpaidCycles: 0,
        billingPausedAt: null,
        suspendedForNonPaymentAt: null,
        nextDueDate: null,
        lastBilledAt: null,
      },
    ];

    vi.mocked(repo.findDueRentalPhoneNumbers!).mockResolvedValue(dueRows);
    let pn1Cycles = 0;
    vi.mocked(repo.chargeRentalCycleAtomically!).mockImplementation(
      async (input: ChargePhoneNumberCycleInput): Promise<ChargePhoneNumberCycleResult> => {
        if (input.phoneNumberId === "pn-1") {
          pn1Cycles++;
          return {
            charged: true,
            tenantId: "t1",
            // Always <= now so it tests the 3-cycle catch-up cap
            nextDueDate: new Date("2026-02-01T00:00:00.000Z"),
          };
        }
        return {
          charged: true,
          tenantId: "t1",
          nextDueDate: new Date("2027-01-01T00:00:00.000Z"),
        };
      },
    );

    const res = await chargeRentals.chargeAllDue(
      new Date("2026-06-01T00:00:00.000Z"),
    );

    expect(pn1Cycles).toBe(3); // Bounded at MAX_CATCHUP_CYCLES_PER_RUN = 3
    expect(res).toEqual({ processed: 4, skipped: 0, failed: 0 });
    expect(checkLowBalance.execute).toHaveBeenCalledTimes(1);
    expect(creditEnforcement.enforce).toHaveBeenCalledTimes(1);
  });
});
