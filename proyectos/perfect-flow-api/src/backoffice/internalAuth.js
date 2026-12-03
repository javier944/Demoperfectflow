import { createHash, timingSafeEqual } from "node:crypto";
import BackofficeBridgeCredential from "../models/BackofficeBridgeCredential.js";
const CLIENT_ID = /^[A-Za-z0-9._:-]{1,120}$/;
const INDIVIDUAL_SECRET = /^[a-f0-9]{64}$/i;
const enforceDeploymentScope = (req, res, next) => {
    const owner = process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID;
    if (!owner) return next();
    const requested = [req.params?.clientId, req.query?.clientId, req.body?.clientId, req.backofficeClientId].filter(value => value !== undefined && value !== null && value !== "");
    if (requested.some(value => typeof value !== "string" || value.trim() !== owner)) {
        return res.status(403).json({ success: false, code: "DEPLOYMENT_CLIENT_FORBIDDEN", message: "Comercio no autorizado en este despliegue.", requestId: req.requestId, source: "perfect-flow" });
    }
    return next();
};

/** Compara el contenido en tiempo constante cuando las longitudes coinciden. */
const sameSecret = (received, expected) => {
    if (typeof received !== "string" || typeof expected !== "string") return false;
    const supplied = Buffer.from(received);
    const configured = Buffer.from(expected);
    return supplied.length === configured.length && timingSafeEqual(supplied, configured);
};

/** Solo infraestructura puede instalar, rotar o revocar las credenciales individuales. */
export const requireBridgeAdmin = (req, res, next) => {
    const configured = process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET || process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET || "";
    if (configured.length < 32) {
        const response = {
            success: false,
            code: "INTERNAL_BRIDGE_DISABLED",
            message: "El puente de infraestructura no está configurado.",
            requestId: req.requestId,
            source: "perfect-flow",
        };
        if (res.locals) res.locals.processResult = response;
        return res.status(503).json(response);
    }
    if (!sameSecret(req.get("X-Backoffice-Secret"), configured)) {
        const response = {
            success: false,
            code: "INTERNAL_BACKOFFICE_FORBIDDEN",
            message: "Acceso al puente denegado.",
            requestId: req.requestId,
            source: "perfect-flow",
        };
        if (res.locals) res.locals.processResult = response;
        return res.status(403).json(response);
    }
    req.backofficeAuthScope = "infrastructure";
    req.backofficeClientId = null;
    return enforceDeploymentScope(req, res, next);
};

/** Exige el alcance de infraestructura ya autenticado por el canal. */
export const requireInfrastructure = (req, res, next) => {
    if (req.backofficeAuthScope !== "infrastructure") {
        const response = {
            success: false,
            code: "INFRASTRUCTURE_ONLY",
            message: "Acceso al puente denegado.",
            requestId: req.requestId,
            source: "perfect-flow",
        };
        if (res.locals) res.locals.processResult = response;
        return res.status(403).json(response);
    }
    return enforceDeploymentScope(req, res, next);
};

/** La identidad individual procede de su credencial activa, nunca del comercio elegido en el navegador. */
export const requireInternalBackoffice = async (req, res, next) => {
    try {
        const configured = process.env.PERFECT_FLOW_INFRASTRUCTURE_SECRET || process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET || "";
        if (configured.length < 32) {
            const response = {
                success: false,
                code: "INTERNAL_BRIDGE_DISABLED",
                message: "El puente de infraestructura no está configurado.",
                requestId: req.requestId,
                source: "perfect-flow",
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(503).json(response);
        }
        const supplied = req.get("X-Backoffice-Secret");
        if (sameSecret(supplied, configured)) {
            req.backofficeAuthScope = "infrastructure";
            req.backofficeClientId = null;
            return enforceDeploymentScope(req, res, next);
        }
        const clientId = String(req.get("X-Backoffice-Client-Id") || "").trim();
        const bodyClientId = req.body?.clientId;
        const queryClientId = req.query?.clientId;
        if (!CLIENT_ID.test(clientId) || !INDIVIDUAL_SECRET.test(supplied || "")) {
            const response = {
                success: false,
                code: "BACKOFFICE_ACCESS_DENIED",
                message: "Acceso al puente denegado.",
                requestId: req.requestId,
                source: "perfect-flow",
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(403).json(response);
        }
        if (bodyClientId !== undefined && String(bodyClientId).trim() !== clientId) {
            const response = {
                success: false,
                code: "CLIENT_SCOPE_FORBIDDEN",
                message: "Acceso al puente denegado.",
                requestId: req.requestId,
                source: "perfect-flow",
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(403).json(response);
        }
        if (queryClientId !== undefined && String(queryClientId).trim() !== clientId) {
            const response = {
                success: false,
                code: "CLIENT_SCOPE_FORBIDDEN",
                message: "Acceso al puente denegado.",
                requestId: req.requestId,
                source: "perfect-flow",
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(403).json(response);
        }
        const credential = await BackofficeBridgeCredential.findOne({ clientId, active: true }).select("+secretHash");
        if (!credential?.secretHash) {
            const response = {
                success: false,
                code: "BACKOFFICE_ACCESS_DENIED",
                message: "Acceso al puente denegado.",
                requestId: req.requestId,
                source: "perfect-flow",
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(403).json(response);
        }
        const submittedHash = createHash("sha256").update(supplied).digest("hex");
        if (!sameSecret(submittedHash, credential.secretHash)) {
            const response = {
                success: false,
                code: "BACKOFFICE_ACCESS_DENIED",
                message: "Acceso al puente denegado.",
                requestId: req.requestId,
                source: "perfect-flow",
            };
            if (res.locals) res.locals.processResult = response;
            return res.status(403).json(response);
        }
        req.backofficeAuthScope = "merchant";
        req.backofficeClientId = credential.clientId;
        return enforceDeploymentScope(req, res, next);
    } catch (error) {
        if (res.headersSent) return next(error);
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) console.error("BRIDGE_AUTH_FAILED", { requestId: req.requestId, errorType: error.name });
        const response = { success: false, code, message, requestId: req.requestId, source: "perfect-flow" };
        if (error.details && status !== 500) response.details = error.details;
        if (res.locals) res.locals.processResult = response;
        return res.status(status).json(response);
    }
};
