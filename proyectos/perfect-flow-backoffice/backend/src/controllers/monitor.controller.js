import { callPerfectFlow } from "../services/perfectFlow.service.js";

/** El backend fija el comercio y filtra los parámetros públicos antes de consumir PerfectFlow. */
const queryFor = req => {
    const query = new URLSearchParams();
    const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
    if (clientId) {
        query.set("clientId", clientId);
    }
    for (const key of [
        "page",
        "websiteUsernameId",
        "startDate",
        "endDate",
        "action",
        "operator",
        "entityType",
        "clabe",
        "blocked",
        "requestId",
        "operationId",
        "sessionId",
        "code",
        "provider",
        "process",
    ]) {
        if (typeof req.query[key] === "string") {
            query.set(key, req.query[key]);
        }
    }
    return query;
};
/** Consulta eventos reales; no calcula estados ni crea resultados locales. */
export const getMonitor = async (req, res, next) => {
    try {
        const result = await callPerfectFlow(`/monitor/events?${queryFor(req)}`);
        return res.status(200).json({
            success: true,
            code: result.code,
            message: result.message,
            data: result.data,
            requestId: req.requestId
        });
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
/** Reporte de decisiones centrales con actor, motivo y valores anteriores/nuevos. */
export const getMerchantActions = async (req, res, next) => {
    try {
        const result = await callPerfectFlow(`/actions?${queryFor(req)}`);
        return res.status(200).json({
            success: true,
            code: result.code,
            message: result.message,
            data: result.data,
            requestId: req.requestId
        });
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
/** Reporte de bloqueos vigente, sin alterar las cuentas del cliente. */
export const getAccountControls = async (req, res, next) => {
    try {
        const result = await callPerfectFlow(`/account-controls?${queryFor(req)}`);
        return res.status(200).json({
            success: true,
            code: result.code,
            message: result.message,
            data: result.data,
            requestId: req.requestId
        });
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
/** Reporte de errores central; la ruta exige Enterprise. */

/** Bloquea o desbloquea con operador autenticado y versión para detectar ediciones concurrentes. */
export const setAccountControl = async (req, res, next) => {
    try {
        const result = await callPerfectFlow(
            "/account-controls",
            {
                method: "PUT",
                body: {
                    clientId: String(process.env.BACKOFFICE_CLIENT_ID || "").trim(),
                    operator: req.user.username,
                    clabe: req.body?.clabe,
                    blocked: req.body?.blocked,
                    version: req.body?.version,
                    reason: req.body?.reason
                }
            },
        );
        return res.status(200).json({
            success: true,
            code: result.code,
            message: result.message,
            data: result.data,
            requestId: req.requestId
        });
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
