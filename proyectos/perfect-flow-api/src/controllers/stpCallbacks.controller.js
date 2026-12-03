import { receiveStpNotice } from "../services/stpCep.service.js";

/** Acuse contractual STP. Guarda la señal y confirma por consulta saliente antes de modificar cuentas. */
export const receiveCep = async (req, res, next) => {
    try {
        await receiveStpNotice("cep", req.body);
        return res.status(200).json({
            mensaje: "recibido"
        });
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
/** Recepción de cambio de estado; no confía en el estado declarado por quien llama. */
export const receiveState = async (req, res, next) => {
    try {
        await receiveStpNotice("state", req.body);
        return res.status(200).json({
            mensaje: "recibido"
        });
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
