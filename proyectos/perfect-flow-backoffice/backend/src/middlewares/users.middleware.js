import AdminUser from "../models/AdminUser.js";
/**
 * Middleware users.middleware.js.
 * Comprueba las condiciones de acceso o entrada antes de ejecutar el controlador.
 */

import { ALL_ROLES } from "../config/roles.js";

/**
 * Comprueba que los roles recibidos pertenecen al catálogo permitido.
 */
export const checkRolesExisted = (req, res, next) => {
    try {
        const role = req.body?.role;
        if (role !== undefined && !ALL_ROLES.includes(role)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ROLE",
                message: "El rol indicado no existe.",
                data: null,
                requestId: req.requestId
            });
        }
        return next();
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
 * Impide registrar un nombre de usuario que ya existe.
 */
export const checkDuplicateUsername = async (req, res, next) => {
    try {
        const username = String(req.body?.username ?? "").trim().toLowerCase();
        if (!username) {
            return res.status(400).json({
                success: false,
                code: "USERNAME_REQUIRED",
                message: "El usuario es requerido.",
                data: null,
                requestId: req.requestId
            });
        }
        const existingUser = await AdminUser.findOne({
            username
        }).lean();
        if (existingUser) {
            return res.status(409).json({
                success: false,
                code: "USERNAME_IN_USE",
                message: "El usuario ya existe.",
                data: null,
                requestId: req.requestId
            });
        }
        return next();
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
