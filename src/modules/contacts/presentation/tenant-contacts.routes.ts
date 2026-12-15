import { Router } from "express";
import type { TenantContactsController } from "./tenant-contact.controller";
import type { AuthenticateMiddleware } from "../../../shared/middleware/authenticate";
import type { AuthorizeMiddleware } from "../../../shared/middleware/authorize";
import { validate, validateQuery } from "../../../shared/middleware/validate";
import {
  createContactSchema,
  getContactsStatsQuerySchema,
  getContactTimelineQuerySchema,
  listContactsQuerySchema,
  toggleContactDncSchema,
  updateContactNameSchema,
} from "./contact.schema";

export function buildTenantContactsRoutes(
  controller: TenantContactsController,
  authenticate: AuthenticateMiddleware,
  authorize: AuthorizeMiddleware,
): Router {
  const router = Router();

  router.use(authenticate.tenant());

  // Fixed routes must be registered before parameterized /:id
  router.get(
    "/stats",
    validateQuery(getContactsStatsQuerySchema),
    controller.stats,
  );

  router.get("/", validateQuery(listContactsQuerySchema), controller.list);

  router.post(
    "/",
    authorize.tenantRoles("OWNER", "ADMIN"),
    validate(createContactSchema),
    controller.create,
  );

  router.get(
    "/:id",
    validateQuery(getContactTimelineQuerySchema),
    controller.get,
  );

  router.patch(
    "/:id",
    authorize.tenantRoles("OWNER", "ADMIN"),
    validate(updateContactNameSchema),
    controller.updateName,
  );

  router.patch(
    "/:id/dnc",
    authorize.tenantRoles("OWNER", "ADMIN"),
    validate(toggleContactDncSchema),
    controller.toggleDnc,
  );

  return router;
}
