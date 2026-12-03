import MerchantUserLimit from "../models/MerchantUserLimit.js";
import { calculateClientBilling } from "../services/commercialBilling.service.js";
import { getAccountStatement } from "../services/commercialLedger.service.js";
/** Canal entre backends. Nunca aceptar un token de usuario del navegador. */
/**
 * Atiende GET /clients/:clientId/billing; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const getInternalBilling = async (req, res, next) => {
    try {
        const data = await calculateClientBilling({
            clientId: req.params.clientId,
            startDate: req.query.startDate,
            endDate: req.query.endDate,
            eventFilters: req.query
        });
        return res.status(200).json({
            success: true,
            code: "COMMERCIAL_BILLING",
            message: "Importes del comercio.",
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
 * Atiende GET /clients/:clientId/account; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const getInternalAccount = async (req, res, next) => {
    try {
        const data = await getAccountStatement(req.params.clientId);
        return res.status(200).json({
            success: true,
            code: "COMMERCIAL_ACCOUNT",
            message: "Estado de cuenta comercial.",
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
 * Atiende GET /clients/:clientId/limits; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const getInternalUserLimit = async (req, res, next) => {
    try {
        const clientId = req.params.clientId;
        if (!/^[a-zA-Z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT_ID",
                message: "Empresa inválida.",
                data: null,
                requestId: req.requestId
            });
        }
        const result = await MerchantUserLimit.findOne({
            clientId
        }).lean();
        return res.status(200).json({
            success: true,
            code: "COMMERCIAL_USER_LIMIT",
            message: "Límite de usuarios del comercio.",
            data: {
                clientId,
                maxActiveUsers: result?.maxActiveUsers ?? null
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
