import { getPldConsent, createPldIdentitySession, getPldIdentitySession, savePldProfile, savePldDeclarations, getPldStatus, validatePldRfc } from "../controllers/pld.controller.js";
import { previewDemoRisk, readDemoRiskPolicy } from "../controllers/demoLab.controller.js";
import { getDemoLabResetScope, resetDemoCustomer, resetDemoLab } from "../controllers/demoCustomerReset.controller.js";
import { getPublicDemoReset, postPublicDemoReset } from "../controllers/publicDemoReset.controller.js";
import { listCustomerEvents } from "../controllers/processEvents.controller.js";
import { readQueryCustomerProfile } from "../middlewares/customerIdentity.middleware.js";
import { receiveWithdrawalPayment } from "../controllers/withdrawalRisk.controller.js";
import { rejectPaymentIdentityFields } from "../middlewares/paymentIdentity.auth.js";
/**
 * Rutas integration.routes.js.
 * Conserva métodos, direcciones y orden de autenticación y autorización.
 */
import { Router } from "express";
import { getCapabilities, createWithdrawalSession, getWithdrawalSession, getCustomerKycStatus, getAccountVerificationSession } from "../controllers/integration.controller.js";
import { evaluateStandaloneRisk } from "../controllers/standaloneRisk.controller.js";
import { createAccountVerificationSession } from "../controllers/accountVerificationPortal.controller.js";
import { clientApiKey } from "../middlewares/clientApiKey.js";
import { requireBackofficeOperator } from "../middlewares/requireBackofficeOperator.js";
import { requireCustomer, requireKycCustomer } from "../middlewares/requireCustomer.js";
import { calculateRfc, saveFiscalIdentity, getSharedDepositClabes } from "../controllers/identity.controller.js";
import { registerDeposit } from "../controllers/deposit.controller.js";
import { closeMerchantWithdrawal, closeMerchantVerification } from "../controllers/sessionClose.controller.js";
const router = Router();
router.get("/demo-lab/public/customer/reset", clientApiKey, getPublicDemoReset(true));
router.post("/demo-lab/public/customer/reset", clientApiKey, postPublicDemoReset(true));
router.get("/demo-lab/public/reset", clientApiKey, getPublicDemoReset(false));
router.post("/demo-lab/public/reset", clientApiKey, postPublicDemoReset(false));
router.post("/demo-lab/customer/reset", clientApiKey, resetDemoCustomer);
router.get("/demo-lab/reset", clientApiKey, getDemoLabResetScope);
router.post("/demo-lab/reset", clientApiKey, resetDemoLab);
router.post("/withdrawals/session/:sessionId/close", clientApiKey, closeMerchantWithdrawal);
router.post("/accounts/verification-session/:sessionId/close", clientApiKey, closeMerchantVerification);
router.get("/pld/consent", clientApiKey, getPldConsent);
router.post("/kyc/session", clientApiKey, requireKycCustomer, createPldIdentitySession);
router.get("/kyc/session/:sessionId", clientApiKey, getPldIdentitySession);
router.post("/pld/rfc", clientApiKey, requireKycCustomer, validatePldRfc);
router.post("/pld/profile", clientApiKey, requireKycCustomer, savePldProfile);
router.post("/pld/declarations", clientApiKey, requireKycCustomer, savePldDeclarations);
router.get("/pld/status/:websiteUsernameId", clientApiKey, getPldStatus);
router.get("/capabilities", clientApiKey, getCapabilities);
router.post("/risk-evaluations", clientApiKey, evaluateStandaloneRisk);
// El laboratorio consulta la política vigente del comercio configurado.
router.get("/demo-lab/risk/policy", clientApiKey, readDemoRiskPolicy);
router.post("/demo-lab/risk/preview", clientApiKey, previewDemoRisk);
router.post("/deposits", clientApiKey, requireCustomer, rejectPaymentIdentityFields, registerDeposit);
router.post("/rfc/calculate", clientApiKey, requireCustomer, calculateRfc);
router.post("/rfc/profile", clientApiKey, requireKycCustomer, saveFiscalIdentity);
router.get("/accounts/shared-deposit-clabes", clientApiKey, requireBackofficeOperator, getSharedDepositClabes);
router.get("/customers/:websiteUsernameId/kyc-status", clientApiKey, readQueryCustomerProfile, getCustomerKycStatus);
router.post("/withdrawals/session/:sessionId/payment", clientApiKey, receiveWithdrawalPayment);
router.post("/withdrawals/session", clientApiKey, requireCustomer, createWithdrawalSession);
router.get("/withdrawals/session/:sessionId", clientApiKey, getWithdrawalSession);
router.get("/accounts/verification-session/:sessionId", clientApiKey, getAccountVerificationSession);
router.post("/accounts/verification-session", clientApiKey, requireCustomer, createAccountVerificationSession);
router.get("/customers/:websiteUsernameId/events", clientApiKey, readQueryCustomerProfile, listCustomerEvents);
export default router;
