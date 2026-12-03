import { callPerfectFlow } from "../services/perfectFlow.service.js";

/** Consulta la misma política aplicada por la API; Enterprise no mantiene una copia que pueda desactualizarse. */
export const getCompanyWithdrawalRisk = async (req, res, next) => {
    try {
        const clientId = req.params.clientId;
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT_ID",
                message: "Comercio inválido.",
                data: null,
                requestId: req.requestId
            });
        }
        const result = await callPerfectFlow(`/risk/policy?clientId=${encodeURIComponent(clientId)}`);
        return res.status(200).json({
            success: true,
            code: "RISK_POLICY",
            message: "Configuración vigente del comercio.",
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

/** Enterprise puede probar el borrador sin guardar ni cambiar la política del comercio. */
export const previewCompanyWithdrawalRisk = async (req, res, next) => {
    try {
        const clientId = req.params.clientId;
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT_ID",
                message: "Comercio inválido.",
                data: null,
                requestId: req.requestId
            });
        }
        const result = await callPerfectFlow(
            "/risk/policy/preview",
            {
                method: "POST",
                body: {
                    clientId,
                    settings: req.body?.settings,
                    sample: req.body?.sample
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

/** Consulta el historial del cliente con los permisos del operador de este panel. */
export async function readCustomerRisk(req, res, next) {
    try {
        const clientId = req.query.clientId;
        if (typeof clientId !== "string" || !clientId.trim()) {
            return res.status(400).json({
                success: false,
                code: "CLIENT_ID_REQUIRED",
                message: "Selecciona un comercio.",
                data: null,
                requestId: req.requestId
            });
        }
        const query = new URLSearchParams({
            clientId,
            page: String(req.query.page || 1)
        });
        const result = await callPerfectFlow("/risk/customers/" + encodeURIComponent(req.params.user) + "/history?" + query);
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
}

/** Consulta alertas reales de riesgo con el alcance de infraestructura de Enterprise. */
export const getEnterpriseRiskAlerts = async (req, res, next) => {
    try {
        const query = new URLSearchParams();
        const clientId = typeof req.query.clientId === "string" ? req.query.clientId.trim() : "";
        if (req.query.clientId !== undefined && !/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT_ID",
                message: "Indica un comercio válido.",
                data: null,
                requestId: req.requestId
            });
        }
        // Solo la credencial de infraestructura permite omitir comercio en la API.
        if (clientId) {
            query.set("clientId", clientId);
        }
        for (const key of ["page", "state", "websiteUsernameId", "startDate", "endDate", "type", "level", "alertId"]) {
            if (typeof req.query[key] === "string" && req.query[key]) {
                query.set(key, req.query[key]);
            }
        }
        const result = await callPerfectFlow(`/risk/alerts?${query.toString()}`);
        return res.status(200).json({
            success: true,
            code: "RISK_ALERTS",
            message: "Alertas de riesgo de los comercios autorizados.",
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
