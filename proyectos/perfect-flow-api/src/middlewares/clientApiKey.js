/**
 * Middleware clientApiKey.js.
 * Comprueba las condiciones de acceso o entrada antes de ejecutar el controlador.
  */
import { timingSafeEqual, createHash } from "node:crypto";
import MerchantApiCredential from "../models/MerchantApiCredential.js";
import { demoLabTargetMatches } from "../config/demoLab.js";

/**
 * Normaliza el valor recibido para mantener comparaciones consistentes.
  */

/**
 * Compara la credencial recibida con la credencial esperada.
  */
const isSameCredential = (actual, expected) => {
    if (!actual || !expected) {
        return false;
    }
    const a = Buffer.from(actual);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
};

/**
 * Autentica la credencial del comercio antes de continuar con la operación.
  */
export const clientApiKey = async (req, res, next) => {
    const apiKey = String(req.get("X-API-Key") ?? "").trim();
    const clientId = String(req.get("X-Client-Id") ?? "").trim();
    if (process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID && clientId !== process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID) {
        return res.status(403).json({ success: false, code: "DEPLOYMENT_CLIENT_FORBIDDEN", message: "Comercio no autorizado en este despliegue.", requestId: req.requestId, source: "perfect-flow" });
    }
    if (!apiKey || !clientId) {
        const response = {
            success: false,
            code: "INVALID_API_CREDENTIALS",
            message: "X-API-Key y X-Client-Id son requeridos.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(401).json(response);
    }
    try {
        const keyHash = createHash("sha256").update(apiKey).digest("hex");
        const stored = await MerchantApiCredential.findOne({
            clientId
        }).lean();

        // Únicamente credenciales aprovisionadas por Enterprise.
        // No aceptar claves comerciales desde variables de entorno.
        const allowed = stored?.active === true && isSameCredential(keyHash, stored.keyHash);
        if (!allowed) {
            const response = {
                success: false,
                code: "INVALID_API_CREDENTIALS",
                message: "Credenciales de Perfect Flow inválidas.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(401).json(response);
        }
    } catch (error) {
        console.error("MERCHANT_CREDENTIAL_LOOKUP_ERROR", {
            requestId: req.requestId,
            type: error.name
        });
        const response = {
            success: false,
            code: "AUTH_SERVICE_UNAVAILABLE",
            message: "No fue posible comprobar las credenciales.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(503).json(response);
    }
    if (req.get("X-Perfect-Flow-Demo") === "1" && !demoLabTargetMatches(clientId)) {
        return res.status(403).json({
            success: false,
            code: "DEMO_LAB_SCOPE_REQUIRED",
            message: "El Demo requiere el comercio y la base configurados para el laboratorio.",
            requestId: req.requestId,
            source: "perfect-flow"
        });
    }
    req.perfectFlowClientId = clientId;
    next();
};
