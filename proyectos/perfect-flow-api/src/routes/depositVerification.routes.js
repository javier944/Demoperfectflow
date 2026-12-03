import { rejectPaymentIdentityFields } from "../middlewares/paymentIdentity.auth.js";
/**
 * Rutas depositVerification.routes.js.
 * Conserva métodos, direcciones y orden de autenticación y autorización.
 */
import { Router } from "express";
import { registerProfile, registerVerifiedAccount, startAccountValidation, getAccountValidation } from "../controllers/depositVerification.controller.js";
import { clientApiKey } from "../middlewares/clientApiKey.js";
import { requireCustomer, requireKycCustomer } from "../middlewares/requireCustomer.js";
import { manualVerificationAccountButton } from "../controllers/withdrawalPortal.controller.js";
const router = Router();
router.post("/accounts/profile", clientApiKey, requireKycCustomer, registerProfile);
router.post("/accounts/manual-verification", clientApiKey, requireCustomer, manualVerificationAccountButton);
router.post("/accounts/verified", clientApiKey, requireCustomer, rejectPaymentIdentityFields, registerVerifiedAccount);
router.post("/accounts/validation", clientApiKey, requireCustomer, rejectPaymentIdentityFields, startAccountValidation);
router.get("/accounts/validation/:trackingCode", clientApiKey, getAccountValidation);
export default router;
