import RiskAuthorization from "../models/RiskAuthorization.js";
import CustomerRiskChange from "../models/CustomerRiskChange.js";
import { presentRiskPolicyForMerchant, previewRiskPolicy } from "../services/risk/riskPresentation.js";
import { getRiskPolicy } from "../services/risk/withdrawalRisk.service.js";
import { saveRiskPolicy, listRiskAlerts, listRiskWithdrawals, acknowledgeRiskAlert, attendRiskAlert, decideWithdrawalRisk, notifyWithdrawalPayment } from "../services/risk/riskAdministration.service.js";

/** Obtiene un comercio del canal autenticado; nunca permite que el body cambie el alcance de Backoffice. */
const merchant = req => {
    const value = req.backofficeClientId || req.query.clientId || req.body?.clientId;
    if (typeof value !== "string" || !/^[A-Za-z0-9._:-]{1,120}$/.test(value)) {
        const error = new Error("Indica un clientId válido.");
        error.status = 400;
        error.code = "CLIENT_ID_REQUIRED";
        throw error;
    }
    return value;
};

/** El operador es aportado por el backend del Backoffice, después de comprobar su JWT y rol. */
const operator = req => {
    if (typeof req.body?.operator !== "string" || req.body.operator.trim().length < 1 || req.body.operator.length > 120) {
        const error = new Error("Falta el operador administrativo.");
        error.status = 400;
        error.code = "OPERATOR_REQUIRED";
        throw error;
    }
    return req.body.operator.trim();
};

/** Devuelve configuración y versión, incluyendo el estado desactivado si aún no se configuró. */
export const readRiskPolicy = async (req, res, next) => {
    try {
        const response = {
            code: "RISK_POLICY",
            message: "Configuración de riesgo.",
            data: await presentRiskPolicyForMerchant(await getRiskPolicy(merchant(req))),
            success: true,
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
/** Valida y guarda la configuración completa con el operador y la versión leída. */
export const updateRiskPolicy = async (req, res, next) => {
    try {
        const response = {
            code: "RISK_POLICY_SAVED",
            message: "Configuración de riesgo actualizada.",
            data: await presentRiskPolicyForMerchant(await saveRiskPolicy(merchant(req), req.body, operator(req), { userId: req.body.operatorId, role: req.body.operatorRole, requestId: req.requestId })),
            success: true,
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
/** Lista notificaciones con métricas, reglas, puntos y la acción aplicada. */
export const readRiskAlerts = async (req, res, next) => {
    try {
        // Enterprise puede consultar el conjunto autorizado por su credencial de infraestructura.
        // Un Backoffice individual siempre conserva el comercio fijado por su autenticación.
        const infrastructure = req.backofficeAuthScope === "infrastructure";
        const allClients = infrastructure && req.query.clientId === undefined && req.body?.clientId === undefined;
        const clientId = allClients ? null : merchant(req);
        const response = {
            code: "RISK_ALERTS",
            message: "Notificaciones de riesgo.",
            data: await listRiskAlerts(clientId, req.query, {
                infrastructure
            }),
            success: true,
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
/** Marca una alerta como leída sin autorizar una cuenta ni un pago. */
export const markRiskAlert = async (req, res, next) => {
    try {
        const response = {
            code: "RISK_ALERT_ACKNOWLEDGED",
            message: "Notificación leída.",
            data: await acknowledgeRiskAlert(merchant(req), req.params.id, operator(req), String(req.body.operatorId || operator(req))),
            success: true,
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
/** Resuelve una sesión que requiere revisión; exige motivo y la huella vigente. */
export const resolveRiskReview = async (req, res, next) => {
    try {
        const response = {
            code: "RISK_REVIEW_RESOLVED",
            message: "Decisión de riesgo registrada.",
            data: await decideWithdrawalRisk(merchant(req), req.params.sessionId, req.body, operator(req), { userId: req.body?.operatorId || null, role: req.body?.operatorRole || null }),
            success: true,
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
/** Recibe exclusivamente del backend comercial el resultado financiero del retiro. */
export const receiveWithdrawalPayment = async (req, res, next) => {
    try {
        const result = await notifyWithdrawalPayment(req.perfectFlowClientId, req.params.sessionId, req.body || {});
        const response = {
            code: "WITHDRAWAL_PAYMENT_RECORDED",
            message: "Resultado financiero registrado.",
            sessionId: result.transaction.sessionId,
            status: result.transaction.status,
            reused: result.reused,
            withdrawalAmount: result.transaction.amountCents === null ? null : result.transaction.amountCents / 100,
            currency: result.transaction.currency,
            success: true,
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

/** Devuelve historial financiero permanente del comercio, incluso cuando ya no existe la sesión temporal. */
export const readRiskWithdrawals = async (req, res, next) => {
    try {
        const response = {
            code: "RISK_WITHDRAWALS",
            message: "Historial de retiros.",
            data: await listRiskWithdrawals(merchant(req), req.query),
            success: true,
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

/** Evalúa un ejemplo sin escrituras y conserva el alcance autenticado del comercio. */
export const simulateRiskPolicy = async (req, res, next) => {
    try {
        merchant(req);
        const response = {
            code: "RISK_PREVIEW",
            message: "Simulación didáctica, sin operaciones reales.",
            data: previewRiskPolicy(req.body || {}),
            success: true,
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

/** Registra la atención independiente de una alerta, con el operador autenticado por el Backoffice. */
export const attendAlert = async (req, res, next) => {
    try {
        const response = {
            code: "RISK_ALERT_ATTENDED",
            message: "Atención registrada.",
            data: await attendRiskAlert(merchant(req), req.params.id, operator(req), String(req.body.operatorId || operator(req)), req.body.reason),
            success: true,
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

/** Listado paginado de cambios efectivos del score, con su versión de política y su evidencia. */
export async function customerRiskHistory(req, res, next) {
    try {
        const page = Number(req.query.page || 1);
        if (!Number.isInteger(page) || page < 1 || page > 10000) {
            const response = {
                success: false,
                code: "INVALID_PAGE",
                message: "Página inválida.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        const identity = {
            clientId: merchant(req),
            websiteUsernameId: req.params.user
        };
        const rows = await CustomerRiskChange.find(identity).sort({
            revision: -1
        }).skip((page - 1) * 20).limit(20).lean();
        const response = {
            code: "CUSTOMER_RISK_HISTORY",
            message: "Historial del score.",
            data: {
                rows,
                page,
                total: await CustomerRiskChange.countDocuments(identity),
                authorizations: await RiskAuthorization.find(identity).sort({ approvedAt: -1, _id: -1 }).skip((page - 1) * 20).limit(20).lean(),
                authorizationTotal: await RiskAuthorization.countDocuments(identity)
            },
            success: true,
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
}
