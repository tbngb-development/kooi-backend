import { describe, it, expect } from "vitest";
import {
  sarvamAgentGoalSchema,
  createSarvamAgentSchema,
  updateSarvamAgentSchema,
} from "../presentation/admin/admin-sarvam-agent.schema";
import { SarvamAgentMapper } from "../application/mappers/sarvam-agent.mapper";

describe("SarvamAgentGoal sortOrder", () => {
  describe("Zod schema validation", () => {
    it("defaults sortOrder to 0 when omitted", () => {
      const parsed = sarvamAgentGoalSchema.parse({
        outputVariableName: "lead_status",
        expectedValue: "interested",
        displayName: "Interested",
      });

      expect(parsed.sortOrder).toBe(0);
    });

    it("accepts non-negative integer sortOrder values", () => {
      const parsed = sarvamAgentGoalSchema.parse({
        outputVariableName: "lead_status",
        expectedValue: "interested",
        displayName: "Interested",
        sortOrder: 3,
      });

      expect(parsed.sortOrder).toBe(3);
    });

    it("rejects negative or non-integer sortOrder values", () => {
      expect(() =>
        sarvamAgentGoalSchema.parse({
          outputVariableName: "lead_status",
          expectedValue: "interested",
          displayName: "Interested",
          sortOrder: -1,
        }),
      ).toThrow();

      expect(() =>
        sarvamAgentGoalSchema.parse({
          outputVariableName: "lead_status",
          expectedValue: "interested",
          displayName: "Interested",
          sortOrder: 1.5,
        }),
      ).toThrow();
    });

    it("allows duplicate sortOrder values on the same agent", () => {
      const basePayload = {
        name: "Test Agent",
        apiKeyId: "11111111-1111-4111-8111-111111111111",
        appId: "app-1",
        connectionConfigs: [{ connection_id: "conn-1", agent_phone_number: "+919876543210" }],
        outputVariables: [
          {
            name: "status",
            description: "Call status",
            type: "enum",
            options: ["interested", "callback"],
          },
        ],
        goals: [
          {
            outputVariableName: "status",
            expectedValue: "interested",
            displayName: "Interested",
            sortOrder: 0,
          },
          {
            outputVariableName: "status",
            expectedValue: "callback",
            displayName: "Callback",
            sortOrder: 0,
          },
        ],
      };

      const created = createSarvamAgentSchema.parse(basePayload);
      expect(created.goals).toHaveLength(2);
      expect(created.goals[0].sortOrder).toBe(0);
      expect(created.goals[1].sortOrder).toBe(0);

      const updated = updateSarvamAgentSchema.parse({ goals: basePayload.goals });
      expect(updated.goals).toHaveLength(2);
    });
  });

  describe("SarvamAgentMapper goal sorting", () => {
    const mapper = new SarvamAgentMapper();
    const now = new Date("2026-12-01T00:00:00.000Z");

    const baseAgent = {
      id: "agent-1",
      name: "Agent One",
      apiKeyId: "key-1",
      appId: "app-1",
      appVersion: 1,
      attemptsPerSecond: null,
      gender: null,
      type: "OUTBOUND" as const,
      audioUrl: null,
      audioRecordings: [],
      agentVariables: [],
      welcomeMessage: { defaultMessage: "Hi" },
      outputVariables: [],
      connectionConfigs: [{ connection_id: "conn-1" }],
      retryConfig: { max_retries: 0 },
      allowedSchedule: null,
      allowTenantVisible: true,
      status: "ACTIVE" as const,
      createdBy: "admin-1",
      createdAt: now,
      updatedAt: now,
      apiKey: {
        id: "key-1",
        tenantId: "tenant-1",
        apiKeyEncrypted: "enc",
        workspaceId: "ws-1",
        organizationId: "org-1",
        isActive: true,
        createdBy: "admin-1",
        updatedBy: null,
        createdAt: now,
        updatedAt: now,
        tenant: {
          id: "tenant-1",
          name: "Tenant",
          email: "t@example.com",
          isActive: true,
        },
      },
      goals: [
        {
          id: "g3",
          agentId: "agent-1",
          outputVariableName: "v",
          expectedValue: "c",
          displayName: "Third",
          sortOrder: 20,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "g1",
          agentId: "agent-1",
          outputVariableName: "v",
          expectedValue: "a",
          displayName: "First",
          sortOrder: 5,
          createdAt: now,
          updatedAt: now,
        },
        {
          id: "g2",
          agentId: "agent-1",
          outputVariableName: "v",
          expectedValue: "b",
          displayName: "Second",
          sortOrder: 5,
          createdAt: now,
          updatedAt: now,
        },
      ],
    };

    it("toAdminDTO returns goals sorted by sortOrder ascending with stable tie-breaking", () => {
      const dto = mapper.toAdminDTO(baseAgent as any);
      expect(dto.goals.map((g) => g.id)).toEqual(["g1", "g2", "g3"]);
      expect(dto.goals.map((g) => g.sortOrder)).toEqual([5, 5, 20]);
    });

    it("toTenantDetailDTO returns goals sorted by sortOrder ascending", () => {
      const dto = mapper.toTenantDetailDTO(baseAgent as any, null);
      expect(dto.goals.map((g) => g.id)).toEqual(["g1", "g2", "g3"]);
      expect(dto.goals.map((g) => g.sortOrder)).toEqual([5, 5, 20]);
    });
  });
});
