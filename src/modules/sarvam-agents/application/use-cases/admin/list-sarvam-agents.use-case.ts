import type { SarvamTelephonyConnectionBilling } from "@prisma/client";
import type { ISarvamAgentRepository } from "../../interfaces/sarvam-agent-repository.interface";
import type { ISarvamConnectionBillingRepository } from "../../interfaces/sarvam-connection-billing-repository.interface";
import type { SarvamAgentMapper } from "../../mappers/sarvam-agent.mapper";
import type {
  ListSarvamAgentsQueryDTO,
  SarvamAgentListResponseDTO,
} from "../../dto/sarvam-agent.dto";

export class ListSarvamAgentsUseCase {
  constructor(
    private readonly repository: ISarvamAgentRepository,
    private readonly mapper: SarvamAgentMapper,
    private readonly billingRepo?: ISarvamConnectionBillingRepository,
  ) {}

  async execute(
    query: ListSarvamAgentsQueryDTO,
  ): Promise<SarvamAgentListResponseDTO> {
    const page = Math.max(1, Number(query.page) || 1);
    const limit = Math.max(1, Math.min(100, Number(query.limit) || 10));

    const { items, total } = await this.repository.list({
      page,
      limit,
      search: query.search?.trim(),
      apiKeyId: query.apiKeyId?.trim(),
      status: query.status,
      tenantId: query.tenantId?.trim(),
    });

    const billingsByTenant = new Map<
      string,
      SarvamTelephonyConnectionBilling[]
    >();
    if (this.billingRepo && items.length > 0) {
      const tenantIds = Array.from(
        new Set(
          items
            .map((a) => a.apiKey?.tenantId)
            .filter((tid): tid is string => Boolean(tid)),
        ),
      );
      const allBillings = await this.billingRepo.findActiveByTenantIds(tenantIds);
      for (const b of allBillings) {
        const list = billingsByTenant.get(b.tenantId) ?? [];
        list.push(b);
        billingsByTenant.set(b.tenantId, list);
      }
    }

    const totalPages = Math.ceil(total / limit);

    return {
      items: items.map((agent) =>
        this.mapper.toAdminDTO(
          agent,
          agent.apiKey?.tenantId
            ? billingsByTenant.get(agent.apiKey.tenantId)
            : undefined,
        ),
      ),
      pagination: {
        page,
        limit,
        total,
        totalPages,
      },
    };
  }
}

