// modules/calls/presentation/admin-call.routes.ts

import { Router } from "express";
import type { AdminCallController } from "./admin-call.controller";
import type { AuthenticateMiddleware } from "../../../shared/middleware/authenticate";
import type { AuthorizeMiddleware } from "../../../shared/middleware/authorize";
import { validateQuery } from "../../../shared/middleware/validate";
import {
  adminGetCallStatsQuerySchema,
  adminListCallsQuerySchema,
} from "./call.schema";

export function buildAdminCallRoutes(
  controller: AdminCallController,
  authenticate: AuthenticateMiddleware,
  authorize: AuthorizeMiddleware,
): Router {
  const router = Router();

  router.use(authenticate.admin());
  router.use(authorize.platformAdmin());

  router.get(
    "/stats",
    validateQuery(adminGetCallStatsQuerySchema),
    controller.stats,
  );
  router.get("/", validateQuery(adminListCallsQuerySchema), controller.list);
  router.get("/available-filters", controller.getAvailableFilters);
  router.get("/:id/transcript", controller.getTranscript);
  router.get("/:id/recording/stream", controller.streamRecording);
  router.get("/:id/recording/download", controller.downloadRecording);

  // Bolna reconciliation sync
  router.post("/sync-bolna", controller.syncBolna);
  router.post("/:id/sync-bolna", controller.syncBolna);

  // Sarvam recording retrieval
  router.post("/:id/fetch-recording", controller.fetchSarvamRecording);

  // Admin soft delete & restore
  router.patch("/:id/archive", controller.archive);
  router.patch("/:id/restore", controller.restore);

  // Administrative classifier re-evaluation
  router.post("/:id/re-evaluate-classifier", controller.reEvaluateClassifier);

  router.get("/:id", controller.get);

  return router;
}
