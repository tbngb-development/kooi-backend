import { TZDate } from "@date-fns/tz";

export const TELEPHONY_BILLING_TIMEZONE = "Asia/Kolkata";
export const MAX_CATCHUP_CYCLES_PER_RUN = 3;
export const MAX_CONSECUTIVE_UNPAID_CYCLES = 2;

/**
 * Returns the 1-based day of month (1..31) in Asia/Kolkata for a given UTC Date.
 */
export function getIstDayOfMonth(date: Date): number {
  return new TZDate(date, TELEPHONY_BILLING_TIMEZONE).getDate();
}

/**
 * Adds `months` calendar months in Asia/Kolkata, clamping to the target month's
 * last calendar day when `anchorDay` exceeds it (e.g. Jan 31 -> Feb 28/29 -> Mar 31).
 */
export function addCalendarMonths(
  date: Date,
  months: number,
  anchorDay?: number | null,
): Date {
  const ist = new TZDate(date, TELEPHONY_BILLING_TIMEZONE);
  const desiredDay = anchorDay ?? ist.getDate();

  const targetMonthIndex = ist.getMonth() + months;
  const targetYear = ist.getFullYear() + Math.floor(targetMonthIndex / 12);
  const normalizedMonth = ((targetMonthIndex % 12) + 12) % 12;

  const daysInTargetMonth = new Date(
    targetYear,
    normalizedMonth + 1,
    0,
  ).getDate();
  const clampedDay = Math.min(desiredDay, daysInTargetMonth);

  const next = new TZDate(
    targetYear,
    normalizedMonth,
    clampedDay,
    ist.getHours(),
    ist.getMinutes(),
    ist.getSeconds(),
    ist.getMilliseconds(),
    TELEPHONY_BILLING_TIMEZONE,
  );

  return new Date(next.getTime());
}

/**
 * Computes the next due date for a billing cycle:
 * - Initial charge (`currentDueDate === null`) or resuming after an intentional
 *   pause (`pausedAt != null`): starts a fresh 1-month cycle from `now`.
 * - Continuously active connection (`pausedAt == null` and `currentDueDate != null`):
 *   advances strictly +1 calendar month from `currentDueDate` so missed active
 *   cycles due to downtime or failed charges are never silently forgiven.
 */
export function computeNextCycleDueDate(params: {
  currentDueDate: Date | null;
  pausedAt: Date | null;
  anchorDay: number | null | undefined;
  now: Date;
}): Date {
  const { currentDueDate, pausedAt, anchorDay, now } = params;
  if (!currentDueDate || pausedAt) {
    const effectiveAnchor = anchorDay ?? getIstDayOfMonth(now);
    return addCalendarMonths(now, 1, effectiveAnchor);
  }

  const effectiveAnchor = anchorDay ?? getIstDayOfMonth(currentDueDate);
  return addCalendarMonths(currentDueDate, 1, effectiveAnchor);
}

/**
 * Dunning guard: prevents abandoned active workspaces from accruing unbounded
 * negative cash indefinitely. Returns true once `consecutiveUnpaidCycles` reaches
 * the cap while the wallet remains unpaid (negative cash and non-positive total
 * available balance).
 */
export function shouldSuspendForDunning(params: {
  consecutiveUnpaidCycles: number;
  cashBalancePaisa: number;
  effectiveAvailableBalancePaisa: number;
}): boolean {
  return (
    params.consecutiveUnpaidCycles >= MAX_CONSECUTIVE_UNPAID_CYCLES &&
    params.cashBalancePaisa < 0 &&
    params.effectiveAvailableBalancePaisa <= 0
  );
}

export function formatRentalDescription(params: {
  connectionId: string;
  agentPhoneNumber: string;
  billedAt: Date;
  nextDueDate: Date;
}): string {
  const fmt = (d: Date) =>
    d.toLocaleDateString("en-IN", {
      timeZone: TELEPHONY_BILLING_TIMEZONE,
      day: "2-digit",
      month: "short",
      year: "numeric",
    });

  return `Monthly telephony rental (${params.connectionId} / ${params.agentPhoneNumber}) for ${fmt(params.billedAt)} – ${fmt(params.nextDueDate)}`;
}
