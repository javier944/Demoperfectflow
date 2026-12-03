import { FRONTEND_URL } from "../config.js";
import { cloudRunHeaders } from "./cloudRunIdentity.js";

export const ENTERPRISE_BASE_URL = String(process.env.ENTERPRISE_API_URL || "http://127.0.0.1:4010").trim().replace(/\/+$/, "");
export const COOKIE_NAME = "pf_docs_session";
export const SESSION_DURATION_MS = 2 * 60 * 60 * 1000;
export
/**
* Construye las opciones de la cookie de sesión según el entorno.
*/

/** Configura la vigencia y los atributos de la cookie de acceso al portal. */
const cookieOptions = req => {
    const hostedFrontend = FRONTEND_URL.split(",").some(origin => origin.trim().startsWith("https://"));
    const loopback = ["localhost", "127.0.0.1", "::1", "[::1]"].includes(req.hostname);
    return {
        path: "/",
        httpOnly: true,
        sameSite: "lax",
        secure: req.secure || hostedFrontend || Boolean(process.env.K_SERVICE) || !loopback
    };
};
export
/**
* Recupera el token almacenado en la cookie de sesión.
* El token no se expone al JavaScript del navegador.
*/

/** Obtiene el token de la cookie del portal para consultar la sesión en Enterprise. */
const readSessionToken = req => {
    const cookies = String(req.headers.cookie || "").split(";");
    const sessionCookie = cookies.map(cookie => cookie.trim()).find(cookie => cookie.startsWith(`${COOKIE_NAME}=`));
    if (!sessionCookie) {
        return "";
    }
    try {
        return decodeURIComponent(sessionCookie.slice(COOKIE_NAME.length + 1));
    } catch {
        return "";
    }
};
export
/**
* Consulta los servicios de autenticación de Enterprise.
*
* La Landing no valida contraseñas ni decide permisos.
* Toda la autenticación se delega a Enterprise.
*/

/** Envía la operación de acceso al servidor de Enterprise y conserva su estado de respuesta. */
const requestEnterpriseAccess = async (endpoint, {
    method = "GET",
    body,
    token
} = {}) => {
    const headers = {
        Accept: "application/json"
    };
    if (body !== undefined) {
        headers["Content-Type"] = "application/json";
    }
    if (token) {
        headers.Authorization = `Bearer ${token}`;
    }
    let response;
    try {
        const enterprise = new URL(ENTERPRISE_BASE_URL);
        const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(enterprise.hostname);
        if (enterprise.username || enterprise.password || enterprise.pathname !== "/" || enterprise.search || enterprise.hash ||
            (enterprise.protocol !== "https:" && (enterprise.protocol !== "http:" || !loopback))) {
            throw new Error("ENTERPRISE_API_URL debe indicar un origen HTTPS o HTTP de loopback.");
        }
        response = await fetch(new URL(`/api/enterprise/access/${endpoint}`, enterprise), Object.assign({}, {
            method,
            headers: { ...headers, ...await cloudRunHeaders(enterprise) },
            redirect: "error"
        }, body === undefined ? {} : {
            body: JSON.stringify(body)
        }, {
            signal: AbortSignal.timeout(20000)
        }));
    } catch (error) {
        console.error("ENTERPRISE_ACCESS_UNAVAILABLE", {
            endpoint,
            errorName: error.name,
            causeCode: error.cause?.code || null
        });
        const operationError = new Error("No fue posible comunicarse con Enterprise.");
        operationError.status = 503;
        operationError.code = "ACCESS_SERVICE_UNAVAILABLE";
        throw operationError;
    }
    let payload;
    try {
        payload = await response.json();
        if (!payload || typeof payload !== "object" || payload instanceof Array || response.ok && payload.success !== true) {
            throw new Error("Contrato inválido");
        }
    } catch {
        const error = new Error("Enterprise no devolvió una respuesta válida para comprobar el acceso.");
        error.status = 502;
        error.code = "ACCESS_INVALID_RESPONSE";
        throw error;
    }
    if (response.ok && endpoint === "me" && (payload.code !== "ACCESS_GRANTED" || !payload.data?.id || payload.data.status !== "approved")) {
        const error = new Error("No se recibió una identidad aprobada. El acceso permanece bloqueado.");
        error.status = 502;
        error.code = "ACCESS_INVALID_RESPONSE";
        throw error;
    }
    if (response.ok && endpoint === "login" && (typeof payload.data?.token !== "string" || !payload.data.token)) {
        const error = new Error("Enterprise no devolvió una sesión válida.");
        error.status = 502;
        error.code = "ACCESS_INVALID_RESPONSE";
        throw error;
    }
    return {
        status: response.status,
        payload,
        retryAfter: response.status === 429 ? response.headers.get("Retry-After") : null
    };
};
