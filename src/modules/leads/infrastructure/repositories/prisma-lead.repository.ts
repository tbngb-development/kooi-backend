import type { CallStatus, LeadStatus, Prisma } from "@prisma/client";
import prisma from "../../../../shared/config/database/prisma";
import { upsertContactForLead } from "../../../contacts/infrastructure/contact-sync.helper";
import type {
  LeadRepository,
  ListLeadsFilters,
  PaginatedLeadsResult,
  DetailedLeadResult,
  LeadStatsResult,
  InboundLeadResult,
} from "../../application/interfaces/lead-repository.interface";

export class PrismaLeadRepository implements LeadRepository {
  async list(
    tenantId: string,
    filters: ListLeadsFilters,
  ): Promise<PaginatedLeadsResult> {
    const {
      campaignId,
      status,
      dateFrom,
      dateTo,
      search,
      sortBy = "createdAt",
      sortOrder = "desc",
      page = 1,
      limit = 20,
      isDeleted,
    } = filters;

    const pageNum = Math.max(1, page);
    const limitNum = Math.max(1, limit);
    const skip = (pageNum - 1) * limitNum;

    // Structured type-safe Prisma Filter Query Construction
    const where: Prisma.LeadWhereInput = {
      tenantId,
      ...(campaignId && { campaignId }),
    };

    if (status) {
      const statuses = status
        .split(",")
        .map((s) => s.trim() as LeadStatus)
        .filter(Boolean);
      where.status = statuses.length > 1 ? { in: statuses } : statuses[0];
    }

    if (dateFrom || dateTo) {
      where.createdAt = {
        ...(dateFrom && { gte: new Date(dateFrom) }),
        ...(dateTo && { lte: new Date(dateTo) }),
      };
    }

    if (search) {
      where.OR = [
        { name: { contains: search, mode: "insensitive" } },
        { phone: { contains: search } },
      ];
    }
    where.isDeleted = isDeleted ?? false;

    // Explicit sorting fields whitelist checking
    const validSortFields = ["createdAt", "name", "updatedAt"];
    const orderField = validSortFields.includes(sortBy) ? sortBy : "createdAt";
    const orderDir = sortOrder === "asc" ? "asc" : "desc";

    const [leads, total] = await Promise.all([
      prisma.lead.findMany({
        where,
        skip,
        take: limitNum,
        orderBy: { [orderField]: orderDir },
        include: {
          campaign: { select: { id: true, name: true } },
          contact: { select: { doNotCall: true } },
        },
      }),
      prisma.lead.count({ where }),
    ]);

    const pages = Math.ceil(total / limitNum);

    return {
      leads: leads.map((l) => ({
        id: l.id,
        name: l.name,
        phone: l.phone,
        email: l.email,
        status: l.status as LeadStatus,
        doNotCall: l.contact?.doNotCall ?? false,
        stoppedReason: l.stoppedReason,
        tenantId: l.tenantId,
        campaignId: l.campaignId,
        batchId: l.batchId,
        assistantId: l.assistantId,
        type: l.type,
        source: l.source,
        metadata: l.metadata as Record<string, unknown> | null,
        createdAt: l.createdAt,
        updatedAt: l.updatedAt,
        isDeleted: l.isDeleted,
        deletedAt: l.deletedAt,
        campaign: l.campaign,
      })),
      pagination: {
        total,
        page: pageNum,
        limit: limitNum,
        pages,
      },
    };
  }

  // Update the findById method inside the class to support explicit isDeleted filtering
  async findById(
    tenantId: string,
    id: string,
  ): Promise<DetailedLeadResult | null> {
    const lead = await prisma.lead.findFirst({
      where: {
        id,
        tenantId,
      },
      include: {
        contact: {
          select: {
            id: true,
            doNotCall: true,
          },
        },
        campaign: {
          select: {
            id: true,
            name: true,
            description: true,
            status: true,
          },
        },
        assistant: {
          select: {
            id: true,
            name: true,
          },
        },
        batch: {
          select: {
            id: true,
            fileName: true,
            status: true,
          },
        },
        calls: {
          orderBy: { createdAt: "desc" },
          include: {
            callAnalysis: {
              select: {
                id: true,
              },
            },
          },
        },
      },
    });

    if (!lead) return null;

    return {
      id: lead.id,
      name: lead.name,
      phone: lead.phone,
      email: lead.email,
      status: lead.status as LeadStatus,
      doNotCall: lead.contact?.doNotCall ?? false,
      stoppedReason: lead.stoppedReason,
      tenantId: lead.tenantId,
      campaignId: lead.campaignId,
      batchId: lead.batchId,
      assistantId: lead.assistantId,
      type: lead.type,
      source: lead.source,
      metadata: lead.metadata as Record<string, unknown> | null,
      createdAt: lead.createdAt,
      updatedAt: lead.updatedAt,
      isDeleted: lead.isDeleted,
      deletedAt: lead.deletedAt,
      campaign: lead.campaign,
      assistant: lead.assistant,
      batch: lead.batch,
      calls: lead.calls.map((c) => ({
        id: c.id,
        provider: c.provider,
        bolnaCallId: c.bolnaCallId,
        sarvamAttemptId: c.sarvamAttemptId,
        status: c.status as CallStatus,
        duration: c.duration,
        cost: c.cost,
        recording: c.recording,
        transcript: c.transcript,
        summary: c.summary,
        callHistory: c.callHistory ?? null,
        startedAt: c.startedAt,
        endedAt: c.endedAt,
        createdAt: c.createdAt,
        callAnalysis: c.callAnalysis
          ? {
              id: c.callAnalysis.id,
            }
          : null,
      })),
    };
  }

