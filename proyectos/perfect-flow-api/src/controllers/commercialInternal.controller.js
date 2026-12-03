import ProviderBillingAttempt from "../models/ProviderBillingAttempt.js";
import { reconcileProviderCharges } from "../services/bankBilling.service.js";
const validClient = /^[A-Za-z0-9._:-]{1,120}$/;
/** Atiende POST /billing-events/mark-billed después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */
export const rejectRetiredBillingMark = (req, res) => {
    const response = {
        success: false,
        code: "COMMERCIAL_FLOW_SIMPLIFIED",
        message: "El flujo USD no utiliza documentos ni marca billedDate. Consulta el cierre mensual en Enterprise.",
        requestId: req.requestId,
        source: "perfect-flow",
    };
    if (res.locals) res.locals.processResult = response;
    return res.status(410).json(response);
};
/** Atiende GET /provider-attempts después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */
export const listProviderAttempts = async (req, res, next) => {
    try {
        const clientId = String(req.query.clientId || "").trim();
        if (!validClient.test(clientId)) {
            const response = {
                success: false,
                code: "INVALID_CLIENT_ID",
                message: "clientId es requerido.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        const data = await ProviderBillingAttempt.find({
            clientId
        }).select("-_id -clabe").sort({
            createdAt: -1
        }).limit(100).lean();
        const response = {
            success: true,
            data,
            code: "OK",
            message: "Solicitud procesada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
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
                requestId: req.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(status).json(response);
    }
};
/** Atiende POST /provider-attempts/reconcile después de verificar el canal interno y su alcance comercial.
 * @param {import("express").Request} req Datos normalizados de la operación y credencial de infraestructura.
 * @param {import("express").Response} res Resultado sin exponer secretos ni trazas internas.
  */
export const reconcileBillingAttempts = async (req, res, next) => {
    try {
        const data = await reconcileProviderCharges();
        const response = {
            success: true,
            data,
            code: "OK",
            message: "Solicitud procesada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(200).json(response);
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
                requestId: req.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(status).json(response);
    }
};
