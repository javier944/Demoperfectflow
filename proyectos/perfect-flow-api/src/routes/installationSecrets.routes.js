import { Router, json } from "express";
import { requireInstallationAccess } from "../middlewares/installationAccess.js";
import { InstallationSecretsService } from "../services/installationSecrets.service.js";
import { inspectInstallation, completeInstallation } from "../controllers/installationSecrets.controller.js";

/** Canal de mantenimiento local. Ninguna ruta de comercio o pantalla pública lo utiliza. */
export function installationRoutes(service = new InstallationSecretsService(undefined, {
    environment: process.env
}), authorize = requireInstallationAccess) {
    const router = Router();
    router.use(authorize);
    router.use((req, res, next) => {
        req.installationService = service;
        next();
    });
    router.get("/secrets", inspectInstallation);
    router.post("/secrets/complete", (req, res, next) => {
        const hasBody = Number(req.headers["content-length"]) > 0 || Boolean(req.headers["transfer-encoding"]);
        if (hasBody && !req.is("application/json")) return res.status(415).json({
            success: false,
            code: "INSTALLATION_JSON_REQUIRED",
            message: "Usa Content-Type: application/json y envía {}."
        });
        next();
    }, json({
        limit: "2kb"
    }), completeInstallation);
    router.use((error, req, res, next) => {
        if (error.type === "entity.parse.failed" || error.type === "entity.too.large") return res.status(error.status).json({
            success: false,
            code: "INSTALLATION_BODY_INVALID",
            message: "La solicitud debe contener únicamente un objeto JSON vacío."
        });
        next(error);
    });
    return router;
}
