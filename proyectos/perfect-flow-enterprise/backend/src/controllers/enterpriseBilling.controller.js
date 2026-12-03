import { recordAudit } from "../services/audit.service.js";
import { billingSummary, clientSummary } from "../services/enterpriseSummary.service.js";
import { runMonthlyBilling, listMonthlyJobs } from "../services/monthlyBilling.service.js";
// Registro público: nunca se aprueba por sí mismo.
/**
 * Atiende POST /access/register; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */

/**
 * Atiende GET /billing/monthly-jobs; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const getMonthlyBillingJobs = async (req, res, next) => {
    try {
        return res.status(200).json({
            success: true,
            code: "BILLING_MONTHLY_JOBS",
            message: "Resultados de cierres mensuales.",
            data: await listMonthlyJobs(),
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
 * Atiende POST /billing/run-monthly; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const executeMonthlyBilling = async (req, res, next) => {
    try {
        const data = await runMonthlyBilling({
            operator: req.user.username
        });
        await recordAudit({
            req,
            action: "monthly_billing_executed",
            target: data.startDate,
            details: {
                endDate: data.endDate,
                results: data.results.map(({
                    clientId,
                    status
                }) => ({
                    clientId,
                    status
                }))
            }
        });
        return res.status(200).json({
            success: true,
            code: "BILLING_MONTHLY_PROCESSED",
            message: "Se revisó el cierre del mes anterior por comercio.",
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
/**
 * Atiende GET /billing/summary; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const getEnterpriseBillingSummary = async (req, res, next) => {
    try {
        return res.status(200).json({
            success: true,
            code: "BILLING_SUMMARY",
            message: "Resumen de facturación por empresa.",
            data: await billingSummary(req.query),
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
 * Atiende GET /clients/summary; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const getEnterpriseClientSummary = async (req, res, next) => {
    try {
        return res.status(200).json({
            success: true,
            code: "CLIENTS_SUMMARY",
            message: "Actividad de todos los comercios.",
            data: await clientSummary(req.query),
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
