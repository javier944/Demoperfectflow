import PortalUser from "../models/PortalUser.js";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { JWT_SECRET } from "../config/index.js";
import { recordAudit } from "../services/audit.service.js";
// Límite básico de peticiones públicas (en producción usar Redis / gateway compartido).

/**
 * Aplica los límites existentes a las solicitudes de acceso.
 */ /**
    * Aplica los límites existentes a las solicitudes de acceso.
    */

/**
 * Normaliza el correo antes de consultar o guardar el registro.
 */ /**
    * Normaliza el correo antes de consultar o guardar el registro.
    */
const cleanEmail = value => {
    return String(value ?? "").trim().toLowerCase();
};
/**
 * Comprueba el formato de correo aceptado por el módulo.
 */

const validEmail = email => {
    return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email) && email.length <= 254;
};
/**
 * Selecciona los datos de usuario que pueden incluirse en la respuesta.
 */

const safeUser = row => {
    return {
        id: String(row._id),
        email: row.email,
        companyName: row.companyName,
        clientId: row.clientId || null,
        status: row.status,
        createdAt: row.createdAt
    };
};
// Registro público: nunca se aprueba por sí mismo.
/**
 * Atiende POST /access/register; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const registerPortalUser = async (req, res, next) => {
    try {
        const email = cleanEmail(req.body?.email);
        const companyName = String(req.body?.companyName ?? "").trim();
        const password = String(req.body?.password || "");
        if (!validEmail(email) ||
            companyName.length < 3 ||
            companyName.length > 140 ||
            password.length < 14 ||
            password.length > 128) {
            return res.status(400).json({
                success: false,
                code: "INVALID_PORTAL_REGISTRATION",
                message: "Ingresa empresa, correo y contraseña de 14 a 128 caracteres.",
                data: null,
                requestId: req.requestId
            });
        }
        try {
            await PortalUser.create({
                email,
                companyName,
                passwordHash: await bcrypt.hash(password, 12),
                status: "pending",
                clientId: null,
                createdAt: new Date(),
                reviewedAt: null
            });
        } catch (error) {
            if (error.code === 11000) {
                return res.status(409).json({
                    success: false,
                    code: "EMAIL_EXISTS",
                    message: "Ya existe una solicitud para este correo.",
                    data: null,
                    requestId: req.requestId
                });
            }
            throw error;
        }
        return res.status(201).json({
            success: true,
            code: "ACCESS_REQUESTED",
            message: "Solicitud enviada. Un administrador debe aprobarla.",
            data: null,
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
 * Atiende POST /access/login; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const signInPortal = async (req, res, next) => {
    try {
        const email = cleanEmail(req.body?.email);
        const password = req.body?.password;
        // Rechazar cuerpos incompletos antes de consultar MongoDB o comparar contraseñas.
        if (!validEmail(email) || typeof password !== "string" || !password || password.length > 128) {
            return res.status(400).json({
                success: false,
                code: "LOGIN_DATA_REQUIRED",
                message: "Ingresa un correo válido y tu contraseña.",
                data: null,
                requestId: req.requestId
            });
        }
        const user = await PortalUser.findOne({
            email
        }).lean();
        const valid = user && (await bcrypt.compare(password, user.passwordHash));
        if (!valid) {
            return res.status(401).json({
                success: false,
                code: "LOGIN_FAILED",
                message: "Credenciales incorrectas.",
                data: null,
                requestId: req.requestId
            });
        }
        if (user.status !== "approved") {
            return res.status(403).json({
                success: false,
                code: "ACCESS_PENDING",
                message: "Tu acceso aún no ha sido aprobado o está suspendido.",
                data: null,
                requestId: req.requestId
            });
        }
        const token = jwt.sign(
            {
                portalId: String(user._id),
                scope: "landing_docs"
            },
            JWT_SECRET,
            {
                expiresIn: "2h",
                audience: "perfect-flow-docs",
                issuer: "perfect-flow-enterprise"
            },
        );
        return res.status(200).json({
            success: true,
            code: "PORTAL_LOGIN",
            message: "Acceso autorizado.",
            data: {
                token,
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
 * Atiende GET /access/me; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const getPortalIdentity = async (req, res, next) => {
    try {
        const token = String(req.headers.authorization || "").replace(/^Bearer\s+/i, "");
        let payload;
        try {
            payload = jwt.verify(
                token,
                JWT_SECRET,
                {
                    audience: "perfect-flow-docs",
                    issuer: "perfect-flow-enterprise"
                },
            );
        } catch {
            return res.status(401).json({
                success: false,
                code: "ACCESS_DENIED",
                message: "Inicia sesión para acceder a la documentación.",
                data: null,
                requestId: req.requestId
            });
        }
        if (payload.scope !== "landing_docs" || !payload.portalId) {
            return res.status(401).json({
                success: false,
                code: "ACCESS_DENIED",
                message: "Sesión inválida.",
                data: null,
                requestId: req.requestId
            });
        }
        const {
            ObjectId
        } = await import("mongodb");
        if (!ObjectId.isValid(payload.portalId)) {
            return res.status(401).json({
                success: false,
                code: "ACCESS_DENIED",
                message: "Sesión inválida.",
                data: null,
                requestId: req.requestId
            });
        }
        const user = await PortalUser.findOne({
            _id: new ObjectId(payload.portalId),
            status: "approved"
        }).lean();
        if (!user) {
            return res.status(403).json({
                success: false,
                code: "ACCESS_REVOKED",
                message: "Tu acceso fue revocado.",
                data: null,
                requestId: req.requestId
            });
        }
        return res.status(200).json({
            success: true,
            code: "ACCESS_GRANTED",
            message: "Acceso permitido.",
            data: safeUser(user),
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
 * Atiende GET /access/requests; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const listPortalRequests = async (req, res, next) => {
    try {
        const status = String(req.query.status ?? "").trim();
        const filter = status ? {
            status
        } : {};
        const page = Math.max(1, Math.min(10000, Number(req.query.page) || 1));
        const limit = Math.max(1, Math.min(100, Number(req.query.limit) || 30));
        const [rows, total] = await Promise.all([
            PortalUser.find(filter).lean().sort({
                createdAt: -1
            }).skip((page - 1) * limit).limit(limit).exec(),
            PortalUser.countDocuments(filter),
        ]);
        return res.status(200).json({
            success: true,
            code: "ACCESS_REQUESTS",
            message: "Solicitudes de documentación.",
            data: {
                rows: rows.map(safeUser),
                total,
                page,
                limit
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
 * Atiende PATCH /access/requests/:id; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
 */
