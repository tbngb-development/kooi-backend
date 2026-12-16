import { Prisma, type LeadSource, type LeadStatus } from "@prisma/client";
import prisma from "../../../../shared/config/database/prisma";
import { ContactAlreadyExistsError } from "../../domain/errors/contact.errors";
import type {
  ContactCardItem,
  ContactDrawerResult,
  ContactLatestLeadSummary,
  ContactRepository,
  ContactStatsResult,
  ContactTimelineOptions,
  CreateContactRecordData,
  ListContactsFilters,
  PaginatedContactsResult,
  UpdateContactDncData,
} from "../../application/interfaces/contact-repository.interface";

function parseCommaList<T extends string>(value?: string): T[] {
  if (!value) return [];
  return value
    .split(",")
    .map((v) => v.trim() as T)
    .filter(Boolean);
}

export class PrismaContactRepository implements ContactRepository {
  async list(
    tenantId: string,
    filters: ListContactsFilters,
  ): Promise<PaginatedContactsResult> {
    const {
      campaignId,
      source,
      status,
      search,
      dateFrom,
      dateTo,
      sortBy = "updatedAt",
      sortOrder = "desc",
      page = 1,
      limit = 20,
    } = filters;

    const pageNum = Math.max(1, page);
    const limitNum = Math.min(100, Math.max(1, limit));
    const skip = (pageNum - 1) * limitNum;

    const sources = parseCommaList<LeadSource>(source);
    const statuses = parseCommaList<LeadStatus>(status);

    const where: Prisma.ContactWhereInput = {
      tenantId,
    };

    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { phone: { contains: search } },
      ];
    }

    if (dateFrom || dateTo) {
      where.updatedAt = {
        ...(dateFrom && { gte: new Date(dateFrom) }),
        ...(dateTo && { lte: new Date(dateTo) }),
      };
    }

    if (campaignId || sources.length > 0 || statuses.length > 0) {
      const leadSomeWhere: Prisma.LeadWhereInput = {
        isDeleted: false,
        ...(campaignId && { campaignId }),
        ...(sources.length > 0 && {
          source: sources.length > 1 ? { in: sources } : sources[0],
        }),
        ...(statuses.length > 0 && {
          status: statuses.length > 1 ? { in: statuses } : statuses[0],
        }),
      };

      where.leads = { some: leadSomeWhere };
    }

    const orderDir: Prisma.SortOrder = sortOrder === "asc" ? "asc" : "desc";
    let orderBy: Prisma.ContactOrderByWithRelationInput;
    switch (sortBy) {
      case "createdAt":
        orderBy = { createdAt: orderDir };
        break;
      case "name":
        orderBy = { name: orderDir };
        break;
      case "leadsCount":
        orderBy = { leads: { _count: orderDir } };
        break;
      case "updatedAt":
      default:
        orderBy = { updatedAt: orderDir };
        break;
    }

    const [contacts, total] = await Promise.all([
      prisma.contact.findMany({
        where,
        skip,
        take: limitNum,
        orderBy,
      }),
      prisma.contact.count({ where }),
    ]);

    if (contacts.length === 0) {
      return {
        contacts: [],
        pagination: {
          total,
          page: pageNum,
          limit: limitNum,
          pages: Math.ceil(total / limitNum),
        },
      };
    }

    const contactIds = contacts.map((c) => c.id);

    const leads = await prisma.lead.findMany({
      where: {
        tenantId,
        contactId: { in: contactIds },
        isDeleted: false,
      },
      orderBy: { createdAt: "desc" },
      select: {
        id: true,
        contactId: true,
        status: true,
        source: true,
        type: true,
        campaignId: true,
        createdAt: true,
        campaign: {
          select: { name: true },
        },
        _count: {
          select: {
            calls: { where: { isDeleted: false } },
          },
        },
        calls: {
          where: { isDeleted: false },
          orderBy: { createdAt: "desc" },
          take: 1,
          select: { createdAt: true },
        },
      },
    });

    interface ContactAggregate {
      activeLeadsCount: number;
      campaigns: Set<string>;
      totalCallsCount: number;
      lastCallAt: Date | null;
      latestLead: ContactLatestLeadSummary | null;
    }

    const aggMap = new Map<string, ContactAggregate>();
    for (const id of contactIds) {
      aggMap.set(id, {
        activeLeadsCount: 0,
        campaigns: new Set<string>(),
        totalCallsCount: 0,
        lastCallAt: null,
        latestLead: null,
      });
    }

    for (const lead of leads) {
      if (!lead.contactId) continue;
      const agg = aggMap.get(lead.contactId);
      if (!agg) continue;

      agg.activeLeadsCount += 1;
      if (lead.campaignId) {
        agg.campaigns.add(lead.campaignId);
      }

      agg.totalCallsCount += lead._count.calls;
      const latestLeadCallAt = lead.calls[0]?.createdAt ?? null;
      if (
        latestLeadCallAt &&
        (!agg.lastCallAt || latestLeadCallAt > agg.lastCallAt)
      ) {
        agg.lastCallAt = latestLeadCallAt;
      }

      if (!agg.latestLead) {
        agg.latestLead = {
          id: lead.id,
          status: lead.status,
          source: lead.source,
          type: lead.type,
          campaignId: lead.campaignId,
          campaignName: lead.campaign?.name ?? null,
          createdAt: lead.createdAt,
        };
      }
    }

    const items: ContactCardItem[] = contacts.map((c) => {
      const agg = aggMap.get(c.id) ?? {
        activeLeadsCount: 0,
        campaigns: new Set<string>(),
        totalCallsCount: 0,
        lastCallAt: null,
        latestLead: null,
      };
      return {
        id: c.id,
        tenantId: c.tenantId,
        phone: c.phone,
        name: c.name,
        doNotCall: c.doNotCall,
        dncReason: c.dncReason,
        dncUpdatedAt: c.dncUpdatedAt,
        dncUpdatedBy: c.dncUpdatedBy,
        createdAt: c.createdAt,
        updatedAt: c.updatedAt,
        activeLeadsCount: agg.activeLeadsCount,
        campaignsCount: agg.campaigns.size,
        totalCallsCount: agg.totalCallsCount,
        lastCallAt: agg.lastCallAt,
        latestLead: agg.latestLead,
      };
    });

    return {
      contacts: items,
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        pages: Math.ceil(total / limitNum),
      },
    };
  }

  async findByIdWithTimeline(
    tenantId: string,
    contactId: string,
    options: ContactTimelineOptions = {},
  ): Promise<ContactDrawerResult | null> {
    const {
      includeArchived = false,
      source,
      sortOrder = "desc",
      page = 1,
      limit = 10,
    } = options;

    const contact = await prisma.contact.findFirst({
      where: { id: contactId, tenantId },
    });

    if (!contact) return null;

    const sources = parseCommaList<LeadSource>(source);
    const leadOrderDir: Prisma.SortOrder = sortOrder === "asc" ? "asc" : "desc";
    const pageNum = Math.max(1, page);
    const limitNum = Math.min(50, Math.max(1, limit));

    const timelineWhere: Prisma.LeadWhereInput = {
      contactId,
      tenantId,
      ...(!includeArchived && { isDeleted: false }),
      ...(sources.length > 0 && {
        source: sources.length > 1 ? { in: sources } : sources[0],
      }),
    };

    const [
      activeLeads,
      totalCalls,
      completedCalls,
      goalPassedCalls,
      totalTimelineLeads,
      timelineLeads,
    ] = await Promise.all([
      prisma.lead.count({
        where: { contactId, tenantId, isDeleted: false },
      }),
      prisma.call.count({
        where: {
          tenantId,
          isDeleted: false,
          lead: { contactId, isDeleted: false },
        },
      }),
      prisma.call.count({
        where: {
          tenantId,
          isDeleted: false,
          status: "COMPLETED",
          lead: { contactId, isDeleted: false },
        },
      }),
      prisma.call.count({
        where: {
          tenantId,
          isDeleted: false,
          goalPassed: true,
          lead: { contactId, isDeleted: false },
        },
      }),
      prisma.lead.count({
        where: timelineWhere,
      }),
      prisma.lead.findMany({
        where: timelineWhere,
        orderBy: [{ createdAt: leadOrderDir }, { id: leadOrderDir }],
        skip: (pageNum - 1) * limitNum,
        take: limitNum,
        select: {
          id: true,
          name: true,
          phone: true,
          status: true,
          stoppedReason: true,
          type: true,
          source: true,
          isDeleted: true,
          deletedAt: true,
          createdAt: true,
          updatedAt: true,
          campaign: {
            select: {
              id: true,
              name: true,
              status: true,
            },
          },
          batch: {
            select: {
              id: true,
              name: true,
              fileName: true,
              status: true,
              createdAt: true,
            },
          },
          assistant: {
            select: {
              id: true,
              name: true,
            },
          },
          calls: {
            where: includeArchived ? undefined : { isDeleted: false },
            orderBy: { createdAt: leadOrderDir },
            select: {
              id: true,
              provider: true,
              type: true,
              source: true,
              status: true,
              duration: true,
              billableSeconds: true,
              goalPassed: true,
              summary: true,
              recording: true,
              startedAt: true,
              endedAt: true,
              createdAt: true,
            },
          },
        },
      }),
    ]);

    return {
      contact: {
        id: contact.id,
        tenantId: contact.tenantId,
        phone: contact.phone,
        name: contact.name,
        doNotCall: contact.doNotCall,
        dncReason: contact.dncReason,
        dncUpdatedAt: contact.dncUpdatedAt,
        dncUpdatedBy: contact.dncUpdatedBy,
        createdAt: contact.createdAt,
        updatedAt: contact.updatedAt,
        stats: {
          activeLeads,
          totalCalls,
          completedCalls,
          goalPassedCalls,
          doNotCall: contact.doNotCall,
        },
      },
      timeline: timelineLeads.map((l) => ({
        id: l.id,
        name: l.name,
        phone: l.phone,
        status: l.status,
        stoppedReason: l.stoppedReason,
        type: l.type,
        source: l.source,
        isDeleted: l.isDeleted,
        deletedAt: l.deletedAt,
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
        campaign: l.campaign,
        batch: l.batch,
        assistant: l.assistant,
        calls: l.calls,
      })),
      timelinePagination: {
        total: totalTimelineLeads,
        page: pageNum,
        limit: limitNum,
        pages:
          totalTimelineLeads === 0
            ? 0
            : Math.ceil(totalTimelineLeads / limitNum),
        hasMore:
          totalTimelineLeads > 0 &&
          pageNum < Math.ceil(totalTimelineLeads / limitNum),
      },
    };
  }

  async getStats(
    tenantId: string,
    campaignId?: string,
  ): Promise<ContactStatsResult> {
    const campaignScope: Prisma.ContactWhereInput = campaignId
      ? {
          leads: {
            some: {
              campaignId,
              isDeleted: false,
            },
          },
        }
      : {};

    const [
      totalContacts,
      contactsWithActiveLeads,
      contactsWithCalls,
      doNotCallContacts,
    ] = await Promise.all([
      prisma.contact.count({
        where: {
          tenantId,
          ...campaignScope,
        },
      }),
      prisma.contact.count({
        where: {
          tenantId,
          leads: {
            some: {
              isDeleted: false,
              ...(campaignId && { campaignId }),
            },
          },
        },
      }),
      prisma.contact.count({
        where: {
          tenantId,
          leads: {
            some: {
              isDeleted: false,
              ...(campaignId && { campaignId }),
              calls: { some: { isDeleted: false } },
            },
          },
        },
      }),
      prisma.contact.count({
        where: {
          tenantId,
          ...campaignScope,
          doNotCall: true,
        },
      }),
    ]);

    return {
      totalContacts,
      contactsWithActiveLeads,
      contactsWithCalls,
      doNotCallContacts,
    };
  }

  async create(data: CreateContactRecordData): Promise<ContactCardItem> {
    try {
      const contact = await prisma.contact.create({
        data: {
          tenantId: data.tenantId,
          phone: data.phone,
          name: data.name,
          doNotCall: data.doNotCall,
          dncReason: data.dncReason,
          dncUpdatedAt: data.dncUpdatedAt,
          dncUpdatedBy: data.dncUpdatedBy,
        },
      });

      return {
        id: contact.id,
        tenantId: contact.tenantId,
        phone: contact.phone,
        name: contact.name,
        doNotCall: contact.doNotCall,
        dncReason: contact.dncReason,
        dncUpdatedAt: contact.dncUpdatedAt,
        dncUpdatedBy: contact.dncUpdatedBy,
        createdAt: contact.createdAt,
        updatedAt: contact.updatedAt,
        activeLeadsCount: 0,
        campaignsCount: 0,
        totalCallsCount: 0,
        lastCallAt: null,
        latestLead: null,
      };
    } catch (err) {
      if (
        err instanceof Prisma.PrismaClientKnownRequestError &&
        err.code === "P2002"
      ) {
        throw new ContactAlreadyExistsError();
      }
      throw err;
    }
  }

  async updateDnc(
    tenantId: string,
    contactId: string,
    data: UpdateContactDncData,
  ): Promise<ContactDrawerResult | null> {
    const existing = await prisma.contact.findFirst({
      where: { id: contactId, tenantId },
      select: { id: true },
    });

    if (!existing) return null;

    await prisma.contact.update({
      where: { id: contactId },
      data: {
        doNotCall: data.doNotCall,
        dncReason: data.reason,
        dncUpdatedAt: new Date(),
        dncUpdatedBy: data.updatedByUserId,
      },
    });

    return this.findByIdWithTimeline(tenantId, contactId);
  }

  async updateName(
    tenantId: string,
    contactId: string,
    name: string | null,
  ): Promise<ContactDrawerResult | null> {
    const existing = await prisma.contact.findFirst({
      where: { id: contactId, tenantId },
      select: { id: true },
    });

    if (!existing) return null;

    await prisma.contact.update({
      where: { id: contactId },
      data: { name },
    });

    return this.findByIdWithTimeline(tenantId, contactId);
  }
}
