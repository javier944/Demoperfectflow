import AdminUser from "../models/AdminUser.js";
/**
 * Middleware auth.js.
 * Comprueba las condiciones de acceso o entrada antes de ejecutar el controlador.
 */
import jwt from "jsonwebtoken";
import { ObjectId } from "mongodb";
import { JWT_SECRET } from "../config/index.js";

/**
 * Verifica el token y la sesión antes de permitir el acceso al recurso.
 */
export const protectPage = async (req, res, next) => {
    try {
        const header = req.get("Authorization") || "";
        if (!header.startsWith("Bearer ")) {
            return res.status(401).json({
                success: false,
                code: "AUTH_REQUIRED",
                message: "Se requiere iniciar sesión.",
                data: null,
                requestId: req.requestId
            });
        }

        // Primero validar la credencial. Aquí no se consulta MongoDB.
        let payload;
        try {
            payload = jwt.verify(
                header.slice(7),
                JWT_SECRET,
                {
                    issuer: "perfect-flow-backoffice",
                    audience: "perfect-flow-admin",
                    algorithms: ["HS256"]
                },
            );
            if (!payload || !ObjectId.isValid(payload.sub)) {
                throw new Error("Identificador inválido");
            }
        } catch {
            return res.status(401).json({
                success: false,
                code: "SESSION_INVALID",
                message: "Tu sesión expiró o no es válida.",
                data: null,
                requestId: req.requestId
            });
        }

        // Una base caída impide autorizar, pero no convierte un JWT válido en inválido.
        let user;
        try {
            user = await AdminUser.findOne(
                {
                    _id: new ObjectId(payload.sub),
                    active: true
                },
                {
                    passwordHash: 0
                },
                {},
            ).lean();
        } catch (error) {
            console.error(
                "AUTH_SERVICE_UNAVAILABLE",
                {
                    requestId: req.requestId,
                    code: error.code || error.name
                },
            );
            return res.status(503).json({
                success: false,
                code: "AUTH_SERVICE_UNAVAILABLE",
                message: "No fue posible comprobar tu sesión. Conserva la sesión e intenta consultar nuevamente.",
                data: null,
                requestId: req.requestId
            });
        }
        if (!user || Number(user.tokenVersion || 0) !== Number(payload.version)) {
            return res.status(401).json({
                success: false,
                code: "SESSION_EXPIRED",
                message: "La sesión ya no es válida.",
                data: null,
                requestId: req.requestId
            });
        }
        const enrollmentOnly = user.mfaEnabled !== true || payload.mfa !== true || payload.purpose !== "access";
        const enrollmentRoute = /^\/api\/auth\/(mfa\/(status|setup|confirm)|me|logout)$/.test(req.originalUrl.split("?")[0]);
        if (enrollmentOnly && !enrollmentRoute) {
            return res.status(403).json({
                success: false,
                code: "MFA_ENROLLMENT_REQUIRED",
                message: "Activa y comprueba tu autenticador antes de navegar por el Backoffice.",
                data: null,
                requestId: req.requestId
            });
        }
        // Un JWT antiguo no acredita segundo factor: solo permite volver a iniciar sesión o vincular si falta MFA.
        if (user.mfaEnabled && enrollmentOnly && req.originalUrl.includes("/mfa/")) {
            return res.status(401).json({
                success: false,
                code: "MFA_SIGN_IN_REQUIRED",
                message: "Inicia sesión con tu autenticador.",
                data: null,
                requestId: req.requestId
            });
        }
        req.user = {
            id: String(user._id),
            username: user.username,
            role: user.role,
            mfaEnrollmentRequired: enrollmentOnly
        };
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
 * Construye el middleware que restringe el acceso a los roles autorizados.
 */
export const allowRoles = (...allowedRoles) => allowRoleList(allowedRoles);

/** Autoriza la ruta solo si el rol de la sesión pertenece a la lista permitida. */
export const allowRoleList = allowedRoles => {
    return (req, res, next) => {
        try {
            if (!req.user || !allowedRoles.includes(req.user.role)) {
                return res.status(403).json({
                    success: false,
                    code: "ROLE_FORBIDDEN",
                    message: "No tienes permisos para realizar esta acción.",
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
};
