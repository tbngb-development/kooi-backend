// modules/calls/presentation/admin-call.controller.ts

import type { Request, Response, NextFunction } from "express";
import type { AuthRequest, TenantAuthContext } from "../../../shared/types";
import type { IBolnaClientFactory } from "../../../shared/config/external/bolna/bolna-client.factory";
import type { ListCallsQuery, GetCallStatsQuery } from "./call.schema";
import { syncBolnaExecutionSchema } from "./call.schema";
import { sendSuccess } from "../../../shared/utils/response";
import { AdminMessages } from "../../../shared/constants/messages";
import { param } from "../../../shared/utils/paramHelper";
import { TenantBadRequestError } from "../../tenants/domain/tenant.errors";
import type { ListCallsUseCase } from "../application/use-cases/list-calls.use-case";
import type { GetCallUseCase } from "../application/use-cases/get-call.use-case";
import type { GetCallTranscriptUseCase } from "../application/use-cases/get-call-transcript.use-case";
import type { GetCallStatsUseCase } from "../application/use-cases/get-call-stats.use-case";
import type { GetAvailableFiltersUseCase } from "../application/use-cases/get-available-filters.use-case";
import type { ArchiveCallUseCase } from "../application/use-cases/archive-call.use-case";
import type { RestoreCallUseCase } from "../application/use-cases/restore-call.use-case";
import type { SyncBolnaExecutionUseCase } from "../application/use-cases/sync-bolna-execution.use-case";
import type { ReEvaluateClassifierUseCase } from "../application/use-cases/re-evaluate-classifier.use-case";
import type { FetchSarvamRecordingUseCase } from "../application/use-cases/fetch-sarvam-recording.use-case";
import { proxyCallRecording } from "./recording-proxy.helper";

export class AdminCallController {
  constructor(
    private readonly listCallsUseCase: ListCallsUseCase,
    private readonly getCallDetailsUseCase: GetCallUseCase,
    private readonly getCallTranscriptUseCase: GetCallTranscriptUseCase,
    private readonly getCallStatsUseCase: GetCallStatsUseCase,
    private readonly getAvailableFiltersUseCase: GetAvailableFiltersUseCase,
    private readonly archiveCallUseCase: ArchiveCallUseCase,
    private readonly restoreCallUseCase: RestoreCallUseCase,
    private readonly syncBolnaExecutionUseCase: SyncBolnaExecutionUseCase,
    private readonly bolnaClientFactory: IBolnaClientFactory,
    private readonly reEvaluateClassifierUseCase?: ReEvaluateClassifierUseCase,
    private readonly fetchSarvamRecordingUseCase?: FetchSarvamRecordingUseCase,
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
      const query = req.query as unknown as ListCallsQuery;

      const data = await this.listCallsUseCase.execute({
        tenantId,
        provider: query.provider as any,
        campaignId: query.campaignId,
        batchId: query.batchId,
        agentId: query.agentId,
        leadId: query.leadId,
        status: query.status,
        search: query.search,
        dateFrom: query.dateFrom,
        dateTo: query.dateTo,
        sortBy: query.sortBy,
        sortOrder: query.sortOrder,
        page: query.page,
        limit: query.limit,
        durationCondition: query.durationCondition,
        durationSeconds: query.durationSeconds,
        dynamicFilters: query.dynamicFilters,
        isDeleted: query.isDeleted,
        goalId: query.goalId,
        goalPassed:
          query.goalPassed === "true"
            ? true
            : query.goalPassed === "false"
              ? false
              : undefined,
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
      const tenantId = this.resolveTenantId(req);
      sendSuccess(
        res,
        await this.getCallDetailsUseCase.execute(tenantId, param(req, "id")),
      );
    } catch (err) {
      next(err);
    }
  };

  getTranscript = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const tenantId = this.resolveTenantId(req);
      sendSuccess(
        res,
        await this.getCallTranscriptUseCase.execute(tenantId, param(req, "id")),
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
      const query = req.query as unknown as GetCallStatsQuery;
      sendSuccess(
        res,
        await this.getCallStatsUseCase.execute({
          tenantId,
          provider: query.provider as any,
        campaignId: query.campaignId,
        batchId: query.batchId,
          leadId: query.leadId,
        }),
      );
    } catch (err) {
      next(err);
    }
  };

