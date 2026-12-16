import type { Request, Response, NextFunction } from "express";
import type { AuthRequest, TenantAuthContext } from "../../../shared/types";
import { HttpStatus } from "../../../shared/constants/http-status";
import { sendSuccess } from "../../../shared/utils/response";
import { param } from "../../../shared/utils/paramHelper";
import type { ListContactsUseCase } from "../application/use-cases/list-contacts.use-case";
import type { GetContactTimelineUseCase } from "../application/use-cases/get-contact-timeline.use-case";
import type { GetContactStatsUseCase } from "../application/use-cases/get-contact-stats.use-case";
import type { CreateContactUseCase } from "../application/use-cases/create-contact.use-case";
import type { ToggleContactDncUseCase } from "../application/use-cases/toggle-contact-dnc.use-case";
import type { UpdateContactNameUseCase } from "../application/use-cases/update-contact-name.use-case";
import {
  createContactSchema,
  getContactsStatsQuerySchema,
  getContactTimelineQuerySchema,
  listContactsQuerySchema,
  toggleContactDncSchema,
  updateContactNameSchema,
} from "./contact.schema";

export class TenantContactsController {
  constructor(
    private readonly listContactsUseCase: ListContactsUseCase,
    private readonly getContactTimelineUseCase: GetContactTimelineUseCase,
    private readonly getContactStatsUseCase: GetContactStatsUseCase,
    private readonly createContactUseCase: CreateContactUseCase,
    private readonly toggleContactDncUseCase: ToggleContactDncUseCase,
    private readonly updateContactNameUseCase: UpdateContactNameUseCase,
  ) {}

  list = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId } = (req as AuthRequest).user as TenantAuthContext;
      const query = listContactsQuerySchema.parse(req.query);

      const data = await this.listContactsUseCase.execute({
        tenantId,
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
      const { tenantId } = (req as AuthRequest).user as TenantAuthContext;
      const query = getContactTimelineQuerySchema.parse(req.query);

      const data = await this.getContactTimelineUseCase.execute({
        tenantId,
        contactId: param(req, "id"),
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
      const { tenantId } = (req as AuthRequest).user as TenantAuthContext;
      const query = getContactsStatsQuerySchema.parse(req.query);

      const data = await this.getContactStatsUseCase.execute({
        tenantId,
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
      const { tenantId, userId } = (req as AuthRequest)
        .user as TenantAuthContext;
      const body = createContactSchema.parse(req.body);

      const data = await this.createContactUseCase.execute({
        tenantId,
        phone: body.phone,
        name: body.name,
        doNotCall: body.doNotCall,
        createdByUserId: userId,
      });

      sendSuccess(res, data, HttpStatus.CREATED, "Contact created");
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
      const { tenantId, userId } = (req as AuthRequest)
        .user as TenantAuthContext;
      const body = toggleContactDncSchema.parse(req.body);

      const data = await this.toggleContactDncUseCase.execute({
        tenantId,
        contactId: param(req, "id"),
        doNotCall: body.doNotCall,
        reason: body.reason,
        updatedByUserId: userId,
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
      const { tenantId } = (req as AuthRequest).user as TenantAuthContext;
      const body = updateContactNameSchema.parse(req.body);

      const data = await this.updateContactNameUseCase.execute({
        tenantId,
        contactId: param(req, "id"),
        name: body.name,
      });

      sendSuccess(res, data, HttpStatus.OK, "Contact updated");
    } catch (err) {
      next(err);
    }
  };
}
