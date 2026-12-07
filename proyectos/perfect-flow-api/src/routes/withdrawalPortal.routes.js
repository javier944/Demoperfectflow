/**
 * Rutas withdrawalPortal.routes.js.
 * Conserva métodos, direcciones y orden de autenticación y autorización.
 */
import { Router } from "express";
import { getPortalState, verifyPortalClabe, selectPortalAccount, confirmWithdrawalIdentity, validateWithdrawalRfc, startPortalNameReview } from "../controllers/withdrawalPortal.controller.js";
import { closeWithdrawalPortal } from "../controllers/sessionClose.controller.js";
import { authorizeWithdrawalPldPortal, createWithdrawalPldIdentity, openWithdrawalPldAwsCapture, getWithdrawalPldConsent, getWithdrawalPldExpedient, getWithdrawalPldIdentity,
    saveWithdrawalPldDeclarations, validateWithdrawalPldRfc } from "../controllers/withdrawalPldPortal.controller.js";
import { rateLimit } from "../middlewares/rateLimit.js";
import { completeWithdrawalPldProfile } from "../controllers/withdrawalPldProfile.controller.js";
const router = Router();
router.post("/:sessionId/close", closeWithdrawalPortal);
router.get("/:sessionId/state", getPortalState);
router.post("/:sessionId/verify-clabe", verifyPortalClabe);
router.post("/:sessionId/confirm-identity", confirmWithdrawalIdentity);
router.post("/:sessionId/validate-rfc", validateWithdrawalRfc);
router.post("/:sessionId/select-account", selectPortalAccount);
router.post("/:sessionId/name-review/start", rateLimit({ limit: 10, windowMs: 60000 }), startPortalNameReview);
const pldLimit = rateLimit({ limit: 120, windowMs: 60_000 });
router.get("/:sessionId/pld/consent", pldLimit, authorizeWithdrawalPldPortal, getWithdrawalPldConsent);
router.post("/:sessionId/pld/session", pldLimit, authorizeWithdrawalPldPortal, createWithdrawalPldIdentity);
router.get("/:sessionId/pld/session/:identitySessionId", pldLimit, authorizeWithdrawalPldPortal, getWithdrawalPldIdentity);
router.post("/:sessionId/pld/session/:identitySessionId/aws-credentials", rateLimit({ limit: 20, windowMs: 180000 }), authorizeWithdrawalPldPortal, openWithdrawalPldAwsCapture);
router.get("/:sessionId/pld/expedient", pldLimit, authorizeWithdrawalPldPortal, getWithdrawalPldExpedient);
router.post("/:sessionId/pld/rfc", pldLimit, authorizeWithdrawalPldPortal, validateWithdrawalPldRfc);
router.post("/:sessionId/pld/declarations", pldLimit, authorizeWithdrawalPldPortal, saveWithdrawalPldDeclarations);
router.post("/:sessionId/pld/profile", pldLimit, authorizeWithdrawalPldPortal, completeWithdrawalPldProfile);
export default router;
