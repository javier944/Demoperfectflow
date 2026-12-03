import WithdrawalProfile from "../models/WithdrawalProfile.js";
import { ensureWithdrawalProfile } from "../services/withdrawalProfile.service.js";
/**
 * Acepta temporalmente webSiteId en contratos antiguos y lo normaliza a websiteUsernameId.
 * No cambia clientId, no admite dos identificadores distintos y no acepta estados KYC del cliente.
  */
export const normalizeCustomerIdentity = (req, res, next) => {
    for (const input of [req.body, req.query]) {
        if (!input || typeof input !== "object") continue;
        if (input.webSiteId !== undefined) {
            if (input.websiteUsernameId !== undefined && input.websiteUsernameId !== input.webSiteId) {
                const response = {
                    success: false,
                    code: "CUSTOMER_ID_CONFLICT",
                    message: "Envía un único identificador de usuario. websiteUsernameId y webSiteId no pueden ser diferentes.",
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) {
                    res.locals.processResult = response;
                }
                return res.status(400).json(response);
            }
            input.websiteUsernameId = input.webSiteId;
            delete input.webSiteId;
        }
    }
    next();
};

/**
 * Garantiza el perfil antes de consultar información del usuario autenticado por el comercio.
 * Si no existe, requiere customerName; no inventa un nombre ni marca el KYC como aprobado.
  */
const resolveQueryCustomer = async (req, res, next, createProfile) => {
    try {
        const id = req.params.websiteUsernameId || req.query.websiteUsernameId;
        if (typeof id !== "string" || !id.trim() || id.length > 128) {
            const response = {
                success: false,
                code: "CUSTOMER_REQUIRED_FIELDS",
                message: "Indica websiteUsernameId para consultar al usuario.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        const existing = await WithdrawalProfile.findOne({
            clientId: req.perfectFlowClientId,
            websiteUsernameId: id.trim()
        });
        if (!createProfile) {
            req.customerProfile = existing || { websiteUsernameId: id.trim() };
            return next();
        }
        const suppliedName = req.query.customerName;
        if (!existing && (typeof suppliedName !== "string" || !suppliedName.trim())) {
            const response = {
                success: false,
                code: "PROFILE_DATA_REQUIRED",
                message: "Para crear el perfil antes de consultar, envía customerName o registra primero al usuario en /api/v1/accounts/profile.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        req.customerProfile = await ensureWithdrawalProfile(req.perfectFlowClientId, id.trim(), suppliedName || existing.customerName);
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

export const ensureQueryCustomerProfile = (req, res, next) => resolveQueryCustomer(req, res, next, true);
export const readQueryCustomerProfile = (req, res, next) => resolveQueryCustomer(req, res, next, false);
