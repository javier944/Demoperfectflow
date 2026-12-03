import { callPerfectFlow } from "../services/perfectFlow.service.js";

/** Obtiene el comercio del servidor. El navegador no puede seleccionar otro comercio. */

/** Consulta la política y su versión vigentes, compartidas con Enterprise y Perfect Flow API. */
export const getWithdrawalRiskPolicy = async (req, res, next) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId) {
            return res.status(503).json({
                success: false,
                code: "TENANT_NOT_CONFIGURED",
                message: "Configura el comercio de este Backoffice.",
                data: null,
                requestId: req.requestId
            });
        }
        const result = await callPerfectFlow(`/risk/policy?clientId=${encodeURIComponent(clientId)}`);
        return res.status(200).json({
            success: true,
            code: "RISK_POLICY",
            message: "Configuración de riesgo.",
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

/** Actualiza una versión concreta; una edición concurrente requiere volver a consultar. */
export const updateWithdrawalRiskPolicy = async (req, res, next) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId) {
            return res.status(503).json({
                success: false,
                code: "TENANT_NOT_CONFIGURED",
                message: "Configura el comercio de este Backoffice.",
                data: null,
                requestId: req.requestId
            });
        }
        const result = await callPerfectFlow(
            "/risk/policy",
            {
                method: "PUT",
                body: {
                    clientId: clientId,
                    version: req.body?.version,
                    settings: req.body?.settings,
                    operator: req.user.username,
                    operatorId: String(req.user.id),
                    operatorRole: req.user.role
                }
            },
        );
        return res.status(200).json({
            success: true,
            code: "RISK_POLICY_UPDATED",
            message: "Configuración actualizada.",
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

/** Lista notificaciones con evidencia, estado financiero y vigencia de la evaluación. */
export const getWithdrawalRiskAlerts = async (req, res, next) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId) {
            return res.status(503).json({
                success: false,
                code: "TENANT_NOT_CONFIGURED",
                message: "Configura el comercio de este Backoffice.",
                data: null,
                requestId: req.requestId
            });
        }
        const query = new URLSearchParams({
            clientId: clientId,
            page: String(req.query.page || 1)
        });
        if (typeof req.query.state === "string") {
            query.set("state", req.query.state);
        }
        if (typeof req.query.websiteUsernameId === "string") {
            query.set("websiteUsernameId", req.query.websiteUsernameId);
        }
        query.set("readerId", req.user.id);
        for (const key of ["startDate", "endDate", "type", "level", "alertId"]) {
            if (typeof req.query[key] === "string" && req.query[key]) {
                query.set(key, req.query[key]);
            }
        }
        const result = await callPerfectFlow(`/risk/alerts?${query}`);
        return res.status(200).json({
            success: true,
            code: "RISK_ALERTS",
            message: "Notificaciones de riesgo.",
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

/** Marca un aviso como leído. Leerlo no autoriza ni paga un retiro. */
export const acknowledgeWithdrawalRisk = async (req, res, next) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId) {
            return res.status(503).json({
                success: false,
                code: "TENANT_NOT_CONFIGURED",
                message: "Configura el comercio de este Backoffice.",
                data: null,
                requestId: req.requestId
            });
        }
        const result = await callPerfectFlow(
            `/risk/alerts/${encodeURIComponent(req.params.id)}/acknowledge`,
            {
                method: "PATCH",
                body: {
                    clientId: clientId,
                    operator: req.user.username,
                    operatorId: req.user.id
                }
            },
        );
        return res.status(200).json({
            success: true,
            code: "RISK_ALERT_ACKNOWLEDGED",
            message: "Aviso leído.",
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

/** Resuelve una revisión con motivo, operador autenticado y huella de la evidencia revisada. */
export const decideWithdrawalRisk = async (req, res, next) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId) {
            return res.status(503).json({
                success: false,
                code: "TENANT_NOT_CONFIGURED",
                message: "Configura el comercio de este Backoffice.",
                data: null,
                requestId: req.requestId
            });
        }
        const result = await callPerfectFlow(
            `/risk/withdrawals/${encodeURIComponent(req.params.sessionId)}/decision`,
            {
                method: "PATCH",
                body: {
                    clientId: clientId,
                    operator: req.user.username,
                    operatorId: String(req.user.id),
                    operatorRole: req.user.role,
                    decision: req.body?.decision,
                    reason: req.body?.reason,
                    fingerprint: req.body?.fingerprint
                }
            },
        );
        return res.status(200).json({
            success: true,
            code: "RISK_REVIEW_DECIDED",
            message: "Decisión registrada; no representa un pago.",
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

/** Consulta solicitudes, evaluaciones y pagos persistentes; no depende del TTL de la sesión. */
export const getWithdrawalRiskHistory = async (req, res, next) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId) {
            return res.status(503).json({
                success: false,
                code: "TENANT_NOT_CONFIGURED",
                message: "Configura el comercio de este Backoffice.",
                data: null,
                requestId: req.requestId
            });
        }
        const query = new URLSearchParams({
            clientId: clientId,
            page: String(req.query.page || 1)
        });
        if (typeof req.query.websiteUsernameId === "string") {
            query.set("websiteUsernameId", req.query.websiteUsernameId);
        }
        for (const key of ["startDate", "endDate", "status", "method", "sessionId"]) {
            if (typeof req.query[key] === "string" && req.query[key]) {
                query.set(key, req.query[key]);
            }
        }
        const result = await callPerfectFlow(`/risk/withdrawals?${query}`);
        return res.status(200).json({
            success: true,
            code: "RISK_WITHDRAWALS",
            message: "Historial de retiros.",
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

/** Propaga la evaluación de ejemplo de Perfect Flow API, sin cálculos en Backoffice. */
export const previewWithdrawalRiskPolicy = async (req, res, next) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId) {
            return res.status(503).json({
                success: false,
                code: "TENANT_NOT_CONFIGURED",
                message: "Configura el comercio de este Backoffice.",
                data: null,
                requestId: req.requestId
            });
        }
        const result = await callPerfectFlow(
            "/risk/policy/preview",
            {
                method: "POST",
                body: {
                    clientId: clientId,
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

/** El motivo se recibe del operador; su identidad procede de la sesión autenticada. */
export async function attendWithdrawalAlert(req, res, next) {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId) {
            return res.status(503).json({
                success: false,
                code: "TENANT_NOT_CONFIGURED",
                message: "Configura el comercio de este Backoffice.",
                data: null,
                requestId: req.requestId
            });
        }
        const result = await callPerfectFlow(
            "/risk/alerts/" + encodeURIComponent(req.params.id) + "/attend",
            {
                method: "PATCH",
                body: {
                    clientId: clientId,
                    operator: req.user.username,
                    operatorId: req.user.id,
                    reason: req.body?.reason
                }
            },
        );
        return res.status(200).json({
            success: true,
            code: "RISK_ALERT_ATTENDED",
            message: "Atención registrada.",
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

/** Consulta el historial del cliente con los permisos del operador de este panel. */
export async function readCustomerRisk(req, res, next) {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId) {
            return res.status(503).json({
                success: false,
                code: "TENANT_NOT_CONFIGURED",
                message: "Configura el comercio de este Backoffice.",
                data: null,
                requestId: req.requestId
            });
        }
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

/** Revocación auditada. Los permisos se comprueban antes de llamar al canal del comercio. */
export const revokeCustomerRiskAuthorization = async (req, res) => {
    try {
        const result = await callPerfectFlow("/risk/authorizations/" + encodeURIComponent(req.params.id) + "/revoke", { method: "PATCH", body: {
            clientId: String(process.env.BACKOFFICE_CLIENT_ID || ""), operator: req.user.username,
            operatorId: String(req.user.id), operatorRole: req.user.role, reason: req.body?.reason
        } });
        return res.status(200).json(result);
    } catch (error) {
        console.error("RISK_AUTHORIZATION_REVOKE_ERROR", { requestId: req.requestId, code: error.code, message: error.message });
        return res.status(error.status || 500).json({ success: false, code: error.code || "INTERNAL_ERROR", message: error.status ? error.message : "No fue posible revocar la autorización.", requestId: req.requestId });
    }
};

export const refreshCustomerWithdrawalRisk = async (req, res) => {
    try {
        const result = await callPerfectFlow("/risk/withdrawals/" + encodeURIComponent(req.params.sessionId) + "/refresh", { method: "POST", body: {
            clientId: String(process.env.BACKOFFICE_CLIENT_ID || ""), operator: req.user.username,
            operatorId: String(req.user.id), operatorRole: req.user.role
        } });
        return res.status(200).json(result);
    } catch (error) {
        return res.status(error.status || 500).json({ success: false, code: error.code || "INTERNAL_ERROR", message: error.status ? error.message : "No se pudo actualizar la evaluación.", requestId: req.requestId });
    }
};
