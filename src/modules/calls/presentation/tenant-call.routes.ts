// modules/calls/presentation/tenant-call.routes.ts

import { Router } from "express";
import type { TenantCallController } from "./tenant-call.controller";
import type { AuthenticateMiddleware } from "../../../shared/middleware/authenticate";
import type { AuthorizeMiddleware } from "../../../shared/middleware/authorize";
import { validate, validateQuery } from "../../../shared/middleware/validate";
import {
  listCallsQuerySchema,
  getCallStatsQuerySchema,
  availableFiltersQuerySchema,
  exportCallsQuerySchema,
  quickDialSchema,
} from "./call.schema";

export function buildTenantCallRoutes(
  controller: TenantCallController,
  authenticate: AuthenticateMiddleware,
  authorize: AuthorizeMiddleware,
): Router {
  const router = Router();

  router.use(authenticate.tenant());

  // Initiate on-demand single call (Quick Dial)
  router.post("/quick-dial", validate(quickDialSchema), controller.quickDial);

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

  // Archive (Soft Delete) individual call
  router.patch(
    "/:id/archive",
    authorize.tenantRoles("OWNER", "ADMIN"),
    controller.archive,
  );

  router.get("/:id", controller.get);

  return router;
}