// modules/campaigns/presentation/admin-campaign.controller.ts

import type { Request, Response, NextFunction } from "express";
import type { AuthRequest, TenantAuthContext } from "../../../shared/types";
import { sendSuccess } from "../../../shared/utils/response";
import { HttpStatus } from "../../../shared/constants/http-status";
import { AppError } from "../../../shared/errors/app.error";
import type { ControlSarvamCampaignUseCase } from "../application/use-cases/control-sarvam-campaign.use-case";
import { AdminMessages } from "../../../shared/constants/messages";
import { param } from "../../../shared/utils/paramHelper";
import { TenantBadRequestError } from "../../tenants/domain/tenant.errors";
import type { ListCampaignsUseCase } from "../application/use-cases/list-campaigns.use-case";
import type { GetCampaignUseCase } from "../application/use-cases/get-campaign.use-case";
import type { GetCampaignStatsUseCase } from "../application/use-cases/get-campaign-stats.use-case";
import type { ArchiveCampaignUseCase } from "../application/use-cases/archive-campaign.use-case";
import type { RestoreCampaignUseCase } from "../application/use-cases/restore-campaign.use-case";
import type { UpdateCampaignStatusUseCase } from "../application/use-cases/update-campaign-status.use-case";
import type { UpdateCampaignUseCase } from "../application/use-cases/update-campaign.use-case";
import {
  listCampaignsQuerySchema,
  updateCampaignStatusSchema,
  updateCampaignSchema,
  controlSarvamCampaignSchema,
} from "./campaign.schema";

export class AdminCampaignController {
  constructor(
    private readonly listCampaignsUseCase: ListCampaignsUseCase,
    private readonly getCampaignUseCase: GetCampaignUseCase,
    private readonly getCampaignStatsUseCase: GetCampaignStatsUseCase,
    private readonly archiveCampaignUseCase: ArchiveCampaignUseCase,
    private readonly restoreCampaignUseCase: RestoreCampaignUseCase,
    private readonly updateCampaignStatusUseCase: UpdateCampaignStatusUseCase,
    private readonly updateCampaignUseCase: UpdateCampaignUseCase,
    private readonly controlSarvamCampaignUseCase?: ControlSarvamCampaignUseCase,
  ) {}

  private resolveTenantId(req: Request): string {
    const tenantId =
      (req.query.tenantId as string) ??
      (req.body?.tenantId as string) ??
      ((req as AuthRequest).user as TenantAuthContext)?.tenantId;

    if (!tenantId) {
      throw new TenantBadRequestError(AdminMessages.TENANT_ID_REQUIRED);
    }
    return tenantId;
  }

  list = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const tenantId = this.resolveTenantId(req);
      const query = listCampaignsQuerySchema.parse(req.query);

      const payload = {
        tenantId,
        ...query,
      };
      const data = await this.listCampaignsUseCase.execute(payload);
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
      const tenantId = this.resolveTenantId(req);
      sendSuccess(
        res,
        await this.getCampaignUseCase.execute(tenantId, param(req, "id")),
      );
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
      const tenantId = this.resolveTenantId(req);
      sendSuccess(
        res,
        await this.getCampaignStatsUseCase.execute(tenantId, param(req, "id")),
      );
    } catch (err) {
      next(err);
    }
  };

  archive = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const tenantId = this.resolveTenantId(req);
      const campaignId = param(req, "id");
      await this.archiveCampaignUseCase.execute(tenantId, campaignId);
      sendSuccess(
        res,
        { id: campaignId },
        200,
        "Campaign archived by Admin successfully",
      );
    } catch (err) {
      next(err);
    }
  };

  restore = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const tenantId = this.resolveTenantId(req);
      const campaignId = param(req, "id");
      await this.restoreCampaignUseCase.execute(tenantId, campaignId);
      sendSuccess(
        res,
        { id: campaignId },
        200,
        "Campaign restored by Admin successfully",
      );
    } catch (err) {
      next(err);
    }
  };


  control = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const tenantId = this.resolveTenantId(req);
      const campaignId = param(req, "id");
      const { action } = controlSarvamCampaignSchema.parse(req.body);

      if (!this.controlSarvamCampaignUseCase) {
        throw new AppError(
          HttpStatus.BAD_REQUEST,
          "Campaign control service is not configured",
          "SERVICE_UNAVAILABLE",
        );
      }

      const updated = await this.controlSarvamCampaignUseCase.execute({
        tenantId,
        campaignId,
        action,
      });

      sendSuccess(
        res,
        updated,
        HttpStatus.OK,
        `Campaign ${action} action executed successfully`,
      );
    } catch (err) {
      next(err);
    }
  };


  updateStatus = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const tenantId = this.resolveTenantId(req);
      const campaignId = param(req, "id");
      const body = updateCampaignStatusSchema.parse(req.body);

      const updated = await this.updateCampaignStatusUseCase.execute({
        tenantId,
        campaignId,
        status: body.status,
        cascadeToBatches: body.cascadeToBatches,
      });

      sendSuccess(
        res,
        updated,
        200,
        "Campaign status updated successfully",
      );
    } catch (err) {
      next(err);
    }
  };

  update = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const campaignId = param(req, "id");
      const tenantId =
        (req.query.tenantId as string) ??
        (req.body?.tenantId as string) ??
        ((req as AuthRequest).user as TenantAuthContext)?.tenantId;

      const body = updateCampaignSchema.parse(req.body);

      const finalRetryConfig =
        body.defaultRetryConfig !== undefined
          ? body.defaultRetryConfig
          : body.retryConfig !== undefined
          ? body.retryConfig
          : body.retry;

      const updated = await this.updateCampaignUseCase.execute({
        tenantId,
        campaignId,
        name: body.name,
        description: body.description,
        platformAgentId: body.platformAgentId,
        assistantId: body.assistantId,
        sarvamAgentId: body.sarvamAgentId,
        startTimestamp: body.startTimestamp,
        endTimestamp: body.endTimestamp,
        allowedSchedule: body.allowedSchedule,
        variables: body.variables,
        defaultRetryConfig: finalRetryConfig,
      });

      sendSuccess(
        res,
        updated,
        200,
        "Campaign updated successfully",
      );
    } catch (err) {
      next(err);
    }
  };

  // Backward-compatibility alias
  updateDraft = this.update;
}
