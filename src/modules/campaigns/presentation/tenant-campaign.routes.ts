// modules/campaigns/presentation/tenant-campaign.routes.ts

import { Router } from "express";
import type { TenantCampaignController } from "./tenant-campaign.controller";
import type { TenantBatchController } from "../../batches/presentation/tenant-batch.controller";
import type { AuthenticateMiddleware } from "../../../shared/middleware/authenticate";
import type { AuthorizeMiddleware } from "../../../shared/middleware/authorize";
import type { EnforceTenantVerificationMiddleware } from "../../../shared/middleware/enforce-tenant-verification";
import { validate, validateQuery } from "../../../shared/middleware/validate";
import {
  createCampaignSchema,
  extractVariablesSchema,
  listCampaignsQuerySchema,
  controlSarvamCampaignSchema,
  activeSarvamCampaignsQuerySchema,
} from "./campaign.schema";
import { buildTenantBatchRoutes } from "../../batches/presentation/tenant-batch.routes";
import {
  leadsUploadMemory,
  documentUpload,
  optionalCampaignImageUpload,
} from "../../../shared/middleware/upload";
import { parseManualLeadsSchema } from "./campaign.schema";
import type { TenantCallReviewController } from "../../calls/presentation/tenant-call-review.controller";
import { campaignReviewCountsQuerySchema } from "../../calls/presentation/call.schema";

export function buildTenantCampaignRoutes(
  controller: TenantCampaignController,
  batchController: TenantBatchController,
  authenticate: AuthenticateMiddleware,
  authorize: AuthorizeMiddleware,
  enforceVerification?: EnforceTenantVerificationMiddleware,
  callReviewController?: TenantCallReviewController,
): Router {
  const router = Router();

  const verificationGuard = enforceVerification
    ? [enforceVerification.check()]
    : [];

  router.use(authenticate.tenant());

  // Nested batch routes at /:campaignId/batches
  router.use(
    "/:campaignId/batches",
    buildTenantBatchRoutes(batchController, authorize, enforceVerification),
  );

  // Collection
  router.get("/", validateQuery(listCampaignsQuerySchema), controller.list);
  router.post(
    "/",
    authorize.tenantRoles("OWNER", "ADMIN", "USER"),
    optionalCampaignImageUpload,
    validate(createCampaignSchema),
    controller.create,
  );

  router.post(
    "/extract-variables",
    authorize.tenantRoles("OWNER", "ADMIN", "USER"),
    documentUpload.single("file"),
    validate(extractVariablesSchema),
    controller.extractVariables,
  );

  router.get("/:id/stats", controller.stats);
  router.get("/:id/extraction-overview", controller.extractionOverview);
  router.get("/:id/extraction-insights", controller.extractionInsights);
  router.get("/:id/call-metrics", controller.callMetrics);
  router.get("/:id/goal-metrics", controller.goalMetrics);
  if (callReviewController) {
    router.get(
      "/:id/review-counts",
      validateQuery(campaignReviewCountsQuerySchema),
      callReviewController.campaignReviewCounts,
    );
  }
  router.post(
    "/:id/parse-leads",
    ...verificationGuard,
    leadsUploadMemory.single("file"),
    controller.parseLeads,
  );
  router.post(
    "/:campaignId/parse-manual",
    ...verificationGuard,
    validate(parseManualLeadsSchema),
    controller.parseManual,
  );

  // Control Sarvam Campaign (pause, resume, cancel)
  router.post(
    "/:id/control",
    authorize.tenantRoles("OWNER", "ADMIN"),
    validate(controlSarvamCampaignSchema),
    controller.control,
  );

  // Archive (Soft Delete) Campaign
  router.patch(
    "/:id/archive",
    authorize.tenantRoles("OWNER", "ADMIN"),
    controller.archive,
  );

  // Active Sarvam Campaigns for Agent
  router.get(
    "/active-sarvam",
    validateQuery(activeSarvamCampaignsQuerySchema),
    controller.activeSarvam,
  );

  // Single resource
  router.get("/:id", controller.get);

  return router;
}
