import MerchantCompany from "../models/MerchantCompany.js";
import MerchantUserLimit from "../models/MerchantUserLimit.js";
import {
    getRateHistory,
    getExchangeRates,
    saveExchangeRate,
} from "../services/commercialBilling.service.js";
import { recordAudit } from "../services/audit.service.js";
/**
 * Atiende GET /:clientId/billing-rates/history; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const getCompanyRateHistory = async (req, res, next) => {
    try {
        return res.json({
            success: true,
            data: await getRateHistory(req.params.clientId)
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
 * Atiende GET /:clientId/exchange-rates; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const getRetiredExchangeRates = async (req, res, next) => {
    try {
        return res.json({
            success: true,
            data: await getExchangeRates(req.params.clientId)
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
 * Atiende POST /:clientId/exchange-rates; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const rejectExchangeRateChange = async (req, res, next) => {
    try {
        if (!(await MerchantCompany.findOne({
            clientId: req.params.clientId
        }).lean())) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                message: "La empresa no existe.",
                data: null,
                requestId: req.requestId
            });
        }
        const data = await saveExchangeRate({
            clientId: req.params.clientId,
            effectiveFrom: String(req.body?.effectiveFrom ?? "").trim(),
            rate: req.body?.rate,
            operator: req.user.username
        });
        await recordAudit({
            req,
            action: "exchange_rate_created",
            target: req.params.clientId,
            details: {
                effectiveFrom: data.effectiveFrom,
                rate: data.rate
            }
        });
        return res.status(201).json({
            success: true,
            data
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
 * Atiende GET /:clientId/user-limit; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const getCompanyUserLimit = async (req, res, next) => {
    try {
        const row = await MerchantUserLimit.findOne({
            clientId: req.params.clientId
        }).lean();
        return res.json({
            success: true,
            data: {
                clientId: req.params.clientId,
                maxActiveUsers: row?.maxActiveUsers ?? null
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
/**
 * Atiende PUT /:clientId/user-limit; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const updateCompanyUserLimit = async (req, res, next) => {
    try {
        const maxActiveUsers = req.body?.maxActiveUsers;
        if (!Number.isInteger(maxActiveUsers) || maxActiveUsers < 1 || maxActiveUsers > 100000) {
            return res.status(400).json({
                success: false,
                code: "INVALID_USER_LIMIT",
                message: "Configura un límite de 1 a 100000 usuarios activos.",
                data: null,
                requestId: req.requestId
            });
        }
        if (!(await MerchantCompany.findOne({
            clientId: req.params.clientId
        }).lean())) {
            return res.status(404).json({
                success: false,
                code: "COMPANY_NOT_FOUND",
                message: "La empresa no existe.",
                data: null,
                requestId: req.requestId
            });
        }
        await MerchantUserLimit.updateOne(
            {
                clientId: req.params.clientId
            },
            {
                $set: {
                    maxActiveUsers,
                    updatedBy: req.user.username,
                    updatedAt: new Date()
                }
            },
            {
                upsert: true
            },
        );
        await recordAudit({
            req,
            action: "user_limit_changed",
            target: req.params.clientId,
            details: {
                maxActiveUsers
            }
        });
        return res.json({
            success: true,
            data: {
                clientId: req.params.clientId,
                maxActiveUsers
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
