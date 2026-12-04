// modules/calls/presentation/tenant-call.controller.ts

import axios from "axios";
import type { Request, Response, NextFunction } from "express";
import type { AuthRequest, TenantAuthContext } from "../../../shared/types";
import { AppError, NotFoundError } from "../../../shared/errors";
import type {
  ListCallsQuery,
  GetCallStatsQuery,
  ExportCallsQuery,
} from "./call.schema";
import { HttpStatus } from "../../../shared/constants/http-status";
import { sendSuccess } from "../../../shared/utils/response";
import { param } from "../../../shared/utils/paramHelper";
import type { ListCallsUseCase } from "../application/use-cases/list-calls.use-case";
import type { GetCallUseCase } from "../application/use-cases/get-call.use-case";
import type { GetCallTranscriptUseCase } from "../application/use-cases/get-call-transcript.use-case";
import type { GetCallStatsUseCase } from "../application/use-cases/get-call-stats.use-case";
import type { GetCallCenterStatsUseCase } from "../application/use-cases/get-call-center-stats.use-case";
import type { GetAvailableFiltersUseCase } from "../application/use-cases/get-available-filters.use-case";
import type { ArchiveCallUseCase } from "../application/use-cases/archive-call.use-case";
import type { QuickDialCallUseCase } from "../application/use-cases/quick-dial-call.use-case";
import type { StopCallUseCase } from "../application/use-cases/stop-call.use-case";
import type { ExportCallsUseCase } from "../application/use-cases/export-calls.use-case";
import type { QuickDialInput } from "./call.schema";

export class TenantCallController {
  constructor(
    private readonly listCallsUseCase: ListCallsUseCase,
    private readonly getCallDetailsUseCase: GetCallUseCase,
    private readonly getCallTranscriptUseCase: GetCallTranscriptUseCase,
    private readonly getCallStatsUseCase: GetCallStatsUseCase,
    private readonly getCallCenterStatsUseCase: GetCallCenterStatsUseCase,
    private readonly getAvailableFiltersUseCase: GetAvailableFiltersUseCase,
    private readonly archiveCallUseCase: ArchiveCallUseCase,
    private readonly quickDialCallUseCase: QuickDialCallUseCase,
    private readonly stopCallUseCase: StopCallUseCase,
    private readonly exportCallsUseCase: ExportCallsUseCase,
  ) {}