  getAvailableFilters = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const tenantId = this.resolveTenantId(req);
      const campaignId = req.query.campaignId as string;
      const data = await this.getAvailableFiltersUseCase.execute(
        tenantId,
        campaignId,
      );
      sendSuccess(res, data);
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
      const callId = param(req, "id");
      await this.archiveCallUseCase.execute(tenantId, callId);
      sendSuccess(res, { id: callId }, 200, "Call archived by Admin");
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
      const callId = param(req, "id");
      await this.restoreCallUseCase.execute(tenantId, callId);
      sendSuccess(res, { id: callId }, 200, "Call restored by Admin");
    } catch (err) {
      next(err);
    }
  };

  syncBolna = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const callId = (req.params?.id as string | undefined) || (req.body?.callId as string | undefined);
      const bolnaExecutionId = req.body?.bolnaExecutionId as string | undefined;
      const tenantId =
        (req.body?.tenantId as string | undefined) ??
        (req.query?.tenantId as string | undefined);

      const parsed = syncBolnaExecutionSchema.parse({
        callId,
        bolnaExecutionId,
        tenantId,
      });

      const result = await this.syncBolnaExecutionUseCase.execute(parsed);
      sendSuccess(res, result, 200, "Call synced successfully from Bolna");
    } catch (err) {
      next(err);
    }
  };

  reEvaluateClassifier = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const tenantId = this.resolveTenantId(req);
      const callId = param(req, "id");
      if (!this.reEvaluateClassifierUseCase) {
        throw new TenantBadRequestError("Classifier re-evaluation is not configured");
      }
      const result = await this.reEvaluateClassifierUseCase.execute(tenantId, callId);
      sendSuccess(res, result, 200, "Classifier dispositions re-evaluated successfully");
    } catch (err) {
      next(err);
    }
  };

  fetchSarvamRecording = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      if (!this.fetchSarvamRecordingUseCase) {
        throw new TenantBadRequestError(
          "Sarvam recording retrieval is not configured.",
        );
      }

      const callId = param(req, "id");
      const attemptId = req.body?.attemptId as string | undefined;
      const interactionId = req.body?.interactionId as string | undefined;
      const tenantId =
        (req.query?.tenantId as string | undefined) ??
        (req.body?.tenantId as string | undefined);
      const adminUserId =
        ((req as AuthRequest).user as any)?.id ?? "platform-admin";

      const result = await this.fetchSarvamRecordingUseCase.execute({
        callId,
        tenantId,
        attemptId,
        interactionId,
        source: "MANUAL",
        adminUserId,
      });

      sendSuccess(res, result, 200, result.message);
    } catch (err) {
      next(err);
    }
  };

  streamRecording = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const tenantId = this.resolveTenantId(req);
      const callId = param(req, "id");
      const call = await this.getCallDetailsUseCase.execute(tenantId, callId);

      await proxyCallRecording({
        req,
        res,
        next,
        call,
        bolnaClientFactory: this.bolnaClientFactory,
        mode: "inline",
      });
    } catch (err) {
      next(err);
    }
  };

  downloadRecording = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const tenantId = this.resolveTenantId(req);
      const callId = param(req, "id");
      const call = await this.getCallDetailsUseCase.execute(tenantId, callId);

      await proxyCallRecording({
        req,
        res,
        next,
        call,
        bolnaClientFactory: this.bolnaClientFactory,
        mode: "attachment",
      });
    } catch (err) {
      next(err);
    }
  };
}
