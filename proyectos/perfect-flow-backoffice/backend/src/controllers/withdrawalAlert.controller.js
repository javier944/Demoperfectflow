import MerchantWithdrawalAlert from "../models/MerchantWithdrawalAlert.js";
/** Valida la configuración de alertas informativas de retiro; no modifica autorizaciones bancarias. */

import { recordAudit } from "../services/audit.service.js";

/** Configuración informativa por comercio. No bloquea ni autoriza movimientos. */

const allowedStatuses = new Set(["pending", "approved", "rejected", "expired", "review", "canceled"]);

/**
 * Valida el comercio al que pertenece la configuración.
 */

/**
 * Consulta la configuración informativa de avisos de retiro.
 */
export const getWithdrawalAlert = async (req, res, next) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId) {
            return res.status(503).json({
                success: false,
                code: "TENANT_NOT_CONFIGURED",
                message: "Comercio no configurado.",
                data: null,
                requestId: req.requestId
            });
        }
        const saved = await MerchantWithdrawalAlert.findOne({
            clientId
        }).lean();
        return res.status(200).json({
            success: true,
            code: "WITHDRAWAL_ALERT",
            message: "Alerta consultada.",
            data: {
                enabled: saved?.enabled === true,
                statuses: saved?.statuses || ["pending"],
                message: saved?.message || "Revisa la sesión y la evidencia bancaria antes de continuar.",
                minAmount: saved?.minAmount ?? null,
                currency: saved?.currency || "MXN"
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
 * Valida y guarda el aviso sin autorizar ni bloquear retiros.
 */
export const saveWithdrawalAlert = async (req, res, next) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "").trim();
        if (!clientId) {
            return res.status(503).json({
                success: false,
                code: "TENANT_NOT_CONFIGURED",
                message: "Comercio no configurado.",
                data: null,
                requestId: req.requestId
            });
        }
        const {
            enabled,
            statuses,
            message,
            minAmount = null,
            currency
        } = req.body || {};
        if (typeof enabled !== "boolean" ||
            !(statuses instanceof Array) ||
            !statuses.length ||
            statuses.length > 6 ||
            statuses.some(status => !allowedStatuses.has(status)) ||
            typeof message !== "string" ||
            message.trim().length < 10 ||
            message.trim().length > 240 ||
                minAmount !== null &&
                (typeof minAmount !== "number" || !Number.isFinite(minAmount) || minAmount < 0) ||
            currency !== undefined && !["MXN", "USD"].includes(currency)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ALERT_SETTINGS",
                message: "Indica si la alerta está activa, estados válidos y un mensaje de 10 a 240 caracteres.",
                data: null,
                requestId: req.requestId
            });
        }
        const values = {
            enabled,
            statuses: Array.from(new Set(statuses)),
            message: message.trim(),
            minAmount
        };
        if (currency !== undefined) {
            values.currency = currency;
        }
        await MerchantWithdrawalAlert.updateOne(
            {
                clientId
            },
            {
                $set: {
                    ...values,
                    updatedAt: new Date(),
                    updatedBy: req.user.username
                }
            },
            {
                upsert: true
            },
        );
        await recordAudit({
            req,
            action: "withdrawal_alert_changed",
            target: clientId,
            details: {
                enabled,
                statuses: values.statuses
            }
        });
        return res.status(200).json({
            success: true,
            code: "WITHDRAWAL_ALERT_SAVED",
            message: "Alerta informativa actualizada; no modifica la autorización de retiros.",
            data: values,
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
