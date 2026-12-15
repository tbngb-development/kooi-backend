import { describe, it, expect, vi, beforeEach } from "vitest";
import type { Request, Response } from "express";
import type { ListContactsUseCase } from "../application/use-cases/list-contacts.use-case";
import type { GetContactTimelineUseCase } from "../application/use-cases/get-contact-timeline.use-case";
import type { GetContactStatsUseCase } from "../application/use-cases/get-contact-stats.use-case";
import type { CreateContactUseCase } from "../application/use-cases/create-contact.use-case";
import type { ToggleContactDncUseCase } from "../application/use-cases/toggle-contact-dnc.use-case";
import type { UpdateContactNameUseCase } from "../application/use-cases/update-contact-name.use-case";
import { TenantContactsController } from "../presentation/tenant-contact.controller";
import { AdminContactsController } from "../presentation/admin-contacts.controller";
import { TenantBadRequestError } from "../../tenants/domain/tenant.errors";
import prisma from "../../../shared/config/database/prisma";

vi.mock("../../../shared/config/database/prisma", () => ({
  default: {
    contact: {
      findUnique: vi.fn(),
    },
  },
}));

describe("Contacts Controllers", () => {
  const mockListContacts = { execute: vi.fn() };
  const mockGetTimeline = { execute: vi.fn() };
  const mockGetStats = { execute: vi.fn() };
  const mockCreateContact = { execute: vi.fn() };
  const mockToggleDnc = { execute: vi.fn() };
  const mockUpdateName = { execute: vi.fn() };

  const mockRes = {
    status: vi.fn().mockReturnThis(),
    json: vi.fn().mockReturnThis(),
  } as unknown as Response;

  const mockNext = vi.fn();

  const tenantUuid = "11111111-1111-4111-8111-111111111111";
  const userUuid = "44444444-4444-4444-8444-444444444444";
  const contactUuid = "22222222-2222-4222-8222-222222222222";
  const campaignUuid = "33333333-3333-4333-8333-333333333333";

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("TenantContactsController", () => {
    let controller: TenantContactsController;

    beforeEach(() => {
      controller = new TenantContactsController(
        mockListContacts as unknown as ListContactsUseCase,
        mockGetTimeline as unknown as GetContactTimelineUseCase,
        mockGetStats as unknown as GetContactStatsUseCase,
        mockCreateContact as unknown as CreateContactUseCase,
        mockToggleDnc as unknown as ToggleContactDncUseCase,
        mockUpdateName as unknown as UpdateContactNameUseCase,
      );
    });

    it("list passes tenantId from auth context and parsed query", async () => {
      mockListContacts.execute.mockResolvedValueOnce({
        contacts: [],
        pagination: { total: 0, page: 1, limit: 20, pages: 0 },
      });

      const req = {
        user: { tenantId: tenantUuid, userId: userUuid },
        query: { search: "98765", page: "1", limit: "20" },
      } as unknown as Request;

      await controller.list(req, mockRes, mockNext);

      expect(mockListContacts.execute).toHaveBeenCalledWith({
        tenantId: tenantUuid,
        search: "98765",
        page: 1,
        limit: 20,
      });
      expect(mockRes.status).toHaveBeenCalledWith(200);
    });

    it("create creates contact with 201 status", async () => {
      mockCreateContact.execute.mockResolvedValueOnce({
        id: contactUuid,
        phone: "+919876543210",
      });

      const req = {
        user: { tenantId: tenantUuid, userId: userUuid },
        body: { phone: "9876543210", name: "Asha", doNotCall: false },
      } as unknown as Request;

      await controller.create(req, mockRes, mockNext);

      expect(mockCreateContact.execute).toHaveBeenCalledWith({
        tenantId: tenantUuid,
        phone: "9876543210",
        name: "Asha",
        doNotCall: false,
        createdByUserId: userUuid,
      });
      expect(mockRes.status).toHaveBeenCalledWith(201);
    });

    it("toggleDnc toggles DNC flag on contact", async () => {
      mockToggleDnc.execute.mockResolvedValueOnce({
        contact: { id: contactUuid, doNotCall: true },
        timeline: [],
      });

      const req = {
        user: { tenantId: tenantUuid, userId: userUuid },
        params: { id: contactUuid },
        body: { doNotCall: true, reason: "Opted out" },
      } as unknown as Request;

      await controller.toggleDnc(req, mockRes, mockNext);

      expect(mockToggleDnc.execute).toHaveBeenCalledWith({
        tenantId: tenantUuid,
        contactId: contactUuid,
        doNotCall: true,
        reason: "Opted out",
        updatedByUserId: userUuid,
      });
      expect(mockRes.status).toHaveBeenCalledWith(200);
    });

    it("stats passes tenantId and optional campaignId", async () => {
      mockGetStats.execute.mockResolvedValueOnce({
        totalContacts: 5,
        contactsWithActiveLeads: 4,
        contactsWithCalls: 3,
        doNotCallContacts: 0,
      });

      const req = {
        user: { tenantId: tenantUuid, userId: userUuid },
        query: { campaignId: campaignUuid },
      } as unknown as Request;

      await controller.stats(req, mockRes, mockNext);

      expect(mockGetStats.execute).toHaveBeenCalledWith({
        tenantId: tenantUuid,
        campaignId: campaignUuid,
      });
      expect(mockRes.status).toHaveBeenCalledWith(200);
    });
  });

  describe("AdminContactsController", () => {
    let controller: AdminContactsController;

    beforeEach(() => {
      controller = new AdminContactsController(
        mockListContacts as unknown as ListContactsUseCase,
        mockGetTimeline as unknown as GetContactTimelineUseCase,
        mockGetStats as unknown as GetContactStatsUseCase,
        mockCreateContact as unknown as CreateContactUseCase,
        mockToggleDnc as unknown as ToggleContactDncUseCase,
        mockUpdateName as unknown as UpdateContactNameUseCase,
      );
    });

    it("create creates contact for target tenantId with 201 status", async () => {
      mockCreateContact.execute.mockResolvedValueOnce({
        id: contactUuid,
      });

      const req = {
        user: { userId: userUuid },
        body: {
          tenantId: tenantUuid,
          phone: "+919876543210",
          name: "Asha",
          doNotCall: true,
        },
      } as unknown as Request;

      await controller.create(req, mockRes, mockNext);

      expect(mockCreateContact.execute).toHaveBeenCalledWith({
        tenantId: tenantUuid,
        phone: "+919876543210",
        name: "Asha",
        doNotCall: true,
        createdByUserId: userUuid,
      });
      expect(mockRes.status).toHaveBeenCalledWith(201);
    });

    it("get resolves tenantId from prisma.contact when tenantId query is omitted", async () => {
      vi.mocked(prisma.contact.findUnique).mockResolvedValueOnce({
        tenantId: tenantUuid,
      } as never);
      mockGetTimeline.execute.mockResolvedValueOnce({
        contact: { id: contactUuid },
        timeline: [],
        timelinePagination: {
          total: 0,
          page: 1,
          limit: 10,
          pages: 0,
          hasMore: false,
        },
      });

      const req = {
        params: { id: contactUuid },
        query: { page: "2", limit: "10" },
      } as unknown as Request;

      await controller.get(req, mockRes, mockNext);

      expect(mockGetTimeline.execute).toHaveBeenCalledWith({
        tenantId: tenantUuid,
        contactId: contactUuid,
        includeArchived: false,
        source: undefined,
        sortOrder: undefined,
        page: 2,
        limit: 10,
      });
    });

    it("toggleDnc calls next with TenantBadRequestError when contact tenant cannot be resolved", async () => {
      vi.mocked(prisma.contact.findUnique).mockResolvedValueOnce(null);

      const req = {
        params: { id: contactUuid },
        query: {},
        body: { doNotCall: true },
      } as unknown as Request;

      await controller.toggleDnc(req, mockRes, mockNext);

      expect(mockNext).toHaveBeenCalledWith(expect.any(TenantBadRequestError));
    });

    it("updateName resolves tenantId and updates contact name", async () => {
      vi.mocked(prisma.contact.findUnique).mockResolvedValueOnce({
        tenantId: tenantUuid,
      } as never);
      mockUpdateName.execute.mockResolvedValueOnce({
        contact: { id: contactUuid, name: "Priya" },
        timeline: [],
      });

      const req = {
        params: { id: contactUuid },
        query: {},
        body: { name: "Priya" },
      } as unknown as Request;

      await controller.updateName(req, mockRes, mockNext);

      expect(mockUpdateName.execute).toHaveBeenCalledWith({
        tenantId: tenantUuid,
        contactId: contactUuid,
        name: "Priya",
      });
      expect(mockRes.status).toHaveBeenCalledWith(200);
    });
  });
});
