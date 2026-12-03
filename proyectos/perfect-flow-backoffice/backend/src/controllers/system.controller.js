import { getAccountStatement } from "../services/enterpriseCommercial.service.js";
/**
 * Confirma que el proceso HTTP está disponible; no sustituye una comprobación de MongoDB.
 * @param {import("express").Request} req Solicitud y rol autenticado cuando corresponde.
 * @param {import("express").Response} res Respuesta uniforme de la API.
 * @param {import("express").NextFunction} [next] Continúa únicamente si el rol permite consultar.
 */
export const getHealth = (req, res) => {
    try {
        return res.status(200).json({
            success: true,
            code: "HEALTH_OK",
            message: "Backoffice iniciado.",
            data: null,
            requestId: req.requestId
        });
    } catch (error) {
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
 * Devuelve el contrato 404 para rutas no registradas.
 * @param {import("express").Request} req Solicitud y rol autenticado cuando corresponde.
 * @param {import("express").Response} res Respuesta uniforme de la API.
 * @param {import("express").NextFunction} [next] Continúa únicamente si el rol permite consultar.
 */
export const notFound = (req, res) => {
    try {
        return res.status(404).json({
            success: false,
            code: "ROUTE_NOT_FOUND",
            message: "La ruta no existe.",
            data: null,
            requestId: req.requestId
        });
    } catch (error) {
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
 * Consulta el estado de cuenta del comercio configurado en este Backoffice.
 * @param {import("express").Request} req Solicitud y rol autenticado cuando corresponde.
 * @param {import("express").Response} res Respuesta uniforme de la API.
 * @param {import("express").NextFunction} [next] Continúa únicamente si el rol permite consultar.
 */
export const getBillingAccount = async (req, res) => {
    try {
        return res.status(200).json({
            success: true,
            code: "COMMERCIAL_ACCOUNT",
            message: "Estado de cuenta de tu comercio.",
            data: await getAccountStatement(),
            requestId: req.requestId
        });
    } catch (error) {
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
