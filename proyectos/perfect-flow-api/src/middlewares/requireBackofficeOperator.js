/**
 * Middleware requireBackofficeOperator.js.
 * Comprueba las condiciones de acceso o entrada antes de ejecutar el controlador.
  */
import { timingSafeEqual } from "node:crypto";

/**
 * Compara los secretos sin exponer sus valores.
  */
const equalSecrets = (provided, expected) => {
    if (!provided || !expected) {
        return false;
    }
    const a = Buffer.from(provided);
    const b = Buffer.from(expected);
    return a.length === b.length && timingSafeEqual(a, b);
};

// Credencial independiente de la API key empresarial.
// Para varios operadores, sustituir por autenticación de usuarios con roles.

/**
 * Comprueba la autenticación del operador que solicita una acción administrativa.
  */
export const requireBackofficeOperator = (req, res, next) => {
    const secret = process.env.PERFECT_FLOW_BACKOFFICE_TOKEN;
    const operatorId = process.env.PERFECT_FLOW_BACKOFFICE_OPERATOR_ID;
    const authorization = req.get("Authorization") || "";
    const token = authorization.startsWith("Bearer ") ? authorization.slice(7).trim() : "";
    if (!secret || !operatorId) {
        const response = {
            success: false,
            code: "BACKOFFICE_NOT_CONFIGURED",
            message: "La autorización de backoffice no está configurada.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(503).json(response);
    }
    if (!equalSecrets(token, secret)) {
        const response = {
            success: false,
            code: "BACKOFFICE_FORBIDDEN",
            message: "No tienes permisos para autorizar cuentas.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(403).json(response);
    }
    req.backofficeOperatorId = operatorId;
    next();
};
