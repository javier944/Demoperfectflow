/** Gestiona las credenciales de acceso, el segundo factor y la invalidación de sesiones administrativas. */
import { crearRetoMfa, verificarYConsumirRetoMfa } from "../services/auth.service.js";
import AdminUser from "../models/AdminUser.js";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { ObjectId } from "mongodb";
import { JWT_SECRET, JWT_DURATION_SECONDS } from "../config/index.js";
import { recordAudit } from "../services/audit.service.js";
/**
 * Comprueba si la base administrativa está conectada antes de enviar credenciales.
 * No autentica, no crea retos MFA ni revela información de usuarios o conexiones.
 */
export const getAuthenticationReadiness = (req, res) => {
    try {
        const ready = AdminUser.db.readyState === 1;
        res.set("Cache-Control", "no-store");
        return res.status(ready ? 200 : 503).json({
            success: ready,
            code: ready ? "AUTH_READY" : "AUTH_NOT_READY",
            message: ready ? "Servicio de acceso disponible." : "El servicio de acceso está iniciando o recuperando su conexión.",
            data: { ready },
            requestId: req.requestId
        });
    } catch (error) {
        console.error("AUTH_READINESS_ERROR", { requestId: req.requestId, name: error?.name, code: error?.code });
        return res.status(503).json({
            success: false,
            code: "AUTH_NOT_READY",
            message: "El servicio de acceso no está disponible temporalmente.",
            data: { ready: false },
            requestId: req.requestId
        });
    }
};

const attempts = new Map();
/**
 * Aplica el límite de intentos de acceso antes de autenticar al usuario.
 */
const enforceLoginLimit = ip => {
    const now = Date.now();
    const entry = attempts.get(ip) || {
        count: 0,
        until: now + 15 * 60_000
    };
    if (entry.until < now) {
        entry.count = 0;
        entry.until = now + 15 * 60_000;
    }
    if (entry.count >= 10) {
        const tooManyAttemptsError = new Error("Demasiados intentos. Espera quince minutos.");
        tooManyAttemptsError.status = 429;
        tooManyAttemptsError.code = "TOO_MANY_ATTEMPTS";
        throw tooManyAttemptsError;
    }
    attempts.set(ip, entry);
    return entry;
};
/**
 * Valida las credenciales y crea la sesión con la duración configurada actualmente.
 */
export const signIn = async (req, res, next) => {
    try {
        const ip = req.ip || "unknown";
        const entry = enforceLoginLimit(ip);
        const username = String(req.body?.username ?? "").trim().toLowerCase();
        const password = typeof req.body?.password === "string" ? req.body.password : "";
        if (!username || !password) {
            return res.status(400).json({
                success: false,
                code: "LOGIN_DATA_REQUIRED",
                message: "Usuario y contraseña son requeridos.",
                data: null,
                requestId: req.requestId
            });
        }
        const user = await AdminUser.findOne({
            username,
            active: true
        }).lean();
        const valid = user ? await bcrypt.compare(password, user.passwordHash) : false;
        if (!valid) {
            entry.count++;
            return res.status(401).json({
                success: false,
                code: "INVALID_CREDENTIALS",
                message: "Usuario o contraseña incorrectos.",
                data: null,
                requestId: req.requestId
            });
        }
        res.set("Cache-Control", "no-store");
        if (user.mfaEnabled) {
            const challenge = await crearRetoMfa({
                userId: user._id,
                tokenVersion: user.tokenVersion || 0
            });
            return res.status(200).json({
                success: true,
                code: "MFA_REQUIRED",
                message: "Ingresa el código de tu autenticador.",
                data: {
                    mfaRequired: true,
                    challengeToken: challenge.challengeToken,
                    expiresAt: challenge.expiresAt
                },
                requestId: req.requestId
            });
        }
        return await completeSignIn(req, res, user);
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
                    code: error?.code,
                    method: req.method,
                    path: req.path,
                    // Se excluyen URI y credenciales del mensaje técnico. Nunca se imprime req.body.
                    message: String(error?.message || "").replace(/mongodb(?:\+srv)?:\/\/[^\s)]+/gi, "[URI omitida]").slice(0, 400),
                    frames: String(error?.stack || "").split("\n").slice(1, 5).map(line => line.replace(/mongodb(?:\+srv)?:\/\/[^\s)]+/gi, "[URI omitida]"))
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

