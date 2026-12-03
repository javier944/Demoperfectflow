/** Recibe el aprovisionamiento autorizado desde Enterprise para el Backoffice del comercio. */

import AdminUser from "../models/AdminUser.js";
import AdminAuditLog from "../models/AdminAuditLog.js";
import bcrypt from "bcryptjs";
const role = "superadmin";

/**
 * Selecciona los datos de usuario que pueden incluirse en la respuesta.
 */
const safeUser = user => {
    return user ? {
        id: String(user._id),
        username: user.username,
        role: user.role,
        active: user.active,
        createdAt: user.createdAt
    } : null;
};

/** Consulta su existencia sin mostrar hash ni secretos. */
export const getSuperadminStatus = async (req, res, next) => {
    try {
        const user = await AdminUser.findOne({
            role
        }).lean();
        return res.status(200).json({
            success: true,
            code: "BACKOFFICE_SUPERADMIN_STATUS",
            message: "Estado del superadmin.",
            data: {
                clientId: process.env.BACKOFFICE_CLIENT_ID,
                configured: Boolean(user),
                user: safeUser(user)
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
 * Enterprise crea una única cuenta superadmin de forma explícita.
 * No se permite cambiar ni reemplazar un superadmin preexistente accidentalmente.
 */
export const createSuperadmin = async (req, res, next) => {
    try {
        const username = String(req.body?.username ?? "").trim().toLowerCase();
        const password = req.body?.password;
        if (!/^[a-z0-9._-]{3,60}$/.test(username)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_USERNAME",
                message: "El usuario debe tener de 3 a 60 caracteres válidos.",
                data: null,
                requestId: req.requestId
            });
        }
        if (typeof password !== "string" || password.length < 14 || password.length > 128) {
            return res.status(400).json({
                success: false,
                code: "INVALID_PASSWORD",
                message: "La contraseña debe tener entre 14 y 128 caracteres.",
                data: null,
                requestId: req.requestId
            });
        }
        if (await AdminUser.findOne({
            role
        }).lean()) {
            return res.status(409).json({
                success: false,
                code: "SUPERADMIN_ALREADY_EXISTS",
                message: "Este Backoffice ya tiene un superadmin. No se creó otra cuenta.",
                data: null,
                requestId: req.requestId
            });
        }
        const now = new Date();
        const user = {
            username,
            passwordHash: await bcrypt.hash(password, 12),
            role,
            active: true,
            tokenVersion: 0,
            registrationStatus: "approved",
            createdAt: now,
            updatedAt: now,
            provisionedBy: "enterprise"
        };
        let result;
        try {
            result = await AdminUser.create(user);
        } catch (error) {
            if (error.code === 11000) {
                return res.status(409).json({
                    success: false,
                    code: "SUPERADMIN_CONFLICT",
                    message: "El usuario ya existe o se creó un superadmin simultáneamente.",
                    data: null,
                    requestId: req.requestId
                });
            }
            throw error;
        }

        // Auditoría sin contraseña, ni siquiera cifrada.
        await AdminAuditLog.create({
            operatorId: "enterprise",
            operatorName: req.enterpriseOperator,
            action: "superadmin_created_from_enterprise",
            target: username,
            details: {
                clientId: process.env.BACKOFFICE_CLIENT_ID
            },
            requestId: req.requestId,
            createdAt: now
        });
        return res.status(201).json({
            success: true,
            code: "BACKOFFICE_SUPERADMIN_CREATED",
            message: "Superadmin creado. Ya puede iniciar sesión y gestionar usuarios de su comercio.",
            data: {
                clientId: process.env.BACKOFFICE_CLIENT_ID,
                user: safeUser({
                    ...user,
                    _id: result._id
                })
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
