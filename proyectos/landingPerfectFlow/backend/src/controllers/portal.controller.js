import { COOKIE_NAME, SESSION_DURATION_MS, cookieOptions, readSessionToken, requestEnterpriseAccess } from "../services/portalAccess.service.js";
/**
 * Conserva el resultado de Enterprise y el identificador local de la petición.
 * @param {import('express').Response} res Respuesta de la Landing.
 * @param {{status:number,payload:object}} result Estado y datos del canal de acceso.
 * @returns {import('express').Response} JSON con requestId igual a X-Request-Id.
 * upstreamRequestId permite seguir la solicitud interna sin sustituir la referencia local.
    */

/**
 * Registro de usuarios.
 * Enterprise determina si la solicitud queda pendiente.
    */
/**
 * Atiende POST /register; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
    */
export const registerPortal = async (req, res, next) => {
    try {
        const result = await requestEnterpriseAccess("register", {
            method: "POST",
            body: req.body
        });
        const {
            requestId: upstreamRequestId,
            ...payload
        } = result.payload;
        if (result.status === 429 && /^\d{1,9}$/.test(result.retryAfter || "")) {
            res.set("Retry-After", result.retryAfter);
        }
        return res.status(result.status).json({
            success: result.status < 400,
            code: payload.code,
            message: payload.message,
            ...payload,
            ...(upstreamRequestId ? {
                upstreamRequestId
            } : {}),
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        });
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: res.locals.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        return res.status(status).json(response);
    }
};
/**
 * Atiende POST /login; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
    */
export const signInPortal = async (req, res, next) => {
    try {
        const result = await requestEnterpriseAccess("login", {
            method: "POST",
            body: req.body
        });
        const token = result.payload?.data?.token;
        if (result.status === 200 && typeof token === "string" && token) {
            res.cookie(COOKIE_NAME, token, {
                ...cookieOptions(req),
                maxAge: SESSION_DURATION_MS
            });
            // No enviar el JWT al frontend.
            delete result.payload.data.token;
        }
        const {
            requestId: upstreamRequestId,
            ...payload
        } = result.payload;
        if (result.status === 429 && /^\d{1,9}$/.test(result.retryAfter || "")) {
            res.set("Retry-After", result.retryAfter);
        }
        return res.status(result.status).json({
            success: result.status < 400,
            code: payload.code,
            message: payload.message,
            ...payload,
            ...(upstreamRequestId ? {
                upstreamRequestId
            } : {}),
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        });
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: res.locals.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        return res.status(status).json(response);
    }
};
/**
 * Atiende POST /logout; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
    */
export const signOutPortal = (req, res) => {
    res.clearCookie(COOKIE_NAME, cookieOptions(req));
    return res.status(200).json({
        success: true,
        code: "SIGNED_OUT",
        message: "Sesión cerrada.",
        requestId: res.locals.requestId,
        source: "perfect-flow-landing"
    });
};
/**
 * Atiende GET /me; valida la entrada y delega la persistencia al modelo o servicio del dominio.
 * @param {import('express').Request} req Parámetros, cuerpo y usuario autenticado por los middlewares de la ruta.
 * @param {import('express').Response} res Respuesta HTTP con el contrato público de esta operación.
 * @returns {Promise<import('express').Response>|import('express').Response} Resultado de la operación; los errores conservan su código HTTP.
    */
export const getPortalSession = async (req, res, next) => {
    try {
        const token = readSessionToken(req);
        if (!token) {
            return res.status(401).json({
                success: false,
                code: "ACCESS_DENIED",
                message: "Inicia sesión.",
                requestId: res.locals.requestId,
                source: "perfect-flow-landing"
            });
        }
        const result = await requestEnterpriseAccess("me", {
            token
        });
        const {
            requestId: upstreamRequestId,
            ...payload
        } = result.payload;
        if (result.status === 429 && /^\d{1,9}$/.test(result.retryAfter || "")) {
            res.set("Retry-After", result.retryAfter);
        }
        return res.status(result.status).json({
            success: result.status < 400,
            code: payload.code,
            message: payload.message,
            ...payload,
            ...(upstreamRequestId ? {
                upstreamRequestId
            } : {}),
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        });
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        if (error instanceof Error && Number.isInteger(error.status) && error.status >= 400 && error.status <= 599 && typeof error.code === "string") {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (error.name === "ValidationError" || error.name === "CastError") {
            status = 400;
            code = "INVALID_DATA";
            message = "Uno o más campos no tienen el formato permitido.";
        } else if (error.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "La operación entra en conflicto con un registro existente.";
        }
        if (status === 500) {
            console.error("OPERATION_FAILED", {
                requestId: res.locals.requestId,
                errorType: error.name || "Error"
            });
        }
        const response = {
            success: false,
            code,
            message,
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        };
        if (error.details && status !== 500) {
            response.details = error.details;
        }
        return res.status(status).json(response);
    }
};