/** Firma el acceso únicamente después de completar todos los factores requeridos. */
const completeSignIn = async (req, res, user) => {
    try {
        res.set("Cache-Control", "no-store");
        attempts.delete(req.ip || "unknown");
        const token = jwt.sign(
            {
                role: user.role,
                version: user.tokenVersion || 0,
                purpose: user.mfaEnabled ? "access" : "mfa_enrollment",
                mfa: user.mfaEnabled === true
            },
            JWT_SECRET,
            {
                subject: String(user._id),
                issuer: "perfect-flow-backoffice",
                audience: "perfect-flow-admin",
                expiresIn: user.mfaEnabled ? JWT_DURATION_SECONDS : 600
            },
        );
        req.user = {
            id: String(user._id),
            username: user.username,
            role: user.role,
            mfaEnrollmentRequired: user.mfaEnabled !== true
        };
        await recordAudit({
            req,
            action: user.mfaEnabled ? "sign_in" : "mfa_enrollment_required",
            target: user.username
        });
        return res.status(200).json({
            success: true,
            code: user.mfaEnabled ? "SIGNED_IN" : "MFA_ENROLLMENT_REQUIRED",
            message: user.mfaEnabled ? "Sesión iniciada." : "Activa el autenticador para acceder al Backoffice.",
            data: {
                token,
                user: req.user
            },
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
                    code: error?.code,
                    method: req.method,
                    path: req.path,
                    // Se excluyen URI y credenciales del mensaje técnico. Nunca se imprime req.body.
                    message: String(error?.message || "").replace(/mongodb(?:\+srv)?:\/\/[^\s)]+/gi, "[URI omitida]").slice(0, 400),
                    frames: String(error?.stack || "").split("\n").slice(1, 5).map(line => line.replace(/mongodb(?:\+srv)?:\/\/[^\s)]+/gi, "[URI omitida]"))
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

/** Verifica el reto y vuelve a comprobar que el usuario siga activo y no haya revocado su sesión. */
export const verifySignInMfa = async (req, res, next) => {
    try {
        const entry = enforceLoginLimit(req.ip || "unknown");
        res.set("Cache-Control", "no-store");
        try {
            const verified = await verificarYConsumirRetoMfa({
                challengeToken: req.body?.challengeToken,
                code: req.body?.code
            });
            const user = await AdminUser.findOne({
                _id: verified.userId,
                active: true,
                mfaEnabled: true,
                tokenVersion: verified.tokenVersion
            }).lean();
            if (!user) {
                return res.status(401).json({
                    success: false,
                    code: "MFA_INVALID",
                    message: "Inicia sesión nuevamente.",
                    data: null,
                    requestId: req.requestId
                });
            }
            return await completeSignIn(req, res, user);
        } catch (error) {
            if (error.status === 401) {
                entry.count += 1;
            }
            throw error;
        }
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
                    code: error?.code,
                    method: req.method,
                    path: req.path,
                    // Se excluyen URI y credenciales del mensaje técnico. Nunca se imprime req.body.
                    message: String(error?.message || "").replace(/mongodb(?:\+srv)?:\/\/[^\s)]+/gi, "[URI omitida]").slice(0, 400),
                    frames: String(error?.stack || "").split("\n").slice(1, 5).map(line => line.replace(/mongodb(?:\+srv)?:\/\/[^\s)]+/gi, "[URI omitida]"))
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
 * Devuelve los datos de la sesión autenticada.
 */
export const me = async (req, res, next) => {
    try {
        return res.status(200).json({
            success: true,
            code: "CURRENT_USER",
            message: "Sesión activa.",
            data: {
                user: req.user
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
                    code: error?.code,
                    method: req.method,
                    path: req.path,
                    // Se excluyen URI y credenciales del mensaje técnico. Nunca se imprime req.body.
                    message: String(error?.message || "").replace(/mongodb(?:\+srv)?:\/\/[^\s)]+/gi, "[URI omitida]").slice(0, 400),
                    frames: String(error?.stack || "").split("\n").slice(1, 5).map(line => line.replace(/mongodb(?:\+srv)?:\/\/[^\s)]+/gi, "[URI omitida]"))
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
 * Cierra la sesión aplicando el mecanismo de invalidación existente.
 */
export const signOut = async (req, res, next) => {
    try {
        await AdminUser.updateOne(
            {
                _id: new ObjectId(req.user.id)
            },
            {
                $inc: {
                    tokenVersion: 1
                }
            },
        );
        await recordAudit({
            req,
            action: "sign_out",
            target: req.user.username
        });
        return res.status(200).json({
            success: true,
            code: "SIGNED_OUT",
            message: "Sesión cerrada.",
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
                    code: error?.code,
                    method: req.method,
                    path: req.path,
                    // Se excluyen URI y credenciales del mensaje técnico. Nunca se imprime req.body.
                    message: String(error?.message || "").replace(/mongodb(?:\+srv)?:\/\/[^\s)]+/gi, "[URI omitida]").slice(0, 400),
                    frames: String(error?.stack || "").split("\n").slice(1, 5).map(line => line.replace(/mongodb(?:\+srv)?:\/\/[^\s)]+/gi, "[URI omitida]"))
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
// Límite básico de signup por IP. Para despliegues distribuidos usar Redis o gateway.
const signupAttempts = new Map();
/**
 * Limita la frecuencia de solicitudes de registro.
 */
const checkSignupRate = ip => {
    const now = Date.now();
    for (const [key, entry] of signupAttempts) {
        if (entry.until <= now) {
            signupAttempts.delete(key);
        }
    }
    const previous = signupAttempts.get(ip);
    const entry = previous || {
        count: 0,
        until: now + 60 * 60_000
    };
    if (entry.count >= 5) {
        const signupRateLimitedError = new Error("Demasiadas solicitudes. Intenta más tarde.");
        signupRateLimitedError.status = 429;
        signupRateLimitedError.code = "SIGNUP_RATE_LIMITED";
        throw signupRateLimitedError;
    }
    if (signupAttempts.size >= 10000 && !previous) {
        const signupUnavailableError = new Error("Registro temporalmente no disponible.");
        signupUnavailableError.status = 503;
        signupUnavailableError.code = "SIGNUP_UNAVAILABLE";
        throw signupUnavailableError;
    }
    entry.count++;
    signupAttempts.set(ip, entry);
};
// El registro público solicita acceso; ningún visitante puede concederse un rol.

/**
 * Registra la solicitud de alta sin omitir la aprobación administrativa.
 */
export const requestSignUp = async (req, res, next) => {
    try {
        checkSignupRate(req.ip || "unknown");
        const username = String(req.body?.username ?? "").trim().toLowerCase();
        const password = req.body?.password;
        if (!/^[a-z0-9._-]{3,60}$/.test(username)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_USERNAME",
                message: "Usuario de 3 a 60 caracteres válido.",
                data: null,
                requestId: req.requestId
            });
        }
        if (typeof password !== "string" || password.length < 14 || password.length > 128) {
            return res.status(400).json({
                success: false,
                code: "INVALID_PASSWORD",
                message: "Contraseña de 14 a 128 caracteres.",
                data: null,
                requestId: req.requestId
            });
        }
        const collection = AdminUser;
        const now = new Date();
        try {
            await collection.create({
                username,
                passwordHash: await bcrypt.hash(password, 12),
                role: "user",
                active: false,
                tokenVersion: 0,
                registrationStatus: "pending",
                createdAt: now,
                updatedAt: now
            });
        } catch (error) {
            if (error.code === 11000) {
                return res.status(409).json({
                    success: false,
                    code: "USERNAME_IN_USE",
                    message: "El usuario ya existe.",
                    data: null,
                    requestId: req.requestId
                });
            }
            throw error;
        }
        return res.status(202).json({
            success: true,
            code: "SIGNUP_PENDING",
            message: "Solicitud recibida. Un administrador debe aprobar tu cuenta.",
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
                    code: error?.code,
                    method: req.method,
                    path: req.path,
                    // Se excluyen URI y credenciales del mensaje técnico. Nunca se imprime req.body.
                    message: String(error?.message || "").replace(/mongodb(?:\+srv)?:\/\/[^\s)]+/gi, "[URI omitida]").slice(0, 400),
                    frames: String(error?.stack || "").split("\n").slice(1, 5).map(line => line.replace(/mongodb(?:\+srv)?:\/\/[^\s)]+/gi, "[URI omitida]"))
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
