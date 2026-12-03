import MerchantCompany from "../models/MerchantCompany.js";
/** Gestiona permisos de procesadores, tarifas USD y consultas informativas de facturación por comercio. */
import {
    saveRateHistory,
    calculateClientBilling,
    getCurrentRates,
} from "../services/commercialBilling.service.js";
import { summaryRange } from "../services/enterpriseSummary.service.js";
import { callPerfectFlow } from "../services/perfectFlow.service.js";
import { recordAudit } from "../services/audit.service.js";

/**
 * Comprueba el formato del identificador de comercio.
 */

/**
 * Consulta los permisos de procesadores del comercio.
 */
export const getProcessorPermissions = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT",
                message: "clientId inválido.",
                data: null,
                requestId: req.requestId
            });
        }
        const company = await MerchantCompany.findOne({
            clientId
        }).lean();
        if (!company) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                message: "Empresa no encontrada.",
                data: null,
                requestId: req.requestId
            });
        }
        const result = await callPerfectFlow(`/processors?clientId=${encodeURIComponent(clientId)}`);
        return res.json({
            success: true,
            data: result.data || []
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
 * Actualiza la autorización del procesador conservando la auditoría existente.
 */
export const setProcessorPermission = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT",
                message: "clientId inválido.",
                data: null,
                requestId: req.requestId
            });
        }
        const company = await MerchantCompany.findOne({
            clientId
        }).lean();
        if (!company) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                message: "Empresa no encontrada.",
                data: null,
                requestId: req.requestId
            });
        }
        const paymentProcessor = String(req.body?.paymentProcessor ?? "").trim().toLowerCase();
        const status = String(req.body?.status ?? "").trim().toLowerCase();
        const reason = String(req.body?.reason ?? "").trim();
        if (!/^[a-z0-9_-]{2,64}$/.test(paymentProcessor) ||
            !["active", "suspended", "revoked"].includes(status) ||
            reason.length < 12 ||
            reason.length > 1000) {
            return res.status(400).json({
                success: false,
                code: "INVALID_PROCESSOR_PERMISSION",
                message: "Procesador, estado y motivo de 12 a 1000 caracteres son requeridos.",
                data: null,
                requestId: req.requestId
            });
        }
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
            action: "processor_permission_updated",
            target: clientId,
            details: {
                paymentProcessor,
                status,
                reason
            }
        });
        return res.json({
            success: true,
            data: result.data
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
 * Consulta las tarifas comerciales configuradas para el comercio.
 */
export const getBillingRates = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT",
                message: "clientId inválido.",
                data: null,
                requestId: req.requestId
            });
        }
        const company = await MerchantCompany.findOne({
            clientId
        }).lean();
        if (!company) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                message: "Empresa no encontrada.",
                data: null,
                requestId: req.requestId
            });
        }
        const rows = await getCurrentRates(clientId);
        return res.json({
            success: true,
            data: rows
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
 * Valida los datos de la tarifa y registra su cambio mediante el servicio comercial.
 */
export const setBillingRate = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT",
                message: "clientId inválido.",
                data: null,
                requestId: req.requestId
            });
        }
        const company = await MerchantCompany.findOne({
            clientId
        }).lean();
        if (!company) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                message: "Empresa no encontrada.",
                data: null,
                requestId: req.requestId
            });
        }
        const eventType = String(req.body?.eventType ?? "").trim();
        const unitPrice = req.body?.unitPrice;
        const currency = String((req.body?.currency || "USD") ?? "").trim().toUpperCase();
        const active = req.body?.active;
        if (!/^[a-z][a-z0-9_]{1,79}$/.test(eventType) ||
            typeof unitPrice !== "number" ||
            !Number.isFinite(unitPrice) ||
            unitPrice < 0 ||
            unitPrice > 1000000 ||
            currency !== "USD" ||
            typeof active !== "boolean") {
            return res.status(400).json({
                success: false,
                code: "INVALID_BILLING_RATE",
                message: "Indica concepto, precio numérico en USD y estado válido.",
                data: null,
                requestId: req.requestId
            });
        }
        const saved = await saveRateHistory({
            clientId,
            eventType,
            unitPrice,
            currency,
            active,
            operator: req.user.username
        });
        await recordAudit({
            req,
            action: "billing_rate_updated",
            target: clientId,
            details: {
                eventType,
                unitPrice,
                currency,
                active,
                date: saved.date,
                time: saved.time
            }
        });
        return res.json({
            success: true,
            data: {
                clientId,
                eventType,
                unitPrice,
                currency,
                active,
                date: saved.date,
                time: saved.time
            }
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

// Proyección informativa: NO genera una factura fiscal ni marca eventos como facturados.

/**
 * Devuelve el cálculo informativo del comercio sin crear un cierre.
 */
export const previewBilling = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        if (!/^[A-Za-z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT",
                message: "clientId inválido.",
                data: null,
                requestId: req.requestId
            });
        }
        const company = await MerchantCompany.findOne({
            clientId
        }).lean();
        if (!company) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                message: "Empresa no encontrada.",
                data: null,
                requestId: req.requestId
            });
        }
        const {
            startDate,
            endDate
        } = summaryRange({
            ...req.query,
            clientId
        });
        const summary = await calculateClientBilling({
            clientId,
            startDate,
            endDate
        });
        const rows = summary.rows;
        return res.json({
            success: true,
            data: {
                clientId,
                startDate,
                endDate,
                rows,
                totals: summary.totals,
                note: summary.note
            }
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
