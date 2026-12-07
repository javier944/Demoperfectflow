import { exportPldExpedient, listPldIdentitySessions, listPldExpedients, getPldExpedient, downloadPldEvidence, reviewPldExpedientDocument, savePldExpedientProfile, savePldExpedientDeclarations, reviewPldExpedientDeclarations } from "../controllers/pld.controller.js";
import { listIdentityCorrections, getIdentityCorrection, getIdentityCorrectionEvidence, decideIdentityCorrection } from "../controllers/identityCorrections.controller.js";
import { getBankIncidents, updateBankIncident } from "../controllers/bankIncident.controller.js";
import { previewMonitorDeletion, deleteMonitorEvents } from "../controllers/monitorDeletion.controller.js";
import {
    getMonitor,
    getMerchantActions,
    getAccountControls,
    setAccountControl,
} from "../controllers/monitor.controller.js";
import {
    previewWithdrawalRiskPolicy,
    getWithdrawalRiskHistory,
    getWithdrawalRiskPolicy,
    updateWithdrawalRiskPolicy,
    getWithdrawalRiskAlerts,
    acknowledgeWithdrawalRisk,
    attendWithdrawalAlert,
    decideWithdrawalRisk,
    revokeCustomerRiskAuthorization,
    refreshCustomerWithdrawalRisk,
    readCustomerRisk,
} from "../controllers/withdrawalRisk.controller.js";
import { Router } from "express";
import { authorizeReport } from "../middlewares/reportAccess.middleware.js";
import { getBillingAccount } from "../controllers/system.controller.js";
import { allowRoles, allowRoleList } from "../middlewares/auth.js";
import { getWithdrawalAlert, saveWithdrawalAlert } from "../controllers/withdrawalAlert.controller.js";
import {
    getProcessors,
    updateProcessor,
    updateVerification,
    getAudit,
    submitVerificationEvidence,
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
    DECISION_ROLES,
} from "../config/roles.js";
const router = Router();
router.get("/api/pld/identity-sessions", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.AUDITOR), listPldIdentitySessions);
router.get("/api/pld/expedients", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.AUDITOR), listPldExpedients);
router.get("/api/pld/expedients/:websiteUsernameId", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.AUDITOR), getPldExpedient);
router.get("/api/pld/expedients/:websiteUsernameId/export/:format", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.AUDITOR), exportPldExpedient);
router.get("/api/pld/expedients/:websiteUsernameId/files/:storageId", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.AUDITOR), downloadPldEvidence);
router.patch("/api/pld/expedients/:websiteUsernameId/documents/:documentId", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN), reviewPldExpedientDocument);
router.post("/api/pld/expedients/:websiteUsernameId/profile", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN), savePldExpedientProfile);
router.post("/api/pld/expedients/:websiteUsernameId/declarations", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN), savePldExpedientDeclarations);
router.post("/api/pld/expedients/:websiteUsernameId/declarations/review", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN), reviewPldExpedientDeclarations);
// Correcciones de identidad: lectura alineada con PLD (admin/superadmin/auditor) y resolución exclusiva para admin/superadmin con aserción firmada.
router.get("/api/identity-corrections", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.AUDITOR), listIdentityCorrections);
router.get("/api/identity-corrections/:correctionId", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.AUDITOR), getIdentityCorrection);
router.get("/api/identity-corrections/:correctionId/evidence", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.AUDITOR), getIdentityCorrectionEvidence);
router.patch("/api/identity-corrections/:correctionId/decision", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN), decideIdentityCorrection);
// La configuración y las decisiones se autorizan aquí, antes de usar el canal interno.
router.get(
    "/api/risk/withdrawals",
    allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.MODERATOR, ROLES.AUDITOR),
    getWithdrawalRiskHistory,
);
router.post(
    "/api/risk/policy/preview",
    allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.MODERATOR, ROLES.AUDITOR),
    previewWithdrawalRiskPolicy,
);
router.get(
    "/api/risk/policy",
    allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.MODERATOR, ROLES.AUDITOR),
    getWithdrawalRiskPolicy,
);
router.put("/api/risk/policy", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN), updateWithdrawalRiskPolicy);
router.get(
    "/api/risk/alerts",
    allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.MODERATOR, ROLES.AUDITOR),
    getWithdrawalRiskAlerts,
);
router.patch(
    "/api/risk/alerts/:id/acknowledge",
    allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.MODERATOR, ROLES.AUDITOR),
    acknowledgeWithdrawalRisk,
);
router.patch(
    "/api/risk/alerts/:id/attend",
    allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.MODERATOR),
    attendWithdrawalAlert,
);
router.patch(
    "/api/risk/withdrawals/:sessionId/decision",
    allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.MODERATOR),
    decideWithdrawalRisk,
);

/** Rutas operativas: app.js exige autenticación antes de montar este router. */
// Alerta interna y de solo lectura operativa: no actúa sobre el popup del cliente.
router.get("/api/settings/withdrawal-alert", allowRoleList(REPORT_ROLES), getWithdrawalAlert);
router.put("/api/settings/withdrawal-alert", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN), saveWithdrawalAlert);
router.get("/api/billing/preview", allowRoleList(FINANCE_ROLES), billingPreview);
router.get("/api/billing/account", allowRoleList(FINANCE_ROLES), getBillingAccount);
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
router.get("/api/processors", allowRoleList(DECISION_ROLES.concat([ROLES.AUDITOR])), getProcessors);
router.put("/api/processors", allowRoles(ROLES.ADMIN), updateProcessor);
router.patch("/api/verifications/:id/decision", allowRoleList(DECISION_ROLES), updateVerification);
router.patch("/api/verifications/:id/evidence", allowRoleList(DECISION_ROLES), submitVerificationEvidence);
router.get("/api/audit", allowRoles(ROLES.SUPERADMIN, ROLES.ADMIN, ROLES.AUDITOR), getAudit);
router.post("/api/monitor/events/delete-preview", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN), previewMonitorDeletion);
router.delete("/api/monitor/events", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN), deleteMonitorEvents);
router.post("/api/risk/withdrawals/:sessionId/refresh", allowRoleList(DECISION_ROLES), refreshCustomerWithdrawalRisk);
router.patch("/api/risk/authorizations/:id/revoke", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN), revokeCustomerRiskAuthorization);
router.get("/api/monitor/events", getMonitor);
// Alertas técnicas informativas. No intervienen en decisiones bancarias.
router.get("/api/monitor/bank-incidents", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.MODERATOR, ROLES.AUDITOR), getBankIncidents);
router.patch("/api/monitor/bank-incidents/:eventId/:action", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.MODERATOR), updateBankIncident);
router.get(
    "/api/merchant-actions",
    allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.AUDITOR),
    getMerchantActions,
);
router.get(
    "/api/account-controls",
    allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.AUDITOR, ROLES.MODERATOR),
    getAccountControls,
);
router.put("/api/account-controls", allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN), setAccountControl);
router.get(
    "/api/risk/customers/:user/history",
    allowRoles(ROLES.ADMIN, ROLES.SUPERADMIN, ROLES.MODERATOR, ROLES.AUDITOR),
    readCustomerRisk,
);
export default router;
