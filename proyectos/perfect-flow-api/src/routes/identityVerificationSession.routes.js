/** Rutas de sesiones compuestas de verificación de identidad independientes de PLD. */
import express from "express";
import { clientApiKey } from "../middlewares/clientApiKey.js";
import { rateLimit } from "../middlewares/rateLimit.js";
import { requireJsonBody } from "../middlewares/http.middleware.js";
import {
    postIdentityVerificationSession,
    readIdentityVerificationSession,
    postIdentityVerificationSessionStep,
    postCloseIdentityVerificationSession,
    postRetryIdentitySessionNotification,
    getPortalIdentitySessionState,
    postPortalIdentitySessionStep,
    postPortalIdentitySessionClose
} from "../controllers/identityVerificationSession.controller.js";

const router = express.Router();
router.post("/", rateLimit({ limit: 30, windowMs: 60000 }), clientApiKey, express.json({ limit: "256kb", inflate: false }), requireJsonBody, postIdentityVerificationSession);
router.get("/:sessionId", rateLimit({ limit: 60, windowMs: 60000 }), clientApiKey, readIdentityVerificationSession);
router.post("/:sessionId/steps/:serviceId", rateLimit({ limit: 30, windowMs: 60000 }), clientApiKey, express.json({ limit: "6mb", inflate: false }), requireJsonBody, postIdentityVerificationSessionStep);
router.post("/:sessionId/close", rateLimit({ limit: 30, windowMs: 60000 }), clientApiKey, postCloseIdentityVerificationSession);
router.post("/:sessionId/retry-notification", rateLimit({ limit: 20, windowMs: 60000 }), clientApiKey, postRetryIdentitySessionNotification);

export const identitySessionPortalRoutes = express.Router();
identitySessionPortalRoutes.use(rateLimit({ limit: 60, windowMs: 60000 }));
identitySessionPortalRoutes.get("/:sessionId/state", getPortalIdentitySessionState);
identitySessionPortalRoutes.post("/:sessionId/steps/:serviceId", rateLimit({ limit: 30, windowMs: 60000 }), express.json({ limit: "6mb", inflate: false }), requireJsonBody, postPortalIdentitySessionStep);
identitySessionPortalRoutes.post("/:sessionId/close", rateLimit({ limit: 30, windowMs: 60000 }), postPortalIdentitySessionClose);

export default router;
