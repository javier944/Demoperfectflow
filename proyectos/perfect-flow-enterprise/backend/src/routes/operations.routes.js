import { getIndependentIdentityServices, saveIndependentIdentityServices } from "../controllers/identityServices.controller.js";
import { getMerchantProducts, saveMerchantProducts } from "../controllers/merchantProducts.controller.js";
import { getBillingProviderCosts, updateBillingProviderRate, applyBillingProviderReferences } from "../controllers/billingProviderCosts.controller.js";
import {
    getProviderServices,
    getValidationProviders,
    saveValidationProviders,
    getValidationProviderChanges,
    getIdentityProviders,
    saveIdentityProviders,
    getIdentityProviderChanges,
} from "../controllers/validationProviders.controller.js";
import { readCustomerRisk, getEnterpriseRiskAlerts } from "../controllers/withdrawalRisk.controller.js";
import {
    getMonitor,
    getMerchantActions,
    getAccountControls,
    getApiErrors,
} from "../controllers/monitor.controller.js";
import { Router } from "express";
import { authorizeReport } from "../middlewares/reportAccess.middleware.js";
import { allowRoles, allowRoleList } from "../middlewares/auth.js";
import {
    getAudit,
    getProcessors,
    updateProcessor,
} from "../controllers/admin.controller.js";
import {
    dashboard,
    getClients,
    getDeposits,
    getManualVerifications,
    getValidations,
    getWithdrawals,
    getBillingEvents,
    getAccounts,
    getClientActivity,
    reportNotFound,
    daily,
    sharedClabes,
    download,
    billingPreview,
} from "../controllers/reports.controller.js";
import {
    ROLES,
    REPORT_ROLES,
    FINANCE_ROLES,
} from "../config/roles.js";
const router = Router();
router.get("/api/provider-services", allowRoles(ROLES.ADMIN, ROLES.AUDITOR, ROLES.SYSTEMS), getProviderServices);
router.get("/api/identity-providers", allowRoles(ROLES.ADMIN, ROLES.AUDITOR, ROLES.SYSTEMS), getIdentityProviders);
router.get("/api/identity-providers/history", allowRoles(ROLES.ADMIN, ROLES.AUDITOR, ROLES.SYSTEMS), getIdentityProviderChanges);
router.put("/api/identity-providers", allowRoles(ROLES.ADMIN), saveIdentityProviders);
router.get("/api/identity-services", allowRoles(ROLES.ADMIN, ROLES.AUDITOR, ROLES.SYSTEMS), getIndependentIdentityServices);
router.put("/api/identity-services", allowRoles(ROLES.ADMIN), saveIndependentIdentityServices);
router.get("/api/merchant-products", allowRoles(ROLES.ADMIN, ROLES.AUDITOR, ROLES.SYSTEMS), getMerchantProducts);
router.put("/api/merchant-products", allowRoles(ROLES.ADMIN), saveMerchantProducts);
router.get("/api/validation-providers", allowRoles(ROLES.ADMIN, ROLES.AUDITOR, ROLES.SYSTEMS), getValidationProviders);
router.get("/api/validation-providers/history", allowRoles(ROLES.ADMIN, ROLES.AUDITOR, ROLES.SYSTEMS), getValidationProviderChanges);
router.put("/api/validation-providers", allowRoles(ROLES.ADMIN), saveValidationProviders);
router.get(
    "/api/risk/alerts",
    allowRoles(ROLES.ADMIN, ROLES.MODERATOR, ROLES.AUDITOR),
    getEnterpriseRiskAlerts,
);
/** Rutas operativas: app.js exige autenticación antes de montar este router. */
router.get("/api/billing/preview", allowRoleList(FINANCE_ROLES), billingPreview);
router.get("/api/billing/provider-costs", allowRoles(ROLES.ADMIN, ROLES.AUDITOR), getBillingProviderCosts);
router.put("/api/billing/provider-rates", allowRoles(ROLES.ADMIN), updateBillingProviderRate);
router.post("/api/billing/provider-rates/apply-references", allowRoles(ROLES.ADMIN), applyBillingProviderReferences);
router.get("/api/reports/dashboard", allowRoleList(REPORT_ROLES), dashboard);
router.get("/api/reports/daily", allowRoleList(FINANCE_ROLES.concat([ROLES.USER])), daily);
router.get("/api/reports/shared-clabes", allowRoleList(FINANCE_ROLES), sharedClabes);
router.get("/api/reports/:name/export", allowRoleList(FINANCE_ROLES), download);
router.get("/api/reports/clients", allowRoleList(REPORT_ROLES), authorizeReport, getClients);
router.get("/api/reports/deposits", allowRoleList(REPORT_ROLES), authorizeReport, getDeposits);
router.get(
    "/api/reports/manual_verifications",
    allowRoleList(REPORT_ROLES),
    authorizeReport,
    getManualVerifications,
);
router.get("/api/reports/validations", allowRoleList(REPORT_ROLES), authorizeReport, getValidations);
router.get("/api/reports/withdrawals", allowRoleList(REPORT_ROLES), authorizeReport, getWithdrawals);
router.get("/api/reports/billing", allowRoleList(REPORT_ROLES), authorizeReport, getBillingEvents);
router.get("/api/reports/accounts", allowRoleList(REPORT_ROLES), authorizeReport, getAccounts);
router.get(
    "/api/reports/activity_by_client",
    allowRoleList(REPORT_ROLES),
    authorizeReport,
    getClientActivity,
);
router.get("/api/reports/:name", allowRoleList(REPORT_ROLES), authorizeReport, reportNotFound);
// Consulta empresarial global de procesadores y registro de sus permisos.
router.get("/api/processors", allowRoles(ROLES.ADMIN, ROLES.MODERATOR, ROLES.AUDITOR), getProcessors);
router.put("/api/processors", allowRoles(ROLES.ADMIN), updateProcessor);
router.get("/api/audit", allowRoles(ROLES.ADMIN, ROLES.AUDITOR), getAudit);
router.get("/api/monitor/events", getMonitor);
router.get("/api/merchant-actions", allowRoles(ROLES.ADMIN, ROLES.AUDITOR), getMerchantActions);
router.get(
    "/api/account-controls",
    allowRoles(ROLES.ADMIN, ROLES.AUDITOR, ROLES.MODERATOR),
    getAccountControls,
);
router.get("/api/api-errors", allowRoles(ROLES.ADMIN, ROLES.AUDITOR), getApiErrors);
router.get("/api/risk/customers/:user/history", allowRoleList(REPORT_ROLES), readCustomerRisk);
export default router;
