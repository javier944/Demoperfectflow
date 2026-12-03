import { recordMerchantAction, listMerchantActions } from "../services/merchantAction.service.js";
import { sanitizeAuditDetails } from "../services/auditSanitizer.service.js";
import { listBankAccountControls, setBankAccountBlock } from "../services/bankAccountControl.service.js";

/** Extrae el alcance ya autenticado; las consultas globales requieren seleccionar un comercio. */
const merchant = req => {
    const value = req.backofficeClientId || req.query.clientId;
    if (typeof value !== "string" || !/^[A-Za-z0-9._:-]{1,120}$/.test(value)) {
        const error = new Error("Selecciona un comercio para consultar su reporte.");
        error.status = 400;
        error.code = "CLIENT_ID_REQUIRED";
        throw error;
    }
    return value;
};

/** Devuelve el historial central con filtros y totales para las gráficas administrativas. */
export const readMerchantActions = async (req, res, next) => {
    try {
        const response = {
            code: "MERCHANT_ACTIONS",
            message: "Acciones del Backoffice del cliente.",
            data: await listMerchantActions(merchant(req), req.query),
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

/** Consulta bloqueos sin cambiar la elegibilidad ni la evidencia bancaria. */
export const readBankAccountControls = async (req, res, next) => {
    try {
        const response = {
            code: "BANK_ACCOUNT_CONTROLS",
            message: "Bloqueos de cuentas del comercio.",
            data: await listBankAccountControls(merchant(req), req.query),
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

/** Recibe una decisión únicamente desde el puente autenticado del Backoffice del comercio. */
export const updateBankAccountControl = async (req, res, next) => {
    try {
        const operator = req.body?.operator;
        if (typeof operator !== "string" || !operator.trim() || operator.length > 120) {
            const response = {
                success: false,
                code: "OPERATOR_REQUIRED",
                message: "Falta identificar al operador de la decisión.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        const result = await setBankAccountBlock(merchant(req), req.body, operator.trim());
        const response = {
            code: "BANK_ACCOUNT_CONTROL_SAVED",
            message: result.blocked ? "CLABE bloqueada. La decisión quedó registrada." : "CLABE desbloqueada. Se conservan las comprobaciones de identidad, cuenta y riesgo.",
            data: result,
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

/** Recibe auditorías locales del Backoffice. Idempotencia por origen e ID; Enterprise no puede emitirlas. */
export const importMerchantAction = async (req, res, next) => {
    try {
        const input = req.body;
        for (const key of ["id", "operator", "action", "target"]) {
            if (typeof input[key] !== "string" || !input[key].trim() || input[key].length > 200) {
                const response = {
                    success: false,
                    code: "AUDIT_DATA_REQUIRED",
                    message: "Faltan referencias válidas para la auditoría.",
                    requestId: req.requestId,
                    source: "perfect-flow"
                };
                if (res.locals) {
                    res.locals.processResult = response;
                }
                return res.status(400).json(response);
            }
        }
        const occurredAt = new Date(input.occurredAt);
        if (typeof input.occurredAt !== "string" || !Number.isFinite(occurredAt.getTime()) || occurredAt > new Date(Date.now() + 60000)) {
            const response = {
                success: false,
                code: "AUDIT_DATE_INVALID",
                message: "La fecha de la acción no es válida.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(400).json(response);
        }
        const clientId = merchant(req);
        await recordMerchantAction({
            actionId: `backoffice:${clientId}:${input.id}`,
            clientId,
            action: input.action,
            operator: input.operator,
            reason: typeof input.reason === "string" ? input.reason.slice(0, 500) : "Acción administrativa del Backoffice.",
            entityType: "backoffice_configuration",
            entityId: input.target,
            before: sanitizeAuditDetails(input.before),
            after: sanitizeAuditDetails(input.after),
            createdAt: occurredAt
        });
        const response = {
            code: "AUDIT_RECORDED",
            message: "Acción registrada en PerfectFlow.",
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
