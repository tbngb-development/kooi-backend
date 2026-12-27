import type { Request, Response, NextFunction } from "express";
import type { AuthRequest, TenantAuthContext } from "../../../shared/types";
import { sendSuccess } from "../../../shared/utils/response";
import { param } from "../../../shared/utils/paramHelper";
import type { AssignCallReviewUseCase } from "../application/use-cases/review/assign-call-review.use-case";
import type { SubmitCallReviewUseCase } from "../application/use-cases/review/submit-call-review.use-case";
import type { RequestCallReReviewUseCase } from "../application/use-cases/review/request-call-re-review.use-case";
import type { ListCallReviewEventsUseCase } from "../application/use-cases/review/list-call-review-events.use-case";
import type { GetCampaignReviewCountsUseCase } from "../application/use-cases/review/get-campaign-review-counts.use-case";
import type { BulkAssignCallReviewsUseCase } from "../application/use-cases/review/bulk-assign-call-reviews.use-case";
import type { BulkReviewCallsUseCase } from "../application/use-cases/review/bulk-review-calls.use-case";
import type { AddCallToReviewUseCase } from "../application/use-cases/review/add-call-to-review.use-case";
import type { BulkAddCallsToReviewUseCase } from "../application/use-cases/review/bulk-add-calls-to-review.use-case";
import type {
  AssignCallReviewBody,
  BulkAddToReviewBody,
  BulkAssignCallReviewsBody,
  BulkReviewCallsBody,
  CampaignReviewCountsQuery,
  RequestReReviewBody,
  SubmitCallReviewBody,
} from "./call.schema";

export class TenantCallReviewController {
  constructor(
    private readonly assignCallReviewUseCase: AssignCallReviewUseCase,
    private readonly submitCallReviewUseCase: SubmitCallReviewUseCase,
    private readonly requestCallReReviewUseCase: RequestCallReReviewUseCase,
    private readonly listCallReviewEventsUseCase: ListCallReviewEventsUseCase,
    private readonly getCampaignReviewCountsUseCase: GetCampaignReviewCountsUseCase,
    private readonly bulkAssignCallReviewsUseCase: BulkAssignCallReviewsUseCase,
    private readonly bulkReviewCallsUseCase: BulkReviewCallsUseCase,
    private readonly addCallToReviewUseCase: AddCallToReviewUseCase,
    private readonly bulkAddCallsToReviewUseCase: BulkAddCallsToReviewUseCase,
  ) {}

  assign = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId, userId, tenantRole } = (req as AuthRequest)
        .user as TenantAuthContext;
      const body = req.body as AssignCallReviewBody;

      const data = await this.assignCallReviewUseCase.execute({
        tenantId,
        callId: param(req, "id"),
        actorId: userId,
        actorRole: tenantRole,
        assignedToId: body.assignedToId,
        expectedStatus: body.expectedStatus,
        expectedAssignedToId: body.expectedAssignedToId,
      });

      sendSuccess(res, data);
    } catch (err) {
      next(err);
    }
  };

  review = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId, userId, tenantRole } = (req as AuthRequest)
        .user as TenantAuthContext;
      const body = req.body as SubmitCallReviewBody;

      const data = await this.submitCallReviewUseCase.execute({
        tenantId,
        callId: param(req, "id"),
        actorId: userId,
        actorRole: tenantRole,
        outcomes: body.outcomes,
        notes: body.notes,
        expectedStatus: body.expectedStatus,
        expectedAssignedToId: body.expectedAssignedToId,
      });

      sendSuccess(res, data);
    } catch (err) {
      next(err);
    }
  };

  requestReReview = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId, userId, tenantRole } = (req as AuthRequest)
        .user as TenantAuthContext;
      const body = req.body as RequestReReviewBody;

      const data = await this.requestCallReReviewUseCase.execute({
        tenantId,
        callId: param(req, "id"),
        actorId: userId,
        actorRole: tenantRole,
        notes: body.notes,
        expectedStatus: body.expectedStatus,
        expectedAssignedToId: body.expectedAssignedToId,
      });

      sendSuccess(res, data);
    } catch (err) {
      next(err);
    }
  };

  listEvents = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId } = (req as AuthRequest).user as TenantAuthContext;
      const data = await this.listCallReviewEventsUseCase.execute(
        tenantId,
        param(req, "id"),
      );
      sendSuccess(res, data);
    } catch (err) {
      next(err);
    }
  };

  campaignReviewCounts = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId, userId } = (req as AuthRequest)
        .user as TenantAuthContext;
      const query = req.query as unknown as CampaignReviewCountsQuery;

      const data = await this.getCampaignReviewCountsUseCase.execute({
        tenantId,
        campaignId: param(req, "id"),
        currentUserId: userId,
        batchId: query.batchId,
      });

      sendSuccess(res, data);
    } catch (err) {
      next(err);
    }
  };

  bulkAssign = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId, userId, tenantRole } = (req as AuthRequest)
        .user as TenantAuthContext;
      const body = req.body as BulkAssignCallReviewsBody;

      const data = await this.bulkAssignCallReviewsUseCase.execute({
        tenantId,
        actorId: userId,
        actorRole: tenantRole,
        callIds: body.callIds,
        assignedToId: body.assignedToId,
        expectedStates: body.expectedStates,
      });

      sendSuccess(res, data);
    } catch (err) {
      next(err);
    }
  };

  bulkReview = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId, userId, tenantRole } = (req as AuthRequest)
        .user as TenantAuthContext;
      const body = req.body as BulkReviewCallsBody;

      const data = await this.bulkReviewCallsUseCase.execute({
        tenantId,
        actorId: userId,
        actorRole: tenantRole,
        callIds: body.callIds,
        outcomes: body.outcomes,
        notes: body.notes,
        expectedStates: body.expectedStates,
      });

      sendSuccess(res, data);
    } catch (err) {
      next(err);
    }
  };

  addToReview = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId, userId, tenantRole } = (req as AuthRequest)
        .user as TenantAuthContext;

      const data = await this.addCallToReviewUseCase.execute({
        tenantId,
        callId: param(req, "id"),
        actorId: userId,
        actorRole: tenantRole,
      });

      sendSuccess(res, data);
    } catch (err) {
      next(err);
    }
  };

  bulkAddToReview = async (
    req: Request,
    res: Response,
    next: NextFunction,
  ): Promise<void> => {
    try {
      const { tenantId, userId, tenantRole } = (req as AuthRequest)
        .user as TenantAuthContext;
      const body = req.body as BulkAddToReviewBody;

      const data = await this.bulkAddCallsToReviewUseCase.execute({
        tenantId,
        actorId: userId,
        actorRole: tenantRole,
        callIds: body.callIds,
      });

      sendSuccess(res, data);
    } catch (err) {
      next(err);
    }
  };
}
