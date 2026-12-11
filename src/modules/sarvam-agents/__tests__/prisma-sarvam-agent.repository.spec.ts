import { beforeEach, describe, expect, it, vi } from "vitest";
import prisma from "../../../shared/config/database/prisma";
import { PrismaSarvamAgentRepository } from "../infrastructure/repositories/prisma-sarvam-agent.repository";

vi.mock("../../../shared/config/database/prisma", () => ({
  default: {
    sarvamAgent: {
      findMany: vi.fn(),
      findFirst: vi.fn(),
    },
  },
}));

describe("PrismaSarvamAgentRepository - Tenant Isolation", () => {
  let repo: PrismaSarvamAgentRepository;
  const tenantId = "tenant-123";

  beforeEach(() => {
    vi.clearAllMocks();
    repo = new PrismaSarvamAgentRepository();
  });

  it("listAccessibleForTenant scopes strictly by apiKey.tenantId, active apiKey, ACTIVE status, and allowTenantVisible", async () => {
    vi.mocked(prisma.sarvamAgent.findMany).mockResolvedValue([]);

    await repo.listAccessibleForTenant(tenantId);

    expect(prisma.sarvamAgent.findMany).toHaveBeenCalledWith({
      where: {
        status: "ACTIVE",
        allowTenantVisible: true,
        apiKey: {
          tenantId,
          isActive: true,
        },
      },
      orderBy: { name: "asc" },
    });
  });

  it("findAccessibleForTenant scopes strictly by id, apiKey.tenantId, active apiKey, ACTIVE status, and allowTenantVisible", async () => {
    vi.mocked(prisma.sarvamAgent.findFirst).mockResolvedValue(null);

    await repo.findAccessibleForTenant("agent-456", tenantId);

    expect(prisma.sarvamAgent.findFirst).toHaveBeenCalledWith({
      where: {
        id: "agent-456",
        status: "ACTIVE",
        allowTenantVisible: true,
        apiKey: {
          tenantId,
          isActive: true,
        },
      },
      include: {
        goals: {
          orderBy: [{ sortOrder: "asc" }, { createdAt: "asc" }],
        },
      },
    });
  });
});
