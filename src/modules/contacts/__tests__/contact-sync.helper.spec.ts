import { describe, it, expect, vi, beforeEach } from "vitest";
import type { PrismaSyncClient } from "../infrastructure/contact-sync.helper";
import {
  cleanContactName,
  normalizeContactPhone,
  prepareContactSyncEntries,
  upsertContactForLead,
  upsertContactsForLeads,
} from "../infrastructure/contact-sync.helper";

describe("contact-sync.helper", () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("cleanContactName", () => {
    it("trims whitespace and converts empty strings to null", () => {
      expect(cleanContactName("  Rahul Sharma  ")).toBe("Rahul Sharma");
      expect(cleanContactName("   ")).toBeNull();
      expect(cleanContactName("")).toBeNull();
      expect(cleanContactName(null)).toBeNull();
      expect(cleanContactName(undefined)).toBeNull();
    });
  });

  describe("normalizeContactPhone", () => {
    it("normalizes Indian 10-digit numbers to E.164", () => {
      expect(normalizeContactPhone("9876543210")).toBe("+919876543210");
      expect(normalizeContactPhone(" +91 98765-43210 ")).toBe("+919876543210");
      expect(normalizeContactPhone("")).toBe("");
    });
  });

  describe("prepareContactSyncEntries", () => {
    it("deduplicates by (tenantId, normalizedPhone) and keeps latest non-null name", () => {
      const entries = prepareContactSyncEntries([
        { tenantId: "t-1", phone: "9876543210", name: "First Name" },
        { tenantId: "t-1", phone: "+919876543210", name: "  " },
        { tenantId: "t-1", phone: "+919876543210", name: "Latest Name" },
        { tenantId: "t-1", phone: "+919876543210", name: null },
        { tenantId: "t-2", phone: "+919876543210", name: "Tenant Two" },
      ]);

      expect(entries).toEqual([
        { tenantId: "t-1", phone: "+919876543210", name: "Latest Name" },
        { tenantId: "t-2", phone: "+919876543210", name: "Tenant Two" },
      ]);
    });

    it("skips entries with missing tenantId or empty phone", () => {
      const entries = prepareContactSyncEntries([
        { tenantId: "", phone: "9876543210", name: "No Tenant" },
        { tenantId: "t-1", phone: "   ", name: "No Phone" },
      ]);

      expect(entries).toEqual([]);
    });
  });

  describe("upsertContactsForLeads", () => {
    it("returns empty map without querying when input is empty", async () => {
      const mockClient = { $queryRaw: vi.fn() } as unknown as PrismaSyncClient;
      const result = await upsertContactsForLeads(mockClient, []);

      expect(result.size).toBe(0);
      expect(mockClient.$queryRaw).not.toHaveBeenCalled();
    });

    it("maps returned contact ids by tenantId:phone", async () => {
      const mockClient = {
        $queryRaw: vi.fn().mockResolvedValueOnce([
          { id: "c-1", tenantId: "t-1", phone: "+919876543210" },
        ]),
      } as unknown as PrismaSyncClient;

      const map = await upsertContactsForLeads(mockClient, [
        { tenantId: "t-1", phone: "9876543210", name: "Alice" },
      ]);

      expect(mockClient.$queryRaw).toHaveBeenCalledTimes(1);
      expect(map.get("t-1:+919876543210")).toBe("c-1");
    });

    it("upsertContactForLead returns contact id for single lead", async () => {
      const mockClient = {
        $queryRaw: vi.fn().mockResolvedValueOnce([
          { id: "c-2", tenantId: "t-1", phone: "+919999999999" },
        ]),
      } as unknown as PrismaSyncClient;

      const id = await upsertContactForLead(mockClient, {
        tenantId: "t-1",
        phone: "+919999999999",
        name: null,
      });

      expect(id).toBe("c-2");
    });

    it("upsertContactForLead returns null for blank phone", async () => {
      const mockClient = { $queryRaw: vi.fn() } as unknown as PrismaSyncClient;
      const result = await upsertContactForLead(mockClient, {
        tenantId: "t-1",
        phone: "   ",
        name: "Test",
      });

      expect(result).toBeNull();
      expect(mockClient.$queryRaw).not.toHaveBeenCalled();
    });
  });
});