  async updateDnc(
    tenantId: string,
    leadId: string,
    data: { doNotCall: boolean; reason: string; adminUserId: string },
  ): Promise<DetailedLeadResult> {
    const lead = await prisma.lead.findFirst({
      where: { id: leadId, tenantId },
      select: {
        id: true,
        phone: true,
        name: true,
        contactId: true,
        metadata: true,
      },
    });

    if (!lead) {
      throw new Error("Lead not found");
    }

    const now = new Date();
    const currentMeta = (lead.metadata as Record<string, unknown>) ?? {};
    const updatedMeta = {
      ...currentMeta,
      dncReason: data.reason,
      dncSetAt: now.toISOString(),
      dncSetBy: data.adminUserId,
      dncAudit: {
        doNotCall: data.doNotCall,
        reason: data.reason,
        setAt: now.toISOString(),
        setBy: data.adminUserId,
      },
    };

    await prisma.$transaction(async (tx) => {
      const contactId =
        lead.contactId ??
        (await upsertContactForLead(tx, {
          tenantId,
          phone: lead.phone,
          name: lead.name,
        }));

      if (contactId) {
        await tx.contact.update({
          where: { id: contactId },
          data: {
            doNotCall: data.doNotCall,
            dncReason: data.reason,
            dncUpdatedAt: now,
            dncUpdatedBy: data.adminUserId,
          },
        });
      }

      await tx.lead.update({
        where: { id: leadId },
        data: {
          ...(contactId && !lead.contactId ? { contactId } : {}),
          metadata: updatedMeta,
        },
      });
    });

    const updated = await this.findById(tenantId, leadId);
    return updated!;
  }

  async getStats(
    tenantId: string,
    campaignId?: string,
  ): Promise<LeadStatsResult> {
    const where: Prisma.LeadWhereInput = {
      tenantId,
      isDeleted: false,
      ...(campaignId && { campaignId }),
    };

    const [statusGroups, doNotCall] = await Promise.all([
      prisma.lead.groupBy({
        by: ["status"],
        where,
        _count: true,
      }),
      prisma.lead.count({
        where: { ...where, contact: { doNotCall: true } },
      }),
    ]);

    const countsByStatus = new Map<LeadStatus, number>();
    let total = 0;
    for (const group of statusGroups) {
      const count = group._count;
      countsByStatus.set(group.status, count);
      total += count;
    }

    return {
      total,
      pending: countsByStatus.get("PENDING") ?? 0,
      calling: countsByStatus.get("CALLING") ?? 0,
      called: countsByStatus.get("CALLED") ?? 0,
      failed: countsByStatus.get("FAILED") ?? 0,
      noAnswer: countsByStatus.get("NO_ANSWER") ?? 0,
      doNotCall,
    };
  }

  async findByTenantAndPhone(
    tenantId: string,
    phone: string,
  ): Promise<InboundLeadResult | null> {
    const lead = await prisma.lead.findFirst({
      where: {
        tenantId,
        phone,
        isDeleted: false,
      },
      orderBy: { createdAt: "desc" },
      select: { id: true, name: true },
    });

    return lead ?? null;
  }

  async createInboundLead(data: {
    phone: string;
    tenantId: string;
    assistantId: string;
  }): Promise<InboundLeadResult> {
    return prisma.$transaction(async (tx) => {
      const contactId = await upsertContactForLead(tx, {
        tenantId: data.tenantId,
        phone: data.phone,
        name: null,
      });

      return tx.lead.create({
        data: {
          phone: data.phone,
          tenantId: data.tenantId,
          contactId,
          assistantId: data.assistantId,
          type: "INBOUND",
          source: "INBOUND",
          status: "CALLING",
        },
        select: { id: true, name: true },
      });
    });
  }

  async updateStatus(id: string, status: string): Promise<void> {
    await prisma.lead.update({
      where: { id },
      data: { status: status as LeadStatus },
    });
  }

  async createQuickDialLead(data: {
    phone: string;
    name: string | null;
    tenantId: string;
    assistantId: string;
  }): Promise<{ id: string }> {
    return prisma.$transaction(async (tx) => {
      const contactId = await upsertContactForLead(tx, {
        tenantId: data.tenantId,
        phone: data.phone,
        name: data.name,
      });

      return tx.lead.create({
        data: {
          phone: data.phone,
          name: data.name,
          tenantId: data.tenantId,
          contactId,
          assistantId: data.assistantId,
          type: "OUTBOUND",
          source: "QUICK_DIAL",
          status: "PENDING",
        },
        select: { id: true },
      });
    });
  }

  async softDelete(leadId: string): Promise<void> {
    await prisma.lead.update({
      where: { id: leadId },
      data: { isDeleted: true, deletedAt: new Date() },
    });
  }

  async restore(leadId: string): Promise<void> {
    await prisma.lead.update({
      where: { id: leadId },
      data: { isDeleted: false, deletedAt: null },
    });
  }
}
