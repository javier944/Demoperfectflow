import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { ensureWithdrawalProfile } from "../services/withdrawalProfile.service.js";
import { humanUpper } from "../services/profileContact.service.js";
/**
 * Middleware requireCustomer.js.
 * Comprueba las condiciones de acceso o entrada antes de ejecutar el controlador.
  */

/**
 * Identifica al jugador dentro del comercio autenticado.
 *
 * El backend del comercio proporciona websiteUsernameId y customerName como texto.
 * La autenticación de Perfect Flow establece clientId por separado.
 * No lee ni decide el estado KYC. Esa evidencia procede del perfil persistido.
  */
const identifyCustomer = async (req, res, next, persistProfile) => {
    const {
        websiteUsernameId,
        customerName
    } = req.body ?? {};

    /**
    * Comprueba los límites y el formato del texto recibido.
      */
    const validText = (value, maximum) => {
        return typeof value === "string" && value.trim().length > 0 && value.trim().length <= maximum;
    };
    if (!validText(websiteUsernameId, 128) || !validText(customerName, 200)) {
        const response = {
            success: false,
            code: "CUSTOMER_REQUIRED_FIELDS",
            message: "websiteUsernameId y customerName deben ser cadenas de texto válidas.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(400).json(response);
    }
    req.perfectFlowCustomer = {
        websiteUsernameId: websiteUsernameId.trim(),
        customerName: humanUpper(customerName)
    };
    // El controlador KYC valida la evidencia antes de reemplazar el nombre declarado.
    if (!persistProfile) return next();
    try {
        const existing = await WithdrawalProfile.exists({
            clientId: req.perfectFlowClientId,
            websiteUsernameId: req.perfectFlowCustomer.websiteUsernameId
        });
        req.customerProfile = await ensureWithdrawalProfile(req.perfectFlowClientId, req.perfectFlowCustomer.websiteUsernameId, req.perfectFlowCustomer.customerName);
        req.perfectFlowCustomer.customerName = req.customerProfile.customerName;
        req.customerProfileCreated = !existing;
        next();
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

export const requireCustomer = (req, res, next) => identifyCustomer(req, res, next, true);
export const requireKycCustomer = (req, res, next) => identifyCustomer(req, res, next, false);
