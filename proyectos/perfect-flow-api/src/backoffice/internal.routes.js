import { reviewPldDocument } from "../controllers/pldDocument.controller.js";
import { listPldIdentitySessions, listPldCases, getPldCase, getPldFile, attachMerchantPldCustomer, savePldProfile, savePldDeclarations, reviewPldDeclarations } from "../controllers/pld.controller.js";
import { listBankIncidents, markBankIncident } from "../controllers/bankIncident.controller.js";
import { revokeCustomerRiskAuthorization, refreshCustomerWithdrawalRisk } from "../controllers/riskAuthorization.controller.js";
import { previewMonitorDeletion, deleteMonitorEvents } from "../controllers/monitorDeletion.controller.js";
import { getProviderServices } from "../controllers/providerServices.controller.js";
import { getBankProviderPolicy, updateBankProviderPolicy, getBankProviderPolicyHistory } from "../controllers/bankProviderPolicy.controller.js";
import { getIdentityProviderPolicy, updateIdentityProviderPolicy, getIdentityProviderPolicyHistory } from "../controllers/identityProviderPolicy.controller.js";
import { getConnectionScope, getInstallationStatus } from "../controllers/installation.controller.js";
import { listInternalEvents, listApiErrors } from "../controllers/processEvents.controller.js";
import { importMerchantAction, readMerchantActions, readBankAccountControls, updateBankAccountControl } from "../controllers/merchantActions.controller.js";
import { requireMerchantAction } from "../middlewares/merchantAction.middleware.js";
import { simulateRiskPolicy, readRiskWithdrawals, customerRiskHistory, readRiskPolicy, updateRiskPolicy, readRiskAlerts, markRiskAlert, attendAlert, resolveRiskReview } from "../controllers/withdrawalRisk.controller.js";
import { enforceMerchantScope } from "../middlewares/merchantScope.middleware.js";
import { upsertBridgeCredential, upsertOperatorAssertionCredential, revokeBridgeCredential, upsertMerchantCredential, revokeMerchantCredential, setProcessorPermission, listProcessorPermissions, decideVerification, getSharedClabes } from "../controllers/backofficeInternal.controller.js";
import { Router } from "express";
import { getBillingClassification } from "../controllers/billingReport.controller.js";
import { requireBridgeAdmin, requireInfrastructure, requireInternalBackoffice } from "./internalAuth.js";
import { getStandaloneIdentityPolicy, putStandaloneIdentityPolicy } from "../controllers/standaloneIdentity.controller.js";
import { getMerchantProducts, putMerchantProducts } from "../controllers/merchantProductPolicy.controller.js";
import { listIdentityCorrectionsController, getIdentityCorrectionController, getIdentityCorrectionEvidenceController, decideIdentityCorrectionController } from "../controllers/identityCorrection.controller.js";
const router = Router();
router.get("/installation/status", requireBridgeAdmin, getInstallationStatus);
// An individual Backoffice may never use a request body or query to switch tenants.

/**
 * Rechaza solicitudes que intentan operar fuera del comercio permitido.
 */