  list = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId } = (req as AuthRequest).user as TenantAuthContext;
      const query = req.query as unknown as ListCallsQuery;

      const data = await this.listCallsUseCase.execute({
        tenantId,
        provider: query.provider as any,
        campaignId: query.campaignId,
        batchId: query.batchId,
        agentId: query.agentId,
        leadId: query.leadId,
        status: query.status,
        type: query.type,
        source: query.source,
        agentNumber: query.agentNumber,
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

  exportCsv = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId } = (req as AuthRequest).user as TenantAuthContext;
      const query = req.query as unknown as ExportCallsQuery;

      const csv = await this.exportCallsUseCase.execute({
        tenantId,
        provider: query.provider as any,
        campaignId: query.campaignId,
        batchId: query.batchId,
        agentId: query.agentId,
        leadId: query.leadId,
        status: query.status,
        type: query.type,
        source: query.source,
        agentNumber: query.agentNumber,
        search: query.search,
        dateFrom: query.dateFrom,
        dateTo: query.dateTo,
        sortBy: query.sortBy,
        sortOrder: query.sortOrder,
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
        timezone: query.timezone,
      });

      const stamp = new Date().toISOString().slice(0, 10);
      res.status(HttpStatus.OK);
      res.setHeader("Content-Type", "text/csv; charset=utf-8");
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="calls-export-${stamp}.csv"`,
      );
      res.setHeader("Cache-Control", "no-store");
      res.send(csv);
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
      const data = await this.getCallDetailsUseCase.execute(
        tenantId,
        param(req, "id"),
      );
      sendSuccess(res, data);
    } catch (err) {
      next(err);
    }
  };

  getTranscriptHandler = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId } = (req as AuthRequest).user as TenantAuthContext;
      const data = await this.getCallTranscriptUseCase.execute(
        tenantId,
        param(req, "id"),
      );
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
      const query = req.query as unknown as GetCallStatsQuery;

      const data = await this.getCallStatsUseCase.execute({
        tenantId,
        provider: query.provider as any,
        campaignId: query.campaignId,
        batchId: query.batchId,
        leadId: query.leadId,
      });

      sendSuccess(res, data);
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
      const { tenantId } = (req as AuthRequest).user as TenantAuthContext;
      const query = req.query as unknown as { campaignId: string };
      const data = await this.getAvailableFiltersUseCase.execute(
        tenantId,
        query.campaignId,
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
      const { tenantId } = (req as AuthRequest).user as TenantAuthContext;
      const callId = param(req, "id");
      await this.archiveCallUseCase.execute(tenantId, callId);
      sendSuccess(res, { id: callId }, 200, "Call archived successfully");
    } catch (err) {
      next(err);
    }
  };

  quickDial = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId } = (req as AuthRequest).user as TenantAuthContext;
      const body = req.body as QuickDialInput;
      const data = await this.quickDialCallUseCase.execute({
        tenantId,
        assistantId: body.assistantId,
        phone: body.phone,
        name: body.name,
        fromPhoneNumber: body.fromPhoneNumber,
      });
      sendSuccess(res, data, 201, "Quick dial call initiated successfully");
    } catch (err) {
      next(err);
    }
  };

  callCenterStats = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId } = (req as AuthRequest).user as TenantAuthContext;
      const data = await this.getCallCenterStatsUseCase.execute(tenantId);
      sendSuccess(res, data);
    } catch (err) {
      next(err);
    }
  };

  stopCall = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId } = (req as AuthRequest).user as TenantAuthContext;
      const callId = param(req, "id");
      const data = await this.stopCallUseCase.execute({
        tenantId,
        callId,
      });
      sendSuccess(res, data, 200, "Call stopped successfully");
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
      const { tenantId } = (req as AuthRequest).user as TenantAuthContext;
      const callId = param(req, "id");
      const call = await this.getCallDetailsUseCase.execute(tenantId, callId);

      if (!call.recording) {
        throw new NotFoundError("Call recording");
      }

      let parsedUrl: URL;
      try {
        parsedUrl = new URL(call.recording);
      } catch {
        throw new AppError(
          HttpStatus.BAD_REQUEST,
          "Invalid recording URL",
          "INVALID_RECORDING_URL",
        );
      }

      if (parsedUrl.protocol !== "https:" && parsedUrl.protocol !== "http:") {
        throw new AppError(
          HttpStatus.BAD_REQUEST,
          "Unsupported recording URL protocol",
          "INVALID_RECORDING_URL",
        );
      }

      const upstream = await axios.get<NodeJS.ReadableStream>(
        parsedUrl.toString(),
        {
          responseType: "stream",
          timeout: 30_000,
        },
      );

      const upstreamType = String(
        upstream.headers["content-type"] ?? "",
      ).toLowerCase();
      const isWav =
        parsedUrl.pathname.toLowerCase().endsWith(".wav") ||
        upstreamType.includes("wav");
      const ext = isWav ? "wav" : "mp3";
      const contentType =
        upstreamType && upstreamType.startsWith("audio/")
          ? upstreamType
          : isWav
            ? "audio/wav"
            : "audio/mpeg";

      const idSlice =
        call.id.replace(/[^a-zA-Z0-9_-]/g, "").slice(0, 8) || "call";
      const safeName = (call.lead?.name ?? "")
        .trim()
        .toLowerCase()
        .replace(/[^a-z0-9]+/g, "-")
        .replace(/^-+|-+$/g, "")
        .slice(0, 48)
        .replace(/-+$/g, "");
      const filename = safeName ? `${safeName}-${idSlice}.${ext}` : `${idSlice}.${ext}`;

      res.status(HttpStatus.OK);
      res.setHeader("Content-Type", contentType);
      res.setHeader(
        "Content-Disposition",
        `attachment; filename="${filename}"`,
      );
      res.setHeader("Cache-Control", "private, no-store");

      const stream = upstream.data;
      stream.on("error", (streamErr: unknown) => {
        if (!res.headersSent) {
          next(streamErr);
        } else {
          res.destroy();
        }
      });
      stream.pipe(res);
    } catch (err) {
      next(err);
    }
  };
}
