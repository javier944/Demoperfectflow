/**
 * Rutas accountVerificationPortal.routes.js.
 * Conserva métodos, direcciones y orden de autenticación y autorización.
 */
import { Router } from "express";
import { getAccountVerificationPortalState, verifyAccountFromPortal } from "../controllers/accountVerificationPortal.controller.js";
import { closeVerificationPortal } from "../controllers/sessionClose.controller.js";
const router = Router();
router.post("/:sessionId/close", closeVerificationPortal);
router.get("/:sessionId/state", getAccountVerificationPortalState);
router.post("/:sessionId/verify-clabe", verifyAccountFromPortal);
export default router;
