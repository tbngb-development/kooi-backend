import { describe, it, expect } from "vitest";
import {
  addCalendarMonths,
  computeNextCycleDueDate,
  formatRentalDescription,
  getIstDayOfMonth,
  MAX_CONSECUTIVE_UNPAID_CYCLES,
  shouldSuspendForDunning,
} from "../domain/rules/telephony-billing.rules";
import {
  MAX_MONTHLY_RENTAL_PAISA,
  validateConnectionConfigs,
} from "../domain/rules/sarvam-agent-config.rules";
import { ValidationError } from "../../../shared/errors/validation.error";

describe("telephony-billing.rules", () => {
  it("adds 1 calendar month preserving IST day of month", () => {
    const start = new Date("2026-12-03T04:30:00.000Z");
    const next = addCalendarMonths(start, 1);
    expect(next.toISOString()).toBe("2027-01-03T04:30:00.000Z");
  });

  it("clamps Jan 31 to Feb 28 (non-leap year) and restores Mar 31 via anchorDay", () => {
    const jan31 = new Date("2026-01-31T06:00:00.000Z");
    const anchor = getIstDayOfMonth(jan31);
    expect(anchor).toBe(31);

    const feb = addCalendarMonths(jan31, 1, anchor);
    expect(feb.toISOString()).toBe("2026-02-28T06:00:00.000Z");

    const mar = addCalendarMonths(feb, 1, anchor);
    expect(mar.toISOString()).toBe("2026-03-31T06:00:00.000Z");
  });

  it("clamps Jan 31 to Feb 29 in a leap year", () => {
    const jan31Leap = new Date("2028-01-31T06:00:00.000Z");
    const febLeap = addCalendarMonths(jan31Leap, 1, 31);
    expect(febLeap.toISOString()).toBe("2028-02-29T06:00:00.000Z");
  });

  it("advances strictly 1 month from currentDueDate when continuously active (no silent forgiveness)", () => {
    const oldDue = new Date("2026-01-10T04:30:00.000Z");
    const now = new Date("2026-04-10T04:30:00.000Z");
    const next = computeNextCycleDueDate({
      currentDueDate: oldDue,
      pausedAt: null,
      anchorDay: 10,
      now,
    });
    expect(next.toISOString()).toBe("2026-02-10T04:30:00.000Z");
  });

  it("jumps forward to now + 1 month when resuming from an intentional pause", () => {
    const oldDue = new Date("2026-01-10T04:30:00.000Z");
    const pausedAt = new Date("2026-01-15T04:30:00.000Z");
    const now = new Date("2026-04-10T04:30:00.000Z");
    const next = computeNextCycleDueDate({
      currentDueDate: oldDue,
      pausedAt,
      anchorDay: 10,
      now,
    });
    expect(next.toISOString()).toBe("2026-05-10T04:30:00.000Z");
  });

  it("triggers dunning suspension once consecutiveUnpaidCycles reaches cap with non-positive wallet", () => {
    expect(
      shouldSuspendForDunning({
        consecutiveUnpaidCycles: MAX_CONSECUTIVE_UNPAID_CYCLES - 1,
        cashBalancePaisa: -50_000,
        effectiveAvailableBalancePaisa: -50_000,
      }),
    ).toBe(false);

    expect(
      shouldSuspendForDunning({
        consecutiveUnpaidCycles: MAX_CONSECUTIVE_UNPAID_CYCLES,
        cashBalancePaisa: -100_000,
        effectiveAvailableBalancePaisa: 20_000,
      }),
    ).toBe(false);

    expect(
      shouldSuspendForDunning({
        consecutiveUnpaidCycles: MAX_CONSECUTIVE_UNPAID_CYCLES,
        cashBalancePaisa: -100_000,
        effectiveAvailableBalancePaisa: -100_000,
      }),
    ).toBe(true);
  });

  it("enforces MAX_MONTHLY_RENTAL_PAISA upper bound and preserves undefined when omitted", () => {
    const omitted = validateConnectionConfigs([
      { connection_id: "c1", agent_phone_number: "+918000000001" },
    ]);
    expect(omitted[0].monthly_rental_paisa).toBeUndefined();

    expect(() =>
      validateConnectionConfigs([
        {
          connection_id: "c1",
          agent_phone_number: "+918000000001",
          monthly_rental_paisa: MAX_MONTHLY_RENTAL_PAISA + 1,
        },
      ]),
    ).toThrow(ValidationError);
  });

  it("formats a human-readable rental description with connection id and phone", () => {
    const desc = formatRentalDescription({
      connectionId: "conn_main",
      agentPhoneNumber: "+918000000001",
      billedAt: new Date("2026-12-03T04:30:00.000Z"),
      nextDueDate: new Date("2027-01-03T04:30:00.000Z"),
    });
    expect(desc).toContain("conn_main");
    expect(desc).toContain("+918000000001");
  });
});
