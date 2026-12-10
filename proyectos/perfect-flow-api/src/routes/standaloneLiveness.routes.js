import express, { Router } from "express";
import { clientApiKey } from "../middlewares/clientApiKey.js";
import { rateLimit } from "../middlewares/rateLimit.js";
import { allowWithdrawalCapture, authorizedEmbedOrigins, requireJsonBody } from "../middlewares/http.middleware.js";
import { createLiveness, getLiveness, closeLiveness, getLivenessState, startLiveness, getLivenessResult } from "../controllers/standaloneLiveness.controller.js";

export const standaloneLivenessRoutes = Router();
standaloneLivenessRoutes.post("/session", rateLimit({ limit: 20 }), clientApiKey, createLiveness);
standaloneLivenessRoutes.get("/session/:sessionId", clientApiKey, getLiveness);
standaloneLivenessRoutes.post("/session/:sessionId/close", rateLimit({ limit: 30 }), clientApiKey, closeLiveness);

export const standaloneLivenessPortalRoutes = Router();
standaloneLivenessPortalRoutes.use(rateLimit({ limit: 60 }));
standaloneLivenessPortalRoutes.get("/:sessionId/state", getLivenessState);
standaloneLivenessPortalRoutes.post("/:sessionId/start", rateLimit({ limit: 10 }),
    express.json({ limit: "100kb", inflate: false }), requireJsonBody, startLiveness);
standaloneLivenessPortalRoutes.post("/:sessionId/result", rateLimit({ limit: 30 }),
    express.json({ limit: "10mb", inflate: false }), requireJsonBody, getLivenessResult);

/** Solo el detector oficial y la cámara propia; embebible dentro del mismo origen y los orígenes exactos de comercio autorizados (sin comodines). */
export const allowStandaloneLivenessCapture = (req, res, next) => allowWithdrawalCapture(req, res, () => {
    const embedOrigins = authorizedEmbedOrigins();
    const ancestors = ["'self'", ...embedOrigins].join(" ");
    const policy = String(res.getHeader("Content-Security-Policy") || "")
        .replace(/; frame-src [^;]+/, "; frame-src 'none'")
        .replace("frame-ancestors 'none'", `frame-ancestors ${ancestors}`);
    res.setHeader("Content-Security-Policy", policy);
    if (embedOrigins.length > 0) {
        res.removeHeader("X-Frame-Options");
    } else {
        res.setHeader("X-Frame-Options", "SAMEORIGIN");
    }
    res.setHeader("Permissions-Policy", "camera=(self), microphone=()");
    next();
});
