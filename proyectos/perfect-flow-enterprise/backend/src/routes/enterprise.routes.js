import { getDemoInstallation, generateDemoInstallation } from "../controllers/demoInstallation.controller.js";
import { getEnterpriseLeads, exportEnterpriseLeads } from "../controllers/enterpriseLeads.controller.js";
import {
    getMonthlyBillingJobs,
    executeMonthlyBilling,
    getEnterpriseBillingSummary,
    getEnterpriseClientSummary,
} from "../controllers/enterpriseBilling.controller.js";
import {
    registerPortalUser,
    signInPortal,
    getPortalIdentity,
    listPortalRequests,
    reviewPortalRequest,
} from "../controllers/enterpriseAccess.controller.js";
import { limitAccess } from "../middlewares/portalAccess.middleware.js";
import { Router } from "express";
import { createInfrastructureSecrets } from "../controllers/infrastructureSecrets.controller.js";
import { protectPage, allowRoles } from "../middlewares/auth.js";
const router = Router();
// Registro público: nunca se aprueba por sí mismo.
router.post("/access/register", limitAccess, registerPortalUser);
router.post("/access/login", limitAccess, signInPortal);
router.get("/access/me", getPortalIdentity);
router.use(protectPage);
router.get("/demo/installation", allowRoles("admin"), getDemoInstallation);
router.post("/demo/installation", allowRoles("admin"), generateDemoInstallation);
router.post("/secrets/generate", allowRoles("admin"), createInfrastructureSecrets);
router.get("/access/requests", allowRoles("admin", "moderator", "auditor"), listPortalRequests);
router.patch("/access/requests/:id", allowRoles("admin"), reviewPortalRequest);
router.get("/billing/monthly-jobs", allowRoles("admin", "moderator", "auditor"), getMonthlyBillingJobs);
router.post("/billing/run-monthly", allowRoles("admin"), executeMonthlyBilling);
router.get("/billing/summary", allowRoles("admin", "moderator", "auditor"), getEnterpriseBillingSummary);
router.get("/clients/summary", allowRoles("admin", "moderator", "auditor"), getEnterpriseClientSummary);
router.get("/leads", allowRoles("admin", "moderator", "marketing", "auditor"), getEnterpriseLeads);
router.get("/leads/export", allowRoles("admin", "moderator", "marketing", "auditor"), exportEnterpriseLeads);
export default router;
