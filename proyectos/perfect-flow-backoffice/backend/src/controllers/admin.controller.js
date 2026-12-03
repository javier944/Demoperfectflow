/** Recibe las operaciones administrativas autenticadas y aplica el alcance concedido al operador. */
import AdminAuditLog from "../models/AdminAuditLog.js";
import { callPerfectFlow } from "../services/perfectFlow.service.js";
import { recordAudit } from "../services/audit.service.js";
// Nunca tomar el comercio autorizado del body del navegador.

/**
 * Obtiene el comercio permitido para la sesión administrativa.
 */
const scopedClientId = requested => {
    const own = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
    if (!own) {
        const tenantNotConfiguredError = new Error("Comercio no configurado.");
        tenantNotConfiguredError.status = 503;
        tenantNotConfiguredError.code = "TENANT_NOT_CONFIGURED";
        throw tenantNotConfiguredError;
    }
    if (requested && String(requested).trim() !== own) {
        const clientScopeForbiddenError = new Error("Este backoffice no puede modificar otro cliente.");
        clientScopeForbiddenError.status = 403;
        clientScopeForbiddenError.code = "CLIENT_SCOPE_FORBIDDEN";
        throw clientScopeForbiddenError;
    }
    return own;
};

/**
 * Consulta el catálogo de procesadores dentro del alcance permitido.
 */
export const getProcessors = async (req, res, next) => {
    try {
        const clientId = scopedClientId(String(req.query.clientId ?? "").trim());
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

// Commerce Backoffices may view permissions but never grant their own processor access.
// Enterprise is the sole authority for processor authorization and revocation.

/**
 * Actualiza la autorización del procesador sin cambiar las reglas de confianza bancaria.
 */
export const updateProcessor = (req, res) => {
    return res.status(403).json({
        success: false,
        code: "PROCESSOR_MANAGED_BY_ENTERPRISE",
        message: "Los permisos de procesadores se administran desde Perfect Flow Enterprise.",
        data: null,
        requestId: req.requestId
    });
};

/**
 * Envía la decisión administrativa por el flujo de verificación existente.
 */
export const updateVerification = async (req, res, next) => {
    try {
        const clientId = scopedClientId(String(req.body?.clientId ?? "").trim());
        const status = String(req.body?.status ?? "").trim();
        const reason = String(req.body?.reason ?? "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(String(clientId ?? "").trim()) ||
            !["verified", "review", "rejected"].includes(status) ||
            reason.length < 12) {
            return res.status(400).json({
                success: false,
                code: "INVALID_DECISION",
                message: "Cliente, estado y motivo de al menos 12 caracteres son requeridos.",
                data: null,
                requestId: req.requestId
            });
        }
        if (!/^[a-f\d]{24}$/i.test(req.params.id)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_VERIFICATION_ID",
                message: "Identificador no válido.",
                data: null,
                requestId: req.requestId
            });
        }
        await recordAudit({
            req,
            action: "account_decision_requested",
            target: req.params.id,
            details: {
                clientId,
                status,
                reason
            }
        });
        const result = await callPerfectFlow(
            `/verifications/${req.params.id}/decision`,
            {
                method: "PATCH",
                body: {
                    clientId,
                    status,
                    authorizationReason: reason,
                    operatorId: req.user.username
                }
            },
        );
        await recordAudit({
            req,
            action: "account_decision_applied",
            target: req.params.id,
            details: {
                clientId,
                status,
                reason
            }
        }).catch(error => console.error("POST_ACTION_AUDIT_ERROR", req.requestId, error.name));
        return res.status(200).json({
            success: true,
            code: "DECISION_RECORDED",
            message: "Decisión registrada en Perfect Flow.",
            data: result,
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
export const submitVerificationEvidence = async (req, res, next) => {
    try {
        const clientId = scopedClientId(String(req.body?.clientId ?? "").trim());
        const beneficiaryName = String(req.body?.beneficiaryName ?? "").trim();
        const evidenceSource = String(req.body?.evidenceSource ?? "").trim();
        const evidenceReference = String(req.body?.evidenceReference ?? "").trim();
        const reason = String(req.body?.reason ?? "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(String(clientId ?? "").trim()) ||
            beneficiaryName.length < 5 ||
            evidenceReference.length < 8 ||
            !["bank_document", "bank_confirmation", "processor_certificate"].includes(evidenceSource) ||
            reason.length < 12) {
            return res.status(400).json({
                success: false,
                code: "INVALID_BANK_EVIDENCE",
                message: "Titular, fuente, referencia y motivo son obligatorios.",
                data: null,
                requestId: req.requestId
            });
        }
        await recordAudit({
            req,
            action: "bank_evidence_submitted",
            target: req.params.id,
            details: {
                clientId,
                evidenceSource,
                evidenceReference,
                reason
            }
        });
        const result = await callPerfectFlow(
            `/verifications/${req.params.id}/evidence`,
            {
                method: "PATCH",
                body: {
                    clientId,
                    beneficiaryName,
                    evidenceSource,
                    evidenceReference,
                    reason,
                    operatorId: req.user.username
                }
            },
        );
        return res.status(200).json({
            success: true,
            code: "EVIDENCE_IN_REVIEW",
            message: "Evidencia registrada para revisión.",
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
