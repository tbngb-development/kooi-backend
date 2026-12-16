import { describe, it, expect, vi, beforeEach } from "vitest";
import type { ContactRepository } from "../application/interfaces/contact-repository.interface";
import { ListContactsUseCase } from "../application/use-cases/list-contacts.use-case";
import { GetContactTimelineUseCase } from "../application/use-cases/get-contact-timeline.use-case";
import { GetContactStatsUseCase } from "../application/use-cases/get-contact-stats.use-case";
import { CreateContactUseCase } from "../application/use-cases/create-contact.use-case";
import { ToggleContactDncUseCase } from "../application/use-cases/toggle-contact-dnc.use-case";
import { UpdateContactNameUseCase } from "../application/use-cases/update-contact-name.use-case";
import {
  ContactNotFoundError,
  InvalidContactPhoneError,
} from "../domain/errors/contact.errors";

describe("Contacts Use Cases", () => {
  const mockContactRepo: ContactRepository = {
    list: vi.fn(),
    findByIdWithTimeline: vi.fn(),
    getStats: vi.fn(),
    create: vi.fn(),
    updateDnc: vi.fn(),
    updateName: vi.fn(),
  };

  beforeEach(() => {
    vi.clearAllMocks();
  });

  describe("ListContactsUseCase", () => {
    it("delegates tenantId and filters to ContactRepository.list", async () => {
      const useCase = new ListContactsUseCase(mockContactRepo);
      const expected = {
        contacts: [],
        pagination: { total: 0, page: 1, limit: 20, pages: 0 },
      };
      vi.mocked(mockContactRepo.list).mockResolvedValueOnce(expected);

      const result = await useCase.execute({
        tenantId: "t-1",
        search: "Rahul",
        source: "CAMPAIGN",
        sortBy: "updatedAt",
        sortOrder: "desc",
        page: 2,
        limit: 10,
      });

      expect(result).toEqual(expected);
      expect(mockContactRepo.list).toHaveBeenCalledWith("t-1", {
        campaignId: undefined,
        source: "CAMPAIGN",
        status: undefined,
        search: "Rahul",
        dateFrom: undefined,
        dateTo: undefined,
        sortBy: "updatedAt",
        sortOrder: "desc",
        page: 2,
        limit: 10,
      });
    });
  });

  describe("GetContactTimelineUseCase", () => {
    it("defaults includeArchived=false, sortOrder=desc, page=1, and limit=10", async () => {
      const useCase = new GetContactTimelineUseCase(mockContactRepo);
      const drawer = {
        contact: {
          id: "c-1",
          tenantId: "t-1",
          phone: "+919876543210",
          name: "Rahul",
          doNotCall: false,
          dncReason: null,
          dncUpdatedAt: null,
          dncUpdatedBy: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          stats: {
            activeLeads: 2,
            totalCalls: 3,
            completedCalls: 2,
            goalPassedCalls: 1,
            doNotCall: false,
          },
        },
        timeline: [],
        timelinePagination: {
          total: 0,
          page: 1,
          limit: 10,
          pages: 0,
          hasMore: false,
        },
      };
      vi.mocked(mockContactRepo.findByIdWithTimeline).mockResolvedValueOnce(drawer);

      const result = await useCase.execute({
        tenantId: "t-1",
        contactId: "c-1",
      });

      expect(result).toEqual(drawer);
      expect(mockContactRepo.findByIdWithTimeline).toHaveBeenCalledWith(
        "t-1",
        "c-1",
        {
          includeArchived: false,
          source: undefined,
          sortOrder: "desc",
          page: 1,
          limit: 10,
        },
      );
    });

    it("forwards explicit page and limit options", async () => {
      const useCase = new GetContactTimelineUseCase(mockContactRepo);
      const drawer = {
        contact: {
          id: "c-1",
          tenantId: "t-1",
          phone: "+919876543210",
          name: "Rahul",
          doNotCall: false,
          dncReason: null,
          dncUpdatedAt: null,
          dncUpdatedBy: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          stats: {
            activeLeads: 15,
            totalCalls: 0,
            completedCalls: 0,
            goalPassedCalls: 0,
            doNotCall: false,
          },
        },
        timeline: [],
        timelinePagination: {
          total: 15,
          page: 2,
          limit: 5,
          pages: 3,
          hasMore: true,
        },
      };
      vi.mocked(mockContactRepo.findByIdWithTimeline).mockResolvedValueOnce(drawer);

      await useCase.execute({
        tenantId: "t-1",
        contactId: "c-1",
        page: 2,
        limit: 5,
      });

      expect(mockContactRepo.findByIdWithTimeline).toHaveBeenCalledWith(
        "t-1",
        "c-1",
        {
          includeArchived: false,
          source: undefined,
          sortOrder: "desc",
          page: 2,
          limit: 5,
        },
      );
    });

    it("throws ContactNotFoundError when contact does not exist", async () => {
      const useCase = new GetContactTimelineUseCase(mockContactRepo);
      vi.mocked(mockContactRepo.findByIdWithTimeline).mockResolvedValueOnce(null);

      await expect(
        useCase.execute({
          tenantId: "t-1",
          contactId: "missing-id",
        }),
      ).rejects.toThrow(ContactNotFoundError);
    });
  });

  describe("GetContactStatsUseCase", () => {
    it("delegates tenantId and campaignId to ContactRepository.getStats", async () => {
      const useCase = new GetContactStatsUseCase(mockContactRepo);
      const stats = {
        totalContacts: 10,
        contactsWithActiveLeads: 8,
        contactsWithCalls: 6,
        doNotCallContacts: 1,
      };
      vi.mocked(mockContactRepo.getStats).mockResolvedValueOnce(stats);

      const result = await useCase.execute({
        tenantId: "t-1",
        campaignId: "camp-1",
      });

      expect(result).toEqual(stats);
      expect(mockContactRepo.getStats).toHaveBeenCalledWith("t-1", "camp-1");
    });
  });

  describe("CreateContactUseCase", () => {
    it("normalizes Indian phone number, trims name, and creates contact", async () => {
      const useCase = new CreateContactUseCase(mockContactRepo);
      const created = {
        id: "c-1",
        tenantId: "t-1",
        phone: "+919876543210",
        name: "Asha",
        doNotCall: false,
        dncReason: null,
        dncUpdatedAt: null,
        dncUpdatedBy: null,
        createdAt: new Date(),
        updatedAt: new Date(),
        activeLeadsCount: 0,
        campaignsCount: 0,
        totalCallsCount: 0,
        lastCallAt: null,
        latestLead: null,
      };
      vi.mocked(mockContactRepo.create).mockResolvedValueOnce(created);

      const result = await useCase.execute({
        tenantId: "t-1",
        phone: "9876543210",
        name: "  Asha  ",
        doNotCall: false,
        createdByUserId: "u-1",
      });

      expect(result).toEqual(created);
      expect(mockContactRepo.create).toHaveBeenCalledWith({
        tenantId: "t-1",
        phone: "+919876543210",
        name: "Asha",
        doNotCall: false,
        dncReason: null,
        dncUpdatedAt: null,
        dncUpdatedBy: null,
      });
    });

    it("throws InvalidContactPhoneError for invalid E.164 input", async () => {
      const useCase = new CreateContactUseCase(mockContactRepo);

      await expect(
        useCase.execute({
          tenantId: "t-1",
          phone: "abc123",
        }),
      ).rejects.toThrow(InvalidContactPhoneError);
      expect(mockContactRepo.create).not.toHaveBeenCalled();
    });
  });

  describe("ToggleContactDncUseCase", () => {
    it("updates contact DNC with default reason when omitted", async () => {
      const useCase = new ToggleContactDncUseCase(mockContactRepo);
      const updatedDrawer = {
        contact: {
          id: "c-1",
          tenantId: "t-1",
          phone: "+919876543210",
          name: null,
          doNotCall: true,
          dncReason: "Marked Do Not Call from Contacts drawer",
          dncUpdatedAt: new Date(),
          dncUpdatedBy: "u-1",
          createdAt: new Date(),
          updatedAt: new Date(),
          stats: {
            activeLeads: 1,
            totalCalls: 0,
            completedCalls: 0,
            goalPassedCalls: 0,
            doNotCall: true,
          },
        },
        timeline: [],
        timelinePagination: {
          total: 0,
          page: 1,
          limit: 10,
          pages: 0,
          hasMore: false,
        },
      };
      vi.mocked(mockContactRepo.updateDnc).mockResolvedValueOnce(updatedDrawer);

      const result = await useCase.execute({
        tenantId: "t-1",
        contactId: "c-1",
        doNotCall: true,
        updatedByUserId: "u-1",
      });

      expect(result).toEqual(updatedDrawer);
      expect(mockContactRepo.updateDnc).toHaveBeenCalledWith("t-1", "c-1", {
        doNotCall: true,
        reason: "Marked Do Not Call from Contacts drawer",
        updatedByUserId: "u-1",
      });
    });

    it("throws ContactNotFoundError when contact is missing", async () => {
      const useCase = new ToggleContactDncUseCase(mockContactRepo);
      vi.mocked(mockContactRepo.updateDnc).mockResolvedValueOnce(null);

      await expect(
        useCase.execute({
          tenantId: "t-1",
          contactId: "missing",
          doNotCall: true,
          updatedByUserId: "u-1",
        }),
      ).rejects.toThrow(ContactNotFoundError);
    });
  });

  describe("UpdateContactNameUseCase", () => {
    it("trims name and converts whitespace-only name to null", async () => {
      const useCase = new UpdateContactNameUseCase(mockContactRepo);
      const updatedDrawer = {
        contact: {
          id: "c-1",
          tenantId: "t-1",
          phone: "+919876543210",
          name: null,
          doNotCall: false,
          dncReason: null,
          dncUpdatedAt: null,
          dncUpdatedBy: null,
          createdAt: new Date(),
          updatedAt: new Date(),
          stats: {
            activeLeads: 1,
            totalCalls: 0,
            completedCalls: 0,
            goalPassedCalls: 0,
            doNotCall: false,
          },
        },
        timeline: [],
        timelinePagination: {
          total: 0,
          page: 1,
          limit: 10,
          pages: 0,
          hasMore: false,
        },
      };
      vi.mocked(mockContactRepo.updateName).mockResolvedValueOnce(updatedDrawer);

      const result = await useCase.execute({
        tenantId: "t-1",
        contactId: "c-1",
        name: "   ",
      });

      expect(result).toEqual(updatedDrawer);
      expect(mockContactRepo.updateName).toHaveBeenCalledWith("t-1", "c-1", null);
    });

    it("throws ContactNotFoundError when contact is missing", async () => {
      const useCase = new UpdateContactNameUseCase(mockContactRepo);
      vi.mocked(mockContactRepo.updateName).mockResolvedValueOnce(null);

      await expect(
        useCase.execute({
          tenantId: "t-1",
          contactId: "missing",
          name: "Priya",
        }),
      ).rejects.toThrow(ContactNotFoundError);
    });
  });
});
