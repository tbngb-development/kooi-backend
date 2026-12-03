import type {
  SarvamTelephonyConnectionBilling,
  WalletTransaction,
} from "@prisma/client";

export interface ActiveTenantConnectionInput {
  connectionId: string;
  agentPhoneNumber: string;
  monthlyRentalPaisa: number;
}

export interface SharedConnectionConflict {
  connectionId: string;
  agentPhoneNumber: string;
  conflictingAgentId: string;
  conflictingAgentName: string;
  existingRentalPaisa: number;
  incomingRentalPaisa: number;
}

export interface DueTelephonyConnectionBilling {
  id: string;
  tenantId: string;
  connectionId: string;
  agentPhoneNumber: string;
  monthlyRentalPaisa: number;
  billingAnchorDay: number | null;
  billingCycleCount: number;
  consecutiveUnpaidCycles: number;
  pausedAt: Date | null;
  suspendedForNonPaymentAt: Date | null;
  nextDueDate: Date | null;
  lastBilledAt: Date | null;
  tenant: {
    id: string;
    name: string;
    email: string;
    isActive: boolean;
  };
}

export interface ChargeConnectionCycleInput {
  billingId: string;
  now?: Date;
  createdBy?: string;
  requireActiveTenantPlan?: boolean;
}

export interface ChargeConnectionCycleResult {
  charged: boolean;
  reason?:
    | "NOT_FOUND"
    | "INACTIVE"
    | "ZERO_RENTAL"
    | "NOT_DUE"
    | "TENANT_OR_PLAN_INACTIVE"
    | "NO_ACTIVE_AGENT"
    | "DUNNING_SUSPENDED";
  billing: SarvamTelephonyConnectionBilling | null;
  transaction?: WalletTransaction;
  tenant?: {
    id: string;
    name: string;
    email: string;
  };
  billedAt?: Date;
  nextDueDate?: Date;
  isInitialCharge?: boolean;
  dunningSuspended?: boolean;
}

export interface ISarvamConnectionBillingRepository {
  findByTenantId(
    tenantId: string,
  ): Promise<SarvamTelephonyConnectionBilling[]>;

  findActiveByTenantId(
    tenantId: string,
  ): Promise<SarvamTelephonyConnectionBilling[]>;

  findByTenantIds(
    tenantIds: string[],
  ): Promise<SarvamTelephonyConnectionBilling[]>;

  findActiveByTenantIds(
    tenantIds: string[],
  ): Promise<SarvamTelephonyConnectionBilling[]>;

  /**
   * Checks whether any other ACTIVE SarvamAgent belonging to `tenantId`
   * already configures one of `pairs` with a different `monthlyRentalPaisa`.
   */
  findSharedConnectionConflicts?(
    tenantId: string,
    excludeAgentId: string | undefined,
    pairs: ActiveTenantConnectionInput[],
  ): Promise<SharedConnectionConflict[]>;

  /**
   * Reads all ACTIVE SarvamAgents (under active SarvamApiKeys) for `tenantId`
   * and returns the deduplicated set of (connectionId, agentPhoneNumber) pairs.
   * Picks max(monthlyRentalPaisa) and logs a warning if active agents disagree.
   */
  listActiveConnectionsForTenant(
    tenantId: string,
  ): Promise<ActiveTenantConnectionInput[]>;

  /**
   * Synchronizes billing rows for `tenantId`: deactivates rows not in
   * `activeConnections` (stamping pausedAt, without refunding), and upserts
   * active rows.
   */
  syncTenantConnections(
    tenantId: string,
    activeConnections: ActiveTenantConnectionInput[],
  ): Promise<SarvamTelephonyConnectionBilling[]>;

  /**
   * Finds all active, non-suspended, positive-rental billing rows whose
   * nextDueDate is null or <= now and whose tenant + plan are ACTIVE.
   */
  findDueBillings(now?: Date): Promise<DueTelephonyConnectionBilling[]>;

  /**
   * Atomically locks the billing row (FOR UPDATE), verifies eligibility &
   * dunning limit, debits the tenant's CASH wallet (allowOverdraft: true),
   * advances nextDueDate, and enqueues the receipt/dunning email inside the
   * same DB transaction.
   */
  chargeCycleAtomically(
    input: ChargeConnectionCycleInput,
  ): Promise<ChargeConnectionCycleResult>;
}
