import type { Request, Response, NextFunction } from "express";
import type { AuthRequest, TenantAuthContext } from "../../../shared/types";
import { HttpStatus } from "../../../shared/constants/http-status";
import { sendSuccess } from "../../../shared/utils/response";
import { AdminMessages } from "../../../shared/constants/messages";
import { param } from "../../../shared/utils/paramHelper";
import prisma from "../../../shared/config/database/prisma";
import { TenantBadRequestError } from "../../tenants/domain/tenant.errors";
import type { ListContactsUseCase } from "../application/use-cases/list-contacts.use-case";
import type { GetContactTimelineUseCase } from "../application/use-cases/get-contact-timeline.use-case";
import type { GetContactStatsUseCase } from "../application/use-cases/get-contact-stats.use-case";
import type { CreateContactUseCase } from "../application/use-cases/create-contact.use-case";
import type { ToggleContactDncUseCase } from "../application/use-cases/toggle-contact-dnc.use-case";
import type { UpdateContactNameUseCase } from "../application/use-cases/update-contact-name.use-case";
import {
  adminCreateContactSchema,
  adminGetContactsStatsQuerySchema,
  adminListContactsQuerySchema,
  getContactTimelineQuerySchema,
  toggleContactDncSchema,
  updateContactNameSchema,
} from "./contact.schema";

export class AdminContactsController {
  constructor(
    private readonly listContactsUseCase: ListContactsUseCase,
    private readonly getContactTimelineUseCase: GetContactTimelineUseCase,
    private readonly getContactStatsUseCase: GetContactStatsUseCase,
    private readonly createContactUseCase: CreateContactUseCase,
    private readonly toggleContactDncUseCase: ToggleContactDncUseCase,
    private readonly updateContactNameUseCase: UpdateContactNameUseCase,
  ) {}

  private async resolveTenantId(
    req: Request,
    contactId?: string,
  ): Promise<string> {
    const tenantId =
      (req.query.tenantId as string) ??
      (req.body?.tenantId as string) ??
      ((req as AuthRequest).user as TenantAuthContext)?.tenantId;

    if (tenantId) return tenantId;

    if (contactId) {
      const contact = await prisma.contact.findUnique({
        where: { id: contactId },
        select: { tenantId: true },
      });
      if (contact?.tenantId) return contact.tenantId;
    }

    throw new TenantBadRequestError(AdminMessages.TENANT_ID_REQUIRED);
  }

  list = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const query = adminListContactsQuerySchema.parse(req.query);
      const data = await this.listContactsUseCase.execute({
        ...query,
      });

      sendSuccess(res, data);
    } catch (err) {
      next(err);
    }
  };

  get = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const contactId = param(req, "id");
      const tenantId = await this.resolveTenantId(req, contactId);
      const query = getContactTimelineQuerySchema.parse(req.query);

      const data = await this.getContactTimelineUseCase.execute({
        tenantId,
        contactId,
        includeArchived: query.includeArchived,
        source: query.source,
        sortOrder: query.sortOrder,
        page: query.page,
        limit: query.limit,
      });

      sendSuccess(res, data);
    } catch (err) {
      next(err);
    }
  };

  stats = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const query = adminGetContactsStatsQuerySchema.parse(req.query);
      const data = await this.getContactStatsUseCase.execute({
        tenantId: query.tenantId,
        campaignId: query.campaignId,
      });

      sendSuccess(res, data);
    } catch (err) {
      next(err);
    }
  };

  create = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const body = adminCreateContactSchema.parse(req.body);
      const adminUserId =
        (req as AuthRequest).user?.userId ?? "platform-admin";

      const data = await this.createContactUseCase.execute({
        tenantId: body.tenantId,
        phone: body.phone,
        name: body.name,
        doNotCall: body.doNotCall,
        createdByUserId: adminUserId,
      });

      sendSuccess(res, data, HttpStatus.CREATED, "Contact created by Admin");
    } catch (err) {
      next(err);
    }
  };

  toggleDnc = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const contactId = param(req, "id");
      const tenantId = await this.resolveTenantId(req, contactId);
      const body = toggleContactDncSchema.parse(req.body);
      const adminUserId =
        (req as AuthRequest).user?.userId ?? "platform-admin";

      const data = await this.toggleContactDncUseCase.execute({
        tenantId,
        contactId,
        doNotCall: body.doNotCall,
        reason: body.reason,
        updatedByUserId: adminUserId,
      });

      sendSuccess(
        res,
        data,
        HttpStatus.OK,
        body.doNotCall
          ? "Contact marked Do Not Call"
          : "Contact removed from Do Not Call",
      );
    } catch (err) {
      next(err);
    }
  };

  updateName = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const contactId = param(req, "id");
      const tenantId = await this.resolveTenantId(req, contactId);
      const body = updateContactNameSchema.parse(req.body);

      const data = await this.updateContactNameUseCase.execute({
        tenantId,
        contactId,
        name: body.name,
      });

      sendSuccess(res, data, HttpStatus.OK, "Contact updated");
    } catch (err) {
      next(err);
    }
  };
}
