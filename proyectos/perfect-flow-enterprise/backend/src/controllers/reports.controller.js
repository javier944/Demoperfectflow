/** Construye filtros permitidos, consultas paginadas y exportaciones por comercio sobre modelos de lectura. */
import { calculateClientBilling } from "../services/commercialBilling.service.js";
import {
    getClientsReport,
    getDepositsReport,
    getManualVerificationsReport,
    getValidationsReport,
    getWithdrawalsReport,
    getBillingReport,
    getAccountsReport,
    getActivityByClient,
    getDashboard,
    getDailyReport,
    exportReport,
    createXlsx,
} from "../services/reports.service.js";
import { getSharedClabesAnalysis } from "../services/sharedClabes.service.js";

/**
 * Responde con los indicadores del panel administrativo.
 */
export const dashboard = async (req, res, next) => {
    try {
        return res.status(200).json({
            success: true,
            code: "DASHBOARD",
            message: "Indicadores operativos.",
            data: await getDashboard(req.query),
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
/** Consulta clientes con sus filtros, permisos y paginación. */
export const getClients = async (req, res, next) => {
    try {
        const result = await getClientsReport(req.query, req.user.role);
        return res.status(200).json({
            success: true,
            code: "REPORT_FOUND",
            message: "Reporte consultado correctamente.",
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
/** Consulta depósitos con sus filtros, permisos y paginación. */
export const getDeposits = async (req, res, next) => {
    try {
        const result = await getDepositsReport(req.query, req.user.role);
        return res.status(200).json({
            success: true,
            code: "REPORT_FOUND",
            message: "Reporte consultado correctamente.",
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
/** Consulta verificaciones manuales con sus filtros, permisos y paginación. */
export const getManualVerifications = async (req, res, next) => {
    try {
        const result = await getManualVerificationsReport(req.query, req.user.role);
        if (req.query.startDate && req.query.endDate) {
            const prices = await calculateClientBilling({
                startDate: req.query.startDate,
                endDate: req.query.endDate,
                clientId: req.query.clientId || "",
                eventFilters: {
                    websiteUsernameId: req.query.websiteUsernameId,
                    eventType: "manual_bank_account_verification"
                }
            });
            const byId = new Map(prices.rows.map(row => [String(row._id), row]));
            const byVerification = new Map(prices.rows.filter(row => ["bank_account_verification", "manual_bank_account_verification"].includes(row.eventType)).map(row => [String(row.accountVerificationId || row.referenceId), row]));
            result.rows = result.rows.map(row => {
                const matched = byVerification.get(String(row._id));
                return matched ? {
                    ...row,
                    verificationSource: matched.verificationSource,
                    billingConcept: matched.billingConcept,
                    unitPrice: matched.unitPrice,
                    currency: matched.currency,
                    amountUsd: matched.amountUsd,
                    pricingIssue: matched.pricingIssue,
                    billedStatus: matched.status
                } : row;
            });
            result.billingTotals = prices.totals;
            result.billingTotalsLabel = "Servicios manuales facturables del período y usuario; incluye todos los estados de verificación";
            result.billingNote = prices.note;
        }
        return res.status(200).json({
            success: true,
            code: "REPORT_FOUND",
            message: "Reporte consultado correctamente.",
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
/** Consulta validaciones con sus filtros, permisos y paginación. */
export const getValidations = async (req, res, next) => {
    try {
        const result = await getValidationsReport(req.query, req.user.role);
        return res.status(200).json({
            success: true,
            code: "REPORT_FOUND",
            message: "Reporte consultado correctamente.",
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
/** Consulta retiros con sus filtros, permisos y paginación. */
export const getWithdrawals = async (req, res, next) => {
    try {
        const result = await getWithdrawalsReport(req.query, req.user.role);
        return res.status(200).json({
            success: true,
            code: "REPORT_FOUND",
            message: "Reporte consultado correctamente.",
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
/** Consulta eventos facturables con sus filtros, permisos y paginación. */
export const getBillingEvents = async (req, res, next) => {
    try {
        const result = await getBillingReport(req.query, req.user.role);
        if (req.query.startDate && req.query.endDate) {
            const prices = await calculateClientBilling({
                startDate: req.query.startDate,
                endDate: req.query.endDate,
                clientId: req.query.clientId || "",
                eventFilters: req.query
            });
            const byId = new Map(prices.rows.map(row => [String(row._id), row]));
            const byVerification = new Map(prices.rows.filter(row => ["bank_account_verification", "manual_bank_account_verification"].includes(row.eventType)).map(row => [String(row.accountVerificationId || row.referenceId), row]));
            result.rows = result.rows.map(row => {
                const matched = byId.get(String(row._id));
                return matched ? {
                    ...row,
                    verificationSource: matched.verificationSource,
                    billingConcept: matched.billingConcept,
                    unitPrice: matched.unitPrice,
                    currency: matched.currency,
                    amountUsd: matched.amountUsd,
                    pricingIssue: matched.pricingIssue,
                    billedStatus: matched.status
                } : row;
            });
            result.billingTotals = prices.totals;
            result.billingTotalsLabel = "Importes de eventos facturables que coinciden con los filtros (todas las páginas)";
            result.billingNote = prices.note;
        }
        return res.status(200).json({
            success: true,
            code: "REPORT_FOUND",
            message: "Reporte consultado correctamente.",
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
/** Consulta cuentas bancarias con sus filtros, permisos y paginación. */
export const getAccounts = async (req, res, next) => {
    try {
        const result = await getAccountsReport(req.query, req.user.role);
        return res.status(200).json({
            success: true,
            code: "REPORT_FOUND",
            message: "Reporte consultado correctamente.",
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
/** Consulta actividad por cliente con sus filtros, permisos y paginación. */
export const getClientActivity = async (req, res, next) => {
    try {
        const result = await getActivityByClient(req.query, req.user.role);
        return res.status(200).json({
            success: true,
            code: "REPORT_FOUND",
            message: "Reporte consultado correctamente.",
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
/** Responde a nombres no registrados sin permitir consultar una colección arbitraria. */
export const reportNotFound = (req, res) => {
    return res.status(404).json({
        success: false,
        code: "REPORT_NOT_FOUND",
        message: "El reporte no existe.",
        data: null,
        requestId: req.requestId
    });
};
/** Entrega el resumen diario calculado sobre todo el período autorizado. */
export const daily = async (req, res, next) => {
    try {
        const data = await getDailyReport(req.query);
        let commercialWarning = data.commercialWarning || null;
        try {
        const prices = await calculateClientBilling({
            startDate: req.query.startDate,
            endDate: req.query.endDate,
            clientId: req.query.clientId || ""
        });
        const perDay = new Map();
        for (const event of prices.rows) {
            const result = perDay.get(event.createdDate) ||
                {
                    amountUsd: 0,
                    unpricedEvents: 0
                };
            if (event.missingRate) {
                result.unpricedEvents++;
            } else {
                result.amountUsd += event.amountUsd;
            }
            perDay.set(event.createdDate, result);
        }
        for (const row of data) {
            const money = perDay.get(row.date);
            row.billingAmountUsd = Math.round((money?.amountUsd || 0) * 100) / 100;
            row.unpricedEvents = money?.unpricedEvents || 0;
        }
        } catch (error) {
            commercialWarning = "Los movimientos están disponibles; no fue posible calcular la facturación comercial.";
            console.error("DAILY_COMMERCIAL_UNAVAILABLE", { requestId: req.requestId, code: error.code, message: error.message });
            for (const row of data) { row.billingAmountUsd = null; row.unpricedEvents = null; row.billingUnavailable = true; row.billingWarning = "Cálculo comercial no disponible; los movimientos operativos se conservan."; }
        }
        return res.status(200).json({
            success: true,
            code: "DAILY_REPORT",
            message: "Reporte diario generado.",
            data: data,
            commercialWarning,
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
 * Responde con el análisis de coincidencias de CLABE.
 */
export const sharedClabes = async (req, res, next) => {
    try {
        const result = await getSharedClabesAnalysis(req.query, req.user.role);
        return res.status(200).json({
            success: true,
            code: "SHARED_CLABES",
            message: "Análisis de CLABEs compartidas.",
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
 * Prepara la descarga solicitada mediante el flujo del módulo.
 */
export const download = async (req, res, next) => {
    try {
        const name = req.params.name;
        const rows = await exportReport(name, req.query, req.user.role);
        try {
        if (["billing", "manual_verifications", "daily"].includes(name) &&
            req.query.startDate &&
            req.query.endDate) {
            const prices = await calculateClientBilling({
                startDate: req.query.startDate,
                endDate: req.query.endDate,
                clientId: req.query.clientId || ""
            });
            if (name === "daily") {
                const perDay = new Map();
                for (const event of prices.rows) {
                    const value = perDay.get(event.createdDate) ||
                        {
                            sum: 0,
                            missing: 0
                        };
                    if (event.missingRate) {
                        value.missing++;
                    } else {
                        value.sum += event.amountUsd;
                    }
                    perDay.set(event.createdDate, value);
                }
                for (const row of rows) {
                    const value = perDay.get(row.date);
                    row.billingAmountUsd = Math.round((value?.sum || 0) * 100) / 100;
                    row.unpricedEvents = value?.missing || 0;
                }
            } else {
                const map = new Map(prices.rows.map(row => [String(name === "billing" ? row._id : row.accountVerificationId || row.referenceId), row]));
                for (const row of rows) {
                    const value = map.get(String(row._id));
                    if (value) {
                        Object.assign(
                            row,
                            {
                                verificationSource: value.verificationSource,
                                billingConcept: value.billingConcept,
                                unitPrice: value.unitPrice,
                                currency: value.currency,
                                amountUsd: value.amountUsd,
                                pricingIssue: value.pricingIssue,
                                billedStatus: value.status
                            },
                        );
                    }
                }
            }
        }
        } catch (error) {
            if (name !== "daily") throw error;
            console.error("DAILY_EXPORT_COMMERCIAL_UNAVAILABLE", { requestId: req.requestId, code: error.code, message: error.message });
            for (const row of rows) { row.billingAmountUsd = null; row.unpricedEvents = null; row.billingUnavailable = true; row.billingWarning = "Cálculo comercial no disponible; los movimientos operativos se conservan."; row.billingNote = "Facturación comercial no disponible"; }
        }
        const file = await createXlsx(name, rows);
        res.set("Content-Type", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet");
        res.set("Content-Disposition", `attachment; filename="perfect-flow-${name}.xlsx"`);
        return res.send(Buffer.from(file));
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
/** Resumen monetario por período; nunca registra cargos nuevos. */
export const billingPreview = async (req, res, next) => {
    try {
        const data = await calculateClientBilling({
            startDate: req.query.startDate,
            endDate: req.query.endDate,
            clientId: req.query.clientId || ""
        });
        return res.status(200).json({
            success: true,
            code: "BILLING_PREVIEW",
            message: "Estimación de facturación.",
            data: data,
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
