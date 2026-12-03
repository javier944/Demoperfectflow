/**
 * Middleware enterpriseProvisioning.auth.js.
 * Comprueba las condiciones de acceso o entrada antes de ejecutar el controlador.
 */
import { timingSafeEqual } from "node:crypto";

/**
 * Canal privado Enterprise -> Backoffice.
 * El secreto debe coincidir con el secreto individual instalado en este Backoffice.
 * No existe bypass por ser localhost ni por presentar un JWT de usuario.
 */
export const requireEnterpriseProvisioning = (req, res, next) => {
    try {
        const ownClientId = String(process.env.BACKOFFICE_CLIENT_ID ?? "").trim();
        const providedClientId = String((req.method === "GET" ? req.query.clientId : req.body?.clientId) ?? "").trim();
        const expectedSecret = process.env.BACKOFFICE_CLIENT_BRIDGE_SECRET ||
            process.env.PERFECT_FLOW_INTERNAL_BACKOFFICE_SECRET ||
            "";
        const providedSecret = req.get("X-Backoffice-Secret") || "";
        if (!ownClientId || !expectedSecret || expectedSecret.length < 32) {
            return res.status(503).json({
                success: false,
                code: "BACKOFFICE_NOT_PROVISIONED",
                message: "Configura BACKOFFICE_CLIENT_ID y su secreto individual en este Backoffice.",
                data: null,
                requestId: req.requestId
            });
        }
        if (!providedClientId || providedClientId !== ownClientId) {
            return res.status(403).json({
                success: false,
                code: "CLIENT_SCOPE_FORBIDDEN",
                message: "Este Backoffice pertenece a otro comercio.",
                data: null,
                requestId: req.requestId
            });
        }
        const supplied = Buffer.from(providedSecret);
        const expected = Buffer.from(expectedSecret);
        const validSecret = supplied.length === expected.length && timingSafeEqual(supplied, expected);
        if (!validSecret) {
            return res.status(403).json({
                success: false,
                code: "ENTERPRISE_PROVISIONING_FORBIDDEN",
                message: "Enterprise no está autorizado para aprovisionar este Backoffice.",
                data: null,
                requestId: req.requestId
            });
        }
        req.enterpriseOperator = String(req.get("X-Enterprise-Operator") ?? "").trim().slice(0, 120) || "enterprise";
        return next();
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        const controlled = Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error.code === "string";
        if (controlled) {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (["ValidationError", "CastError"].includes(error?.name)) {
            status = 400;
            code = "INVALID_INPUT";
            message = "Hay datos inválidos en la solicitud.";
        } else if (error?.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "El registro entra en conflicto con uno existente.";
        } else {
            console.error(
                "HTTP_OPERATION_FAILED",
                {
                    requestId: req.requestId,
                    name: error?.name,
                    code: error?.code
                },
            );
        }
        const response = {
            success: false,
            code,
            message,
            data: null,
            requestId: req.requestId
        };
        if (controlled && error.upstreamRequestId) {
            response.upstreamRequestId = error.upstreamRequestId;
        }
        if (controlled && error.details !== undefined) {
            response.details = error.details;
        }
        return res.status(status).json(response);
    }
};
