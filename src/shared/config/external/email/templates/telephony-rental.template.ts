import {
  emailLayout,
  sectionPadding,
  heading,
  divider,
  infoBox,
  keyValueRow,
  COLORS,
} from "./email-layout";
import { paisaToRupeesFixed } from "../../../../utils/money";

export interface TelephonyRentalTemplateInput {
  tenantName: string;
  connectionId?: string;
  resourceLabel?: string;
  agentPhoneNumber: string;
  amountPaisa: number;
  cashBalanceAfterPaisa: number;
  totalBalanceAfterPaisa: number;
  billedAt: Date;
  nextDueDate: Date;
  isInitialCharge?: boolean;
}

export interface TelephonyRentalDunningSuspendedTemplateInput {
  tenantName: string;
  connectionId?: string;
  resourceLabel?: string;
  agentPhoneNumber: string;
  monthlyRentalPaisa: number;
  cashBalancePaisa: number;
  consecutiveUnpaidCycles: number;
  suspendedAt: Date;
  isAdminCopy?: boolean;
}

function formatIstDate(date: Date): string {
  return date.toLocaleDateString("en-IN", {
    timeZone: "Asia/Kolkata",
    day: "2-digit",
    month: "short",
    year: "numeric",
  });
}

export function telephonyRentalEmailHtml(
  p: TelephonyRentalTemplateInput,
): string {
  const amount = paisaToRupeesFixed(p.amountPaisa);
  const balanceAfter = paisaToRupeesFixed(p.cashBalanceAfterPaisa);
  const isCashNegative = p.cashBalanceAfterPaisa < 0;
  const isCallingBlocked = p.totalBalanceAfterPaisa <= 0;
  const chargeType = p.isInitialCharge
    ? "Telephony connection activation rental"
    : "Monthly telephony connection rental";

  const content = sectionPadding(`
    ${heading(
      p.isInitialCharge
        ? "Telephony connection rental debited"
        : "Monthly telephony rental debited",
      `A ${chargeType.toLowerCase()} has been debited from the cash wallet for ${p.tenantName}.`,
    )}

    <div style="margin:24px 0;background-color:${isCallingBlocked ? COLORS.dangerLight : COLORS.surface};border:1px solid ${isCallingBlocked ? `${COLORS.danger}30` : COLORS.border};border-radius:12px;padding:24px;text-align:center;">
      <p style="margin:0 0 6px 0;font-size:12px;color:${isCallingBlocked ? COLORS.danger : COLORS.textMuted};text-transform:uppercase;letter-spacing:1.5px;font-weight:700;">
        Amount Debited
      </p>
      <p style="margin:0;font-size:32px;font-weight:800;color:${isCallingBlocked ? COLORS.danger : COLORS.textBase};line-height:1.2;letter-spacing:-0.5px;">
        ₹${amount}
      </p>
    </div>

    <div style="border:1px solid ${COLORS.border}; border-radius:8px; overflow:hidden; margin-bottom:24px;">
      <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%"
             style="background-color:${COLORS.surface};">
        ${keyValueRow("Organization", p.tenantName)}
        ${p.connectionId ? keyValueRow(p.resourceLabel ?? "Connection ID", `<code>${p.connectionId}</code>`) : ""}
        ${keyValueRow("Phone Number", p.agentPhoneNumber)}
        ${keyValueRow("Billing Date", formatIstDate(p.billedAt))}
        ${keyValueRow("Next Due Date", formatIstDate(p.nextDueDate))}
        ${keyValueRow(
          "Cash Balance After Debit",
          `<span style="color:${isCashNegative ? COLORS.danger : COLORS.textBase};font-weight:700;">₹${balanceAfter}</span>`,
        )}
      </table>
    </div>

    ${divider()}

    ${
      isCallingBlocked
        ? infoBox(
            "<strong>Action Required:</strong> Your total available wallet balance is ₹0.00 or below, so outbound calling is paused. Please recharge your wallet to resume calling.",
            "danger",
          )
        : isCashNegative
          ? infoBox(
              "<strong>Cash Overdraft Notice:</strong> Your cash wallet balance is now negative, though outbound calling remains active while your promotional bonus covers call usage. Please recharge cash to clear the negative balance.",
              "warning",
            )
          : infoBox(
              `This rental covers your telephony connection until <strong>${formatIstDate(p.nextDueDate)}</strong>. Promotional bonus balance is reserved strictly for call usage.`,
              "info",
            )
    }
  `);

  return emailLayout({
    previewText: `Telephony rental debited: ₹${amount} for ${p.agentPhoneNumber} (next due ${formatIstDate(p.nextDueDate)})`,
    content,
  });
}

export function telephonyRentalDunningSuspendedEmailHtml(
  p: TelephonyRentalDunningSuspendedTemplateInput,
): string {
  const rental = paisaToRupeesFixed(p.monthlyRentalPaisa);
  const cashBalance = paisaToRupeesFixed(p.cashBalancePaisa);

  const content = sectionPadding(`
    ${heading(
      "Telephony connection billing suspended",
      p.isAdminCopy
        ? `Recurring telephony billing for ${p.tenantName} was suspended after ${p.consecutiveUnpaidCycles} consecutive unpaid cycles.`
        : `Recurring telephony billing for ${p.tenantName} has been suspended due to consecutive unpaid wallet balances.`,
    )}

    <div style="border:1px solid ${COLORS.border}; border-radius:8px; overflow:hidden; margin:24px 0;">
      <table role="presentation" cellspacing="0" cellpadding="0" border="0" width="100%"
             style="background-color:${COLORS.surface};">
        ${keyValueRow("Organization", p.tenantName)}
        ${p.connectionId ? keyValueRow(p.resourceLabel ?? "Connection ID", `<code>${p.connectionId}</code>`) : ""}
        ${keyValueRow("Phone Number", p.agentPhoneNumber)}
        ${keyValueRow("Monthly Rental", `₹${rental}`)}
        ${keyValueRow("Unpaid Cycles", `${p.consecutiveUnpaidCycles}`)}
        ${keyValueRow(
          "Current Cash Balance",
          `<span style="color:${COLORS.danger};font-weight:700;">₹${cashBalance}</span>`,
        )}
        ${keyValueRow("Suspended On", formatIstDate(p.suspendedAt))}
      </table>
    </div>

    ${divider()}

    ${infoBox(
      p.isAdminCopy
        ? "<strong>Admin Action:</strong> Further automatic rental overdrafts have been halted for this connection. Once the tenant recharges to a non-negative cash balance, re-saving the Sarvam agent will resume billing."
        : "<strong>Action Required:</strong> Automatic rental renewal for this connection has been suspended after consecutive unpaid cycles. Please recharge your wallet and contact support to restore service.",
      "danger",
    )}
  `);

  return emailLayout({
    previewText: `Telephony connection billing suspended for ${p.agentPhoneNumber} (${p.tenantName})`,
    content,
  });
}
