import { Router } from "express";
import type { AppContainer } from "./container";
import { buildTenantAuthRoutes } from "../modules/auth/presentation/tenant-auth.routes";
import { buildAdminAuthRoutes } from "../modules/auth/presentation/admin-auth.routes";
import { buildTenantAssistantRoutes } from "../modules/assistants/presentation/tenant-assistant.routes";
import { buildAdminAssistantRoutes } from "../modules/assistants/presentation/admin-assistant.routes";
import { buildTenantWorkspaceRoutes } from "../modules/tenants/presentation/tenant-workspace.routes";
import { buildAdminTenantRoutes } from "../modules/tenants/presentation/admin-tenant.routes";
import { buildTenantCampaignRoutes } from "../modules/campaigns/presentation/tenant-campaign.routes";
import { buildAdminCampaignRoutes } from "../modules/campaigns/presentation/admin-campaign.routes";
import { buildTenantLeadRoutes } from "../modules/leads/presentation/tenant-lead.routes";
import { buildAdminLeadRoutes } from "../modules/leads/presentation/admin-lead.routes";
import { buildTenantContactsRoutes } from "../modules/contacts/presentation/tenant-contacts.routes";
import { buildAdminContactsRoutes } from "../modules/contacts/presentation/admin-contacts.routes";
import { buildTenantCallRoutes } from "../modules/calls/presentation/tenant-call.routes";
import { buildTenantOutboundCallRoutes } from "../modules/calls/presentation/tenant-outbound-call.routes";
import { buildAdminCallRoutes } from "../modules/calls/presentation/admin-call.routes";
import { buildTenantDashboardRoutes } from "../modules/dashboard/presentation/tenant-dashboard.routes";
import { buildAdminDashboardRoutes } from "../modules/dashboard/presentation/admin-dashboard.routes";
import { buildTenantUserRoutes } from "../modules/users/presentation/tenant-user.routes";
import { buildAdminBatchRoutes } from "../modules/batches/presentation/admin-batch.routes";
import { buildAdminPlanRoutes } from "../modules/plans/presentation/admin-plan.routes";
import { buildTenantPlanRoutes } from "../modules/plans/presentation/tenant-plan.routes";
import { buildAdminBolnaApiKeyRoutes } from "../modules/bolna-api-keys/presentation/admin-bolna-api-key.routes";
import { buildAdminSarvamApiKeyRoutes } from "../modules/sarvam-api-keys/presentation/admin-sarvam-api-key.routes";
import { buildTenantPaymentRoutes } from "../modules/payments/presentation/tenant-payment.routes";
import { buildTenantWalletRoutes } from "../modules/wallet/presentation/tenant-wallet.routes";
import {
  buildAdminInviteRoutes,
  buildPublicInviteRoutes,
} from "../modules/invites/presentation/invite.routes";
import { buildAdminWalletRoutes } from "../modules/wallet/presentation/admin-wallet.routes";
import { buildAdminPaymentRoutes } from "../modules/payments/presentation/admin-payment.routes";
import { buildAdminUserRoutes } from "../modules/users/presentation/admin-user.routes";
import { buildAdminPlatformAgentRoutes } from "../modules/platform-agents/presentation/admin-platform-agent.routes";
import { buildAdminExtractionRoutes } from "../modules/extractions/presentation/admin-extraction.routes";
import { buildAdminIndustryPackRoutes } from "../modules/industry-packs/presentation/admin-industry-pack.routes";
import { buildInboundCallerMatchRoutes } from "../modules/calls/presentation/inbound-caller-match.routes";
import { buildAdminClassifierRoutes } from "../modules/classifier/presentation/admin-classifier.routes";
import { buildTenantClassifierRoutes } from "../modules/classifier/presentation/tenant-classifier.routes";
import { buildAdminPhoneNumberRoutes } from "../modules/phone-numbers/presentation/admin-phone-number.routes";
import { buildTenantPhoneNumberRoutes } from "../modules/phone-numbers/presentation/tenant-phone-number.routes";
import { buildTenantContactRoutes } from "../modules/contact/presentation/contact.routes";
import { buildPublicContactRoutes } from "../modules/contact/presentation/public-contact.routes";
import { buildTenantApiKeyRoutes } from "../modules/tenant-api-keys/presentation/tenant-api-key.routes";
import { buildTenantInvitationRoutes } from "../modules/team-invitations/presentation/tenant-invitation.routes";
import { buildPublicInvitationRoutes } from "../modules/team-invitations/presentation/public-invitation.routes";
import {
  teamInviteWriteLimiter,
  teamInvitePreviewLimiter,
  teamInviteAcceptLimiter,
} from "../shared/middleware/rate-limiters";