// 1. Only Enterprise, using the infrastructure secret, provisions bridge credentials.
router.put("/bridge-credentials/:clientId", requireBridgeAdmin, upsertBridgeCredential);
router.put("/bridge-credentials/:clientId/operator-assertion", requireBridgeAdmin, upsertOperatorAssertionCredential);
router.delete("/bridge-credentials/:clientId", requireBridgeAdmin, revokeBridgeCredential);
// 2. All other routes require either an infrastructure secret or an active merchant key.
router.use(requireInternalBackoffice);
router.get("/connection", getConnectionScope);
router.get("/pld/identity-sessions", enforceMerchantScope, listPldIdentitySessions);
router.get("/pld/expedients", enforceMerchantScope, listPldCases);
router.get("/pld/expedients/:websiteUsernameId", enforceMerchantScope, getPldCase);
router.get("/pld/expedients/:websiteUsernameId/files/:storageId", enforceMerchantScope, getPldFile);
router.post("/pld/expedients/:websiteUsernameId/profile", enforceMerchantScope, requireMerchantAction, attachMerchantPldCustomer, savePldProfile);
router.post("/pld/expedients/:websiteUsernameId/declarations", enforceMerchantScope, requireMerchantAction, attachMerchantPldCustomer, savePldDeclarations);
router.post("/pld/expedients/:websiteUsernameId/declarations/review", enforceMerchantScope, requireMerchantAction, attachMerchantPldCustomer, reviewPldDeclarations);
router.patch("/pld/expedients/:websiteUsernameId/documents/:documentId", enforceMerchantScope, requireMerchantAction, reviewPldDocument);
// La configuración global no puede consultarse ni cambiarse desde credenciales de un comercio.
router.get("/provider-services", requireInfrastructure, getProviderServices);
router.get("/validation-providers", requireInfrastructure, getBankProviderPolicy);
router.put("/validation-providers", requireInfrastructure, updateBankProviderPolicy);
router.get("/validation-providers/history", requireInfrastructure, getBankProviderPolicyHistory);
router.get("/identity-services", requireInfrastructure, getStandaloneIdentityPolicy);
router.put("/identity-services", requireInfrastructure, putStandaloneIdentityPolicy);
router.get("/merchant-products", requireInfrastructure, getMerchantProducts);
router.put("/merchant-products", requireInfrastructure, putMerchantProducts);
router.get("/identity-providers", requireInfrastructure, getIdentityProviderPolicy);
router.put("/identity-providers", requireInfrastructure, updateIdentityProviderPolicy);
router.get("/identity-providers/history", requireInfrastructure, getIdentityProviderPolicyHistory);
// 3. Only infrastructure can issue commercial API keys and manage permissions.
router.put("/credentials/:clientId", requireInfrastructure, upsertMerchantCredential);
router.delete("/credentials/:clientId", requireInfrastructure, revokeMerchantCredential);
router.put("/processors", requireInfrastructure, setProcessorPermission);
// Clasificación en tiempo de lectura: no crea ni modifica billingEvents.
router.get("/billing-events", enforceMerchantScope, getBillingClassification);
// 4. Tenant-limited Backoffice reads and evidence-based verification decisions.
router.get("/processors", enforceMerchantScope, listProcessorPermissions);
router.patch("/verifications/:verificationId/decision", enforceMerchantScope, requireMerchantAction, decideVerification);
router.get("/identity-corrections", enforceMerchantScope, listIdentityCorrectionsController);
router.get("/identity-corrections/:correctionId", enforceMerchantScope, getIdentityCorrectionController);
router.get("/identity-corrections/:correctionId/evidence", enforceMerchantScope, getIdentityCorrectionEvidenceController);
router.patch("/identity-corrections/:correctionId/decision", enforceMerchantScope, requireMerchantAction, decideIdentityCorrectionController);
router.get("/shared-clabes", enforceMerchantScope, getSharedClabes);
// El backend administrativo fija comercio y operador después de comprobar sus permisos.
router.post("/risk/policy/preview", enforceMerchantScope, simulateRiskPolicy);
router.get("/risk/policy", enforceMerchantScope, readRiskPolicy);
router.put("/risk/policy", enforceMerchantScope, requireMerchantAction, updateRiskPolicy);
router.get("/risk/withdrawals", enforceMerchantScope, readRiskWithdrawals);
router.post("/risk/withdrawals/:sessionId/refresh", enforceMerchantScope, requireMerchantAction, refreshCustomerWithdrawalRisk);
router.patch("/risk/authorizations/:id/revoke", enforceMerchantScope, requireMerchantAction, revokeCustomerRiskAuthorization);
router.get("/risk/customers/:user/history", enforceMerchantScope, customerRiskHistory);
router.get("/risk/alerts", enforceMerchantScope, readRiskAlerts);
router.patch("/risk/alerts/:id/acknowledge", enforceMerchantScope, requireMerchantAction, markRiskAlert);
router.patch("/risk/alerts/:id/attend", enforceMerchantScope, requireMerchantAction, attendAlert);
router.patch("/risk/withdrawals/:sessionId/decision", enforceMerchantScope, requireMerchantAction, resolveRiskReview);
router.post("/actions/import", enforceMerchantScope, requireMerchantAction, importMerchantAction);
router.get("/actions", enforceMerchantScope, readMerchantActions);
router.get("/account-controls", enforceMerchantScope, readBankAccountControls);
router.put("/account-controls", enforceMerchantScope, requireMerchantAction, updateBankAccountControl);
router.post("/monitor/events/delete-preview", enforceMerchantScope, requireMerchantAction, previewMonitorDeletion);
router.delete("/monitor/events", enforceMerchantScope, requireMerchantAction, deleteMonitorEvents);
router.get("/monitor/events", enforceMerchantScope, listInternalEvents);
router.get("/monitor/bank-incidents", enforceMerchantScope, requireMerchantAction, listBankIncidents);
router.patch("/monitor/bank-incidents/:eventId/:action", enforceMerchantScope, requireMerchantAction, markBankIncident);
router.get("/reports/errors", requireInfrastructure, listApiErrors);
export default router;
