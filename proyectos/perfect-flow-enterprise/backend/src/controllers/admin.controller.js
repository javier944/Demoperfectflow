/** Recibe las operaciones administrativas autenticadas y aplica el alcance concedido al operador. */
import AdminAuditLog from "../models/AdminAuditLog.js";
import { callPerfectFlow } from "../services/perfectFlow.service.js";
import { recordAudit } from "../services/audit.service.js";
/**
 * Consulta el catálogo de procesadores dentro del alcance permitido.
 */
export const getProcessors = async (req, res, next) => {
    try {
        const clientId = String(req.query.clientId ?? "").trim();
        const query = clientId ? `?clientId=${encodeURIComponent(clientId)}` : "";
        const result = await callPerfectFlow(`/processors${query}`);
        return res.status(200).json({
            success: true,
            code: "PROCESSORS_FOUND",
            message: "Permisos de procesadores.",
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
/**
 * Actualiza la autorización del procesador sin cambiar las reglas de confianza bancaria.
 */
export const updateProcessor = async (req, res, next) => {
    try {
        const clientId = String(req.body?.clientId ?? "").trim();
        const paymentProcessor = String(req.body?.paymentProcessor ?? "").trim().toLowerCase();
        const status = String(req.body?.status ?? "").trim().toLowerCase();
        const reason = String(req.body?.reason ?? "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(String(clientId ?? "").trim()) ||
            !/^[a-z0-9_-]{2,64}$/.test(paymentProcessor) ||
            !["active", "suspended", "revoked"].includes(status) ||
            reason.length < 12) {
            return res.status(400).json({
                success: false,
                code: "INVALID_PROCESSOR_PERMISSION",
                message: "Revisa cliente, procesador, estado y motivo de 12 caracteres como mínimo.",
                data: null,
                requestId: req.requestId
            });
        }
        await recordAudit({
            req,
            action: "processor_permission_requested",
            target: `${clientId}/${paymentProcessor}`,
            details: {
                status,
                reason
            }
        });
        const result = await callPerfectFlow(
            "/processors",
            {
                method: "PUT",
                body: {
                    clientId,
                    paymentProcessor,
                    status,
                    reason,
                    operatorId: req.user.username
                }
            },
        );
        await recordAudit({
            req,
            action: "processor_permission_applied",
            target: `${clientId}/${paymentProcessor}`,
            details: {
                status,
                reason
            }
        }).catch(error => console.error("POST_ACTION_AUDIT_ERROR", req.requestId, error.name));
        return res.status(200).json({
            success: true,
            code: "PROCESSOR_UPDATED",
            message: "Permiso actualizado.",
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
/**
 * Envía la decisión administrativa por el flujo de verificación existente.
 */

/**
 * Consulta las acciones registradas en la auditoría del sistema.
 */
export const getAudit = async (req, res, next) => {
    try {
        const page = Math.max(1, Math.min(10000, Number(req.query.page) || 1));
        const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 30));
        const collection = AdminAuditLog;
        const [total, data] = await Promise.all([
            collection.countDocuments({}),
            collection.find({}, {
                _id: 0
            }, {}).lean().sort({
                createdAt: -1
            }).skip((page - 1) * limit).limit(limit).exec(),
        ]);
        return res.status(200).json({
            success: true,
            code: "AUDIT_FOUND",
            message: "Registro de auditoría.",
            data: {
                page,
                limit,
                total,
                rows: data
            },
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
/**
 * Envía la evidencia aportada por el operador para la revisión de la cuenta.
 */
