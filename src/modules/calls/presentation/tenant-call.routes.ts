// modules/calls/presentation/tenant-call.routes.ts

import { Router } from "express";
import type { TenantCallController } from "./tenant-call.controller";
import type { TenantCallReviewController } from "./tenant-call-review.controller";
import type { AuthenticateMiddleware } from "../../../shared/middleware/authenticate";
import type { AuthorizeMiddleware } from "../../../shared/middleware/authorize";
import { validate, validateQuery } from "../../../shared/middleware/validate";
import {
  listCallsQuerySchema,
  getCallStatsQuerySchema,
  availableFiltersQuerySchema,
  exportCallsQuerySchema,
  quickDialSchema,
  assignCallReviewSchema,
  submitCallReviewSchema,
  requestReReviewSchema,
  bulkAssignCallReviewsSchema,
  bulkReviewCallsSchema,
  bulkAddToReviewSchema,
} from "./call.schema";

export function buildTenantCallRoutes(
  controller: TenantCallController,
  authenticate: AuthenticateMiddleware,
  authorize: AuthorizeMiddleware,
  reviewController?: TenantCallReviewController,
): Router {
  const router = Router();

  router.use(authenticate.tenant());

  // Initiate on-demand single call (Quick Dial)
  router.post("/quick-dial", validate(quickDialSchema), controller.quickDial);

  if (reviewController) {
    // Bulk review routes — must be registered before "/:id"
    router.post(
      "/bulk-assign",
      authorize.tenantRoles("OWNER", "ADMIN"),
      validate(bulkAssignCallReviewsSchema),
      reviewController.bulkAssign,
    );
    router.post(
      "/bulk-review",
      authorize.tenantRoles("OWNER", "ADMIN", "USER"),
      validate(bulkReviewCallsSchema),
      reviewController.bulkReview,
    );
    router.post(
      "/bulk-add-to-review",
      authorize.tenantRoles("OWNER", "ADMIN"),
      validate(bulkAddToReviewSchema),
      reviewController.bulkAddToReview,
    );
  }

  // Stop an active/pending call
  router.post("/:id/stop", controller.stopCall);

  // Call Center Real-time Daily Stats
  router.get("/call-center-stats", controller.callCenterStats);

  router.get(
    "/stats",
    validateQuery(getCallStatsQuerySchema),
    controller.stats,
  );

  router.get("/", validateQuery(listCallsQuerySchema), controller.list);

  // Contact-list CSV export — must be registered before "/:id"
  router.get(
    "/export",
    validateQuery(exportCallsQuerySchema),
    controller.exportCsv,
  );

  router.get(
    "/available-filters",
    validateQuery(availableFiltersQuerySchema),
    controller.getAvailableFilters,
  );
  router.get("/:id/transcript", controller.getTranscriptHandler);
  router.get("/:id/recording/stream", controller.streamRecording);
  router.get("/:id/recording/download", controller.downloadRecording);

  if (reviewController) {
    router.patch(
      "/:id/assign",
      authorize.tenantRoles("OWNER", "ADMIN"),
      validate(assignCallReviewSchema),
      reviewController.assign,
    );
    router.patch(
      "/:id/review",
      authorize.tenantRoles("OWNER", "ADMIN", "USER"),
      validate(submitCallReviewSchema),
      reviewController.review,
    );
    router.post(
      "/:id/re-review",
      authorize.tenantRoles("OWNER", "ADMIN"),
      validate(requestReReviewSchema),
      reviewController.requestReReview,
    );
    router.post(
      "/:id/add-to-review",
      authorize.tenantRoles("OWNER", "ADMIN"),
      reviewController.addToReview,
    );
    router.get(
      "/:id/review-events",
      authorize.tenantRoles("OWNER", "ADMIN", "USER"),
      reviewController.listEvents,
    );
  }

  // Archive (Soft Delete) individual call
  router.patch(
    "/:id/archive",
    authorize.tenantRoles("OWNER", "ADMIN"),
    controller.archive,
  );

  router.get("/:id", controller.get);

  return router;
}