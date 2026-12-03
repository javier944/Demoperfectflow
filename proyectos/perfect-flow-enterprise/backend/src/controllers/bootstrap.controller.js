/** Atiende el aprovisionamiento inicial autorizado de Enterprise. */
import AdminUser from "../models/AdminUser.js";
import BootstrapLock from "../models/BootstrapLock.js";
import bcrypt from "bcryptjs";
import { timingSafeEqual } from "node:crypto";

/**
 * Compara los valores utilizando el mecanismo de seguridad existente.
 */
const equal = (a, b) => {
    if (!a || !b) {
        return false;
    }
    const left = Buffer.from(a);
    const right = Buffer.from(b);
    return left.length === right.length && timingSafeEqual(left, right);
};
// Aprovisionamiento inicial una sola vez por API.
// Requiere secreto de infraestructura, nunca enviado al frontend.

/**
 * Crea el administrador inicial bajo las restricciones de instalación existentes.
 */
export const bootstrapAdmin = async (req, res, next) => {
    try {
        const expected = process.env.ENTERPRISE_BOOTSTRAP_SECRET;
        if (!expected || expected.length < 32) {
            return res.status(503).json({
                success: false,
                code: "BOOTSTRAP_DISABLED",
                message: "El aprovisionamiento inicial está deshabilitado.",
                data: null,
                requestId: req.requestId
            });
        }
        if (!equal(req.get("X-Bootstrap-Secret"), expected)) {
            return res.status(403).json({
                success: false,
                code: "BOOTSTRAP_FORBIDDEN",
                message: "Acceso denegado.",
                data: null,
                requestId: req.requestId
            });
        }
        const username = String(req.body?.username ?? "").trim().toLowerCase();
        const password = req.body?.password;
        if (!/^[a-z0-9._-]{3,60}$/.test(username) ||
            typeof password !== "string" ||
            password.length < 14 ||
            password.length > 128) {
            return res.status(400).json({
                success: false,
                code: "INVALID_BOOTSTRAP_ADMIN",
                message: "Usuario y contraseña válida son obligatorios.",
                data: null,
                requestId: req.requestId
            });
        }
        if ((await AdminUser.countDocuments({})) !== 0) {
            return res.status(409).json({
                success: false,
                code: "ADMIN_ALREADY_EXISTS",
                message: "El administrador inicial ya existe.",
                data: null,
                requestId: req.requestId
            });
        }
        try {
            // _id fijo impide solicitudes paralelas creando administradores independientes.
            await BootstrapLock.create({
                _id: "initial_admin",
                createdAt: new Date()
            });
        } catch (error) {
            if (error.code === 11000) {
                return res.status(409).json({
                    success: false,
                    code: "BOOTSTRAP_ALREADY_USED",
                    message: "Aprovisionamiento utilizado.",
                    data: null,
                    requestId: req.requestId
                });
            }
            throw error;
        }
        // Si el proceso falla, conservar bloqueo y solicitar recuperación supervisada.
        await AdminUser.create({
            username,
            passwordHash: await bcrypt.hash(password, 12),
            role: "admin",
            active: true,
            tokenVersion: 0,
            createdAt: new Date(),
            updatedAt: new Date()
        });
        return res.status(201).json({
            success: true,
            code: "INITIAL_ADMIN_CREATED",
            message: "Administrador inicial creado por API.",
            data: {
                username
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