export const reviewPortalRequest = async (req, res, next) => {
    try {
        const {
            ObjectId
        } = await import("mongodb");
        if (!ObjectId.isValid(req.params.id)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_ID",
                message: "Identificador incorrecto.",
                data: null,
                requestId: req.requestId
            });
        }
        const status = String(req.body?.status ?? "").trim();
        if (!["approved", "rejected", "suspended"].includes(status)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_STATUS",
                message: "Estado no permitido.",
                data: null,
                requestId: req.requestId
            });
        }
        const clientId = String(req.body?.clientId ?? "").trim() || null;
        if (clientId && !/^[a-zA-Z0-9._:-]{1,120}$/.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT_ID",
                message: "clientId inválido.",
                data: null,
                requestId: req.requestId
            });
        }
        const user = await PortalUser.findOneAndUpdate(
            {
                _id: new ObjectId(req.params.id)
            },
            {
                $set: {
                    status,
                    clientId,
                    reviewedAt: new Date(),
                    reviewedBy: req.user.id
                }
            },
            {
                returnDocument: "after"
            },
        ).lean();
        if (!user) {
            return res.status(404).json({
                success: false,
                code: "REQUEST_NOT_FOUND",
                message: "Solicitud no encontrada.",
                data: null,
                requestId: req.requestId
            });
        }
        await recordAudit({
            req,
            action: "portal_access_decision",
            target: req.params.id,
            details: {
                status,
                clientId
            }
        });
        return res.status(200).json({
            success: true,
            code: "ACCESS_UPDATED",
            message: "Solicitud actualizada.",
            data: safeUser(user),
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
