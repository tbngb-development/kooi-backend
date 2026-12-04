import { ValidationError } from "../../../../../shared/errors/validation.error";
import type { SarvamConnectionConfig } from "../../../domain/types/sarvam-agent.types";
import type { ISarvamConnectionBillingRepository } from "../../interfaces/sarvam-connection-billing-repository.interface";

/**
 * Ensures any (connection_id, agent_phone_number) pair shared with another
 * ACTIVE SarvamAgent of the same tenant carries an identical monthly rental.
 */
export async function assertNoSharedConnectionRentalConflicts(params: {
  billingRepo?: ISarvamConnectionBillingRepository;
  tenantId: string;
  excludeAgentId?: string;
  configs: SarvamConnectionConfig[];
}): Promise<void> {
  const { billingRepo, tenantId, excludeAgentId, configs } = params;
  if (!billingRepo?.findSharedConnectionConflicts || configs.length === 0) {
    return;
  }

  const conflicts = await billingRepo.findSharedConnectionConflicts(
    tenantId,
    excludeAgentId,
    configs.map((c) => ({
      connectionId: c.connection_id,
      agentPhoneNumber: c.agent_phone_number ?? "",
      monthlyRentalPaisa: c.monthly_rental_paisa ?? 0,
    })),
  );

  if (conflicts.length > 0) {
    const first = conflicts[0];
    throw new ValidationError([
      {
        field: "connectionConfigs",
        message: `Connection '${first.connectionId}' (${first.agentPhoneNumber}) is already configured on active agent '${first.conflictingAgentName}' with monthly rental ₹${(first.existingRentalPaisa / 100).toFixed(2)}. Shared connections must use the same monthly rental.`,
      },
    ]);
  }
}
