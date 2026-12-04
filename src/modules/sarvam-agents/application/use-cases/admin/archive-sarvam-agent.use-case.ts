import type { ISarvamAgentRepository } from "../../interfaces/sarvam-agent-repository.interface";
import type { SarvamAgentMapper } from "../../mappers/sarvam-agent.mapper";
import type { SarvamAgentAdminResponseDTO } from "../../dto/sarvam-agent.dto";
import { SarvamAgentNotFoundError } from "../../../domain/errors/sarvam-agent.errors";
import type { Logger } from "../../../../../shared/logging/logger.interface";
import type { SyncTenantTelephonyConnectionsUseCase } from "../billing/sync-tenant-telephony-connections.use-case";

export class ArchiveSarvamAgentUseCase {
  constructor(
    private readonly repository: ISarvamAgentRepository,
    private readonly mapper: SarvamAgentMapper,
    private readonly logger?: Logger,
    private readonly syncTelephonyConnections?: SyncTenantTelephonyConnectionsUseCase,
  ) {}

  async execute(
    id: string,
    archivedBy?: string,
  ): Promise<SarvamAgentAdminResponseDTO> {
    const existing = await this.repository.findById(id);
    if (!existing) {
      throw new SarvamAgentNotFoundError(id);
    }

    const archived = await this.repository.archive(id);

    this.logger?.info("Archived Sarvam Agent", {
      action: "sarvam_agent.archived",
      agentId: id,
      archivedBy,
    });

    let billings;
    if (this.syncTelephonyConnections && archived.apiKey?.tenantId) {
      try {
        billings = await this.syncTelephonyConnections.execute({
          tenantId: archived.apiKey.tenantId,
          triggeredBy: archivedBy,
        });
      } catch (err) {
        this.logger?.error("Non-fatal telephony sync error after agent archive", err, {
          action: "sarvam_agent.archive_billing_sync_failed",
          agentId: id,
          tenantId: archived.apiKey.tenantId,
        });
      }
    }

    return this.mapper.toAdminDTO(archived, billings);
  }
}