export function buildRoutes(c: AppContainer): Router {
  const router = Router();

  router.get("/health", (_req, res) => {
    res.json({
      status: "OK",
      service: "Lead Qualification API",
      version: "1.0.0",
      timestamp: new Date().toISOString(),
    });
  });

  // ── Tenant API v1 (Scoped workspace actions) ─────────────────────────────
  router.use(
    "/v1/auth",
    buildTenantAuthRoutes(c.auth.tenantController, c.authenticate),
  );

  router.use(
    "/v1/auth/owner-invites",
    buildPublicInviteRoutes(c.invites.publicController),
  );

  // ── Public Contact API ──────────────────────────────────────────────────
  router.use(
    "/v1/public/contact",
    buildPublicContactRoutes(c.contact.publicController),
  );

  // ── Authenticated Tenant Contact API ─────────────────────────────────────
  router.use(
    "/v1/contact",
    buildTenantContactRoutes(c.contact.tenantController, c.authenticate),
  );

  router.use(
    "/v1/assistants",
    buildTenantAssistantRoutes(c.assistants.tenantController, c.authenticate),
  );
  router.use("/v1/sarvam-agents", c.sarvamAgents.buildTenantRoutes());

  router.use(
    "/v1/campaigns",
    buildTenantCampaignRoutes(
      c.campaigns.tenantController,
      c.batches.tenantController,
      c.authenticate,
      c.authorize,
      c.enforceTenantVerification,
      c.calls.reviewController,
    ),
  );
  router.use(
    "/v1/contacts",
    buildTenantContactsRoutes(
      c.contacts.tenantController,
      c.authenticate,
      c.authorize,
    ),
  );
  router.use(
    "/v1/leads",
    buildTenantLeadRoutes(
      c.leads.tenantController,
      c.authenticate,
      c.authorize,
    ),
  );
  router.use(
    "/v1/calls",
    buildTenantCallRoutes(
      c.calls.tenantController,
      c.authenticate,
      c.authorize,
      c.calls.reviewController,
    ),
  );

  router.use(
    "/v1/public/inbound",
    buildInboundCallerMatchRoutes(c.calls.inboundCallerController),
  );

  router.use(
    "/v1/public/outbound",
    buildTenantOutboundCallRoutes(
      c.calls.outboundCallController,
      c.tenantApiKeyAuth,
    ),
  );

  router.use(
    "/v1/dashboard",
    buildTenantDashboardRoutes(c.dashboard.tenantController, c.authenticate),
  );
  router.use(
    "/v1/users",
    buildTenantUserRoutes(
      c.users.tenantController,
      c.authenticate,
      c.authorize,
    ),
  );
  // Team invitations — nested under the current workspace. Mounted BEFORE the
  // general tenant workspace router; guards are per-route so other `/current`
  // paths still fall through to the workspace router below.
  router.use(
    "/v1/tenants/current",
    buildTenantInvitationRoutes(
      c.teamInvitations.tenantController,
      c.authenticate,
      c.authorize,
      teamInviteWriteLimiter,
    ),
  );

  // Public invite-link endpoints (optional auth, rate limited).
  router.use(
    "/v1/invitations",
    buildPublicInvitationRoutes(
      c.teamInvitations.publicController,
      c.authenticate,
      teamInvitePreviewLimiter,
      teamInviteAcceptLimiter,
    ),
  );

  router.use(
    "/v1/tenants",
    buildTenantWorkspaceRoutes(
      c.tenants.workspaceController,
      c.authenticate,
      c.authorize,
    ),
  );

  router.use(
    "/v1/plans",
    buildTenantPlanRoutes(c.plans.tenantController, c.authenticate),
  );

  router.use(
    "/v1/wallet",
    buildTenantWalletRoutes(c.wallet.tenantController, c.authenticate),
  );

  router.use(
    "/v1/payments",
    buildTenantPaymentRoutes(c.payments.tenantController, c.authenticate),
  );

  router.use(
    "/v1/classifier",
    buildTenantClassifierRoutes(c.classifier.tenantController, c.authenticate),
  );

  router.use(
    "/v1/phone-numbers",
    buildTenantPhoneNumberRoutes(
      c.phoneNumbers.tenantController,
      c.authenticate,
    ),
  );

  router.use(
    "/v1/api-keys",
    buildTenantApiKeyRoutes(
      c.tenantApiKeys.controller,
      c.authenticate,
      c.authorize,
    ),
  );

  // ── Admin API v1  ──────────────────────
  router.use(
    "/v1/admin/auth",
    buildAdminAuthRoutes(c.auth.adminController, c.authenticate),
  );
  router.use(
    "/v1/admin/invites",
    buildAdminInviteRoutes(
      c.invites.adminController,
      c.authenticate,
      c.authorize,
    ),
  );
  router.use(
    "/v1/admin/tenants",
    buildAdminTenantRoutes(
      c.tenants.adminController,
      c.authenticate,
      c.authorize,
    ),
  );
  router.use(
    "/v1/admin/assistants",
    buildAdminAssistantRoutes(
      c.assistants.adminController,
      c.authenticate,
      c.authorize,
    ),
  );

  router.use(
    "/v1/admin/platform-agents",
    buildAdminPlatformAgentRoutes(
      c.platformAgents.adminController,
      c.authenticate,
      c.authorize,
    ),
  );

  router.use(
    "/v1/admin/extractions",
    buildAdminExtractionRoutes(
      c.extractions.adminController,
      c.authenticate,
      c.authorize,
    ),
  );

  router.use(
    "/v1/admin/industry-packs",
    buildAdminIndustryPackRoutes(
      c.industryPacks.adminController,
      c.authenticate,
      c.authorize,
    ),
  );

  router.use(
    "/v1/admin/classifier",
    buildAdminClassifierRoutes(
      c.classifier.adminController,
      c.authenticate,
      c.authorize,
    ),
  );

  router.use(
    "/v1/admin/dashboard",
    buildAdminDashboardRoutes(
      c.dashboard.adminController,
      c.authenticate,
      c.authorize,
    ),
  );
  router.use(
    "/v1/admin/campaigns",
    buildAdminCampaignRoutes(
      c.campaigns.adminController,
      c.authenticate,
      c.authorize,
    ),
  );
  router.use(
    "/v1/admin/batches",
    buildAdminBatchRoutes(
      c.batches.adminController,
      c.authenticate,
      c.authorize,
    ),
  );
  router.use(
    "/v1/admin/contacts",
    buildAdminContactsRoutes(
      c.contacts.adminController,
      c.authenticate,
      c.authorize,
    ),
  );
  router.use(
    "/v1/admin/leads",
    buildAdminLeadRoutes(c.leads.adminController, c.authenticate, c.authorize),
  );
  router.use(
    "/v1/admin/calls",
    buildAdminCallRoutes(c.calls.adminController, c.authenticate, c.authorize),
  );
  router.use(
    "/v1/admin/plans",
    buildAdminPlanRoutes(c.plans.adminController, c.authenticate, c.authorize),
  );
  router.use(
    "/v1/admin/bolna-keys",
    buildAdminBolnaApiKeyRoutes(
      c.bolnaApiKeys.adminController,
      c.authenticate,
      c.authorize,
    ),
  );

  router.use("/v1/admin/sarvam-agents", c.sarvamAgents.buildAdminRoutes());
  
  router.use(
    "/v1/admin/sarvam-api-keys",
    buildAdminSarvamApiKeyRoutes(
      c.sarvamApiKeys.adminController,
      c.authenticate,
      c.authorize,
    ),
  );

  router.use(
    "/v1/admin/wallet",
    buildAdminWalletRoutes(
      c.wallet.adminController,
      c.authenticate,
      c.authorize,
    ),
  );

  router.use(
    "/v1/admin/payments",
    buildAdminPaymentRoutes(
      c.payments.adminController,
      c.authenticate,
      c.authorize,
    ),
  );

  router.use(
    "/v1/admin/users",
    buildAdminUserRoutes(c.users.adminController, c.authenticate, c.authorize),
  );

  router.use(
    "/v1/admin/phone-numbers",
    buildAdminPhoneNumberRoutes(
      c.phoneNumbers.adminController,
      c.authenticate,
      c.authorize,
    ),
  );

  return router;
}
