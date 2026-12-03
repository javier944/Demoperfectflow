import { readSessionToken, requestEnterpriseAccess } from "../services/portalAccess.service.js";
/**
 * Protege Documentación.
 *
 * Enterprise es responsable de comprobar que
 * el usuario tenga una sesión y permisos válidos.
  */
export const protectedDocuments = async (req, res, next) => {
    const token = readSessionToken(req);
    if (!token) {
        return res.redirect(302, "/portal.html");
    }
    try {
        const result = await requestEnterpriseAccess("me", {
            token
        });
        if (result.status === 200) {
            return next();
        }
        if ([401, 403].includes(result.status)) {
            return res.redirect(302, "/portal.html");
        }
        return res.status(503).send("No fue posible validar el acceso a la documentación.");
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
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
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: res.locals.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        return res.status(status).json(response);
    }
};
