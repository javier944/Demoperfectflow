import {
    getCompanyWithdrawalRisk,
    previewCompanyWithdrawalRisk,
} from "../controllers/withdrawalRisk.controller.js";
import {
    getCompanyRateHistory,
    getRetiredExchangeRates,
    rejectExchangeRateChange,
    getCompanyUserLimit,
    updateCompanyUserLimit,
} from "../controllers/companySettings.controller.js";
import { rejectLegacyCommercialOperation } from "../controllers/billing.controller.js";
import {
    getBillingClosings,
    closeBillingMonth,
    getBillingAccount,
    payBillingClosing,
} from "../controllers/billing.controller.js";
import { Router } from "express";
import { readDeployment, readDeploymentSuggestions, saveDeployment, generateDeploymentSecrets, prepareMerchantInstallation } from "../controllers/merchantDeployment.controller.js";
import {
    getBackofficeSuperadmin,
    createBackofficeSuperadmin,
} from "../controllers/backofficeSuperadmin.controller.js";
import {
    getBackofficeSecretStatus,
    generateBackofficeSecrets,
    provisionOperatorAssertionSecret,
    retryOperatorAssertionActivation,
    retryBackofficeActivation,
    revokeBackofficeBridge,
} from "../controllers/backofficeSecrets.controller.js";
import {
    getCompanyProvisioning,
    updateCompanyProvisioning,
} from "../controllers/provisioning.controller.js";
import { protectPage, allowRoles } from "../middlewares/auth.js";
import {
    listCompanies,
    createCompany,
    updateCompany,
    issueCompanyCredential,
    companyReport,
} from "../controllers/companies.controller.js";
import {
    getProcessorPermissions,
    setProcessorPermission,
    getBillingRates,
    setBillingRate,
    previewBilling,
} from "../controllers/commercialConfig.controller.js";
const router = Router();
router.use(protectPage);
router.post("/:clientId/installation/prepare", allowRoles("admin"), prepareMerchantInstallation);
router.get("/:clientId/deployment/suggestions", allowRoles("admin"), readDeploymentSuggestions);
router.get("/:clientId/deployment", allowRoles("admin"), readDeployment);
router.put("/:clientId/deployment", allowRoles("admin"), saveDeployment);
router.post("/:clientId/deployment/secrets", allowRoles("admin"), generateDeploymentSecrets);
router.post(
    "/:clientId/risk-policy/preview",
    allowRoles("admin", "moderator", "auditor"),
    previewCompanyWithdrawalRisk,
);
router.get("/:clientId/risk-policy", allowRoles("admin", "moderator", "auditor"), getCompanyWithdrawalRisk);
router.get("/", allowRoles("admin", "moderator", "auditor"), listCompanies);
router.post("/", allowRoles("admin"), createCompany);
router.patch("/:clientId", allowRoles("admin"), updateCompany);
router.post("/:clientId/credentials", allowRoles("admin"), issueCompanyCredential);
router.get("/:clientId/backoffice-secrets", allowRoles("admin"), getBackofficeSecretStatus);
router.post("/:clientId/backoffice-secrets", allowRoles("admin"), generateBackofficeSecrets);
router.post("/:clientId/backoffice-secrets/operator-assertion", allowRoles("admin"), provisionOperatorAssertionSecret);
router.post("/:clientId/backoffice-secrets/operator-assertion/activate", allowRoles("admin"), retryOperatorAssertionActivation);
router.post("/:clientId/backoffice-secrets/activate", allowRoles("admin"), retryBackofficeActivation);
router.post("/:clientId/backoffice-secrets/revoke", allowRoles("admin"), revokeBackofficeBridge);
router.get("/:clientId/backoffice-superadmin", allowRoles("admin"), getBackofficeSuperadmin);
router.post("/:clientId/backoffice-superadmin", allowRoles("admin"), createBackofficeSuperadmin);
router.get("/:clientId/provisioning", allowRoles("admin", "moderator", "auditor"), getCompanyProvisioning);
router.put("/:clientId/provisioning", allowRoles("admin"), updateCompanyProvisioning);
router.get("/:clientId/processors", allowRoles("admin", "moderator", "auditor"), getProcessorPermissions);
router.put("/:clientId/processors", allowRoles("admin"), setProcessorPermission);
router.get("/:clientId/billing-rates", allowRoles("admin", "moderator", "auditor"), getBillingRates);
router.put("/:clientId/billing-rates", allowRoles("admin"), setBillingRate);
// Contratos comerciales adicionales: exclusivos de Enterprise.
router.get(
    "/:clientId/billing-rates/history",
    allowRoles("admin", "moderator", "auditor"),
    getCompanyRateHistory,
);
router.get("/:clientId/exchange-rates", allowRoles("admin", "moderator", "auditor"), getRetiredExchangeRates);
router.post("/:clientId/exchange-rates", allowRoles("admin"), rejectExchangeRateChange);
// Facturación mensual simple: consultar, cerrar y confirmar el pago.
router.get("/:clientId/billing-closings", allowRoles("admin", "moderator", "auditor"), getBillingClosings);
router.post("/:clientId/billing-closings", allowRoles("admin"), closeBillingMonth);
router.get("/:clientId/billing-account", allowRoles("admin", "moderator", "auditor"), getBillingAccount);
router.post("/:clientId/billing-closings/:closingId/paid", allowRoles("admin"), payBillingClosing);
// Contratos antiguos retirados. Un 410 evita escrituras accidentales con una colección Postman anterior.
router.post(
    "/:clientId/billing-closings/:closingId/statements",
    allowRoles("admin"),
    rejectLegacyCommercialOperation,
);
router.get(
    "/:clientId/billing-statements/:statementId/payments",
    allowRoles("admin", "moderator", "auditor"),
    rejectLegacyCommercialOperation,
);
router.post(
    "/:clientId/billing-statements/:statementId/sync",
    allowRoles("admin"),
    rejectLegacyCommercialOperation,
);
router.post(
    "/:clientId/billing-statements/:statementId/payments",
    allowRoles("admin"),
    rejectLegacyCommercialOperation,
);
router.get("/:clientId/user-limit", allowRoles("admin", "moderator", "auditor"), getCompanyUserLimit);
router.put("/:clientId/user-limit", allowRoles("admin"), updateCompanyUserLimit);
router.get("/:clientId/billing-preview", allowRoles("admin", "moderator", "auditor"), previewBilling);
router.get("/:clientId/reports/:report", allowRoles("admin", "moderator", "auditor"), companyReport);
export default router;
