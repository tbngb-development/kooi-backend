import { Router } from "express";
import type { AdminContactsController } from "./admin-contacts.controller";
import type { AuthenticateMiddleware } from "../../../shared/middleware/authenticate";
import type { AuthorizeMiddleware } from "../../../shared/middleware/authorize";
import { validate, validateQuery } from "../../../shared/middleware/validate";
import {
  adminCreateContactSchema,
  adminGetContactsStatsQuerySchema,
  adminListContactsQuerySchema,
  getContactTimelineQuerySchema,
  toggleContactDncSchema,
  updateContactNameSchema,
} from "./contact.schema";

export function buildAdminContactsRoutes(
  controller: AdminContactsController,
  authenticate: AuthenticateMiddleware,
  authorize: AuthorizeMiddleware,
): Router {
  const router = Router();

  router.use(authenticate.admin());
  router.use(authorize.platformAdmin());

  router.get(
    "/stats",
    validateQuery(adminGetContactsStatsQuerySchema),
    controller.stats,
  );

  router.get(
    "/",
    validateQuery(adminListContactsQuerySchema),
    controller.list,
  );

  router.post(
    "/",
    validate(adminCreateContactSchema),
    controller.create,
  );

  router.get(
    "/:id",
    validateQuery(getContactTimelineQuerySchema),
    controller.get,
  );

  router.patch(
    "/:id",
    validate(updateContactNameSchema),
    controller.updateName,
  );

  router.patch(
    "/:id/dnc",
    validate(toggleContactDncSchema),
    controller.toggleDnc,
  );

  return router;
}
