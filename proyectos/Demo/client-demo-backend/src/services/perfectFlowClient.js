/**
 * Servicio perfectFlowClient.js.
 * Envía solicitudes del Demo a Perfect Flow, fija su tenant y distingue errores de transporte de respuestas HTTP.
  */
import { beginUpstreamTrace, finishUpstreamTrace } from "../traceability/demoTrace.js";
import { cloudRunHeaders } from "./cloudRunIdentity.js";

// Único transporte del backend de ejemplo hacia Perfect Flow.
// No contiene reglas KYC, bancarias ni de facturación.

/**
 * Envía la solicitud a Perfect Flow usando la autenticación del backend.
  */
export const callPerfectFlow = async (path, {
    method = "GET",
    body,
    idempotencyKey,
    portalToken,
    directReset = false,
    timeoutMs = 20_000
} = {}) => {
    const base = process.env.PERFECT_FLOW_API_URL;
    if (!base || !process.env.PERFECT_FLOW_API_KEY || !process.env.PERFECT_FLOW_CLIENT_ID) {
        throw new Error("UPSTREAM_NOT_CONFIGURED");
    }
    const url = new URL(path, `${base.replace(/\/+$/, "")}/`);
    if (!["http:", "https:"].includes(url.protocol) || url.username || url.password) {
        throw new Error("UPSTREAM_NOT_CONFIGURED");
    }
    const headers = {
        "Content-Type": "application/json",
        "X-API-Key": process.env.PERFECT_FLOW_API_KEY,
        "X-Client-Id": process.env.PERFECT_FLOW_CLIENT_ID,
        "X-Perfect-Flow-Demo": "1"
    };
    if (directReset) {
        const secret = process.env.DEMO_DIRECT_RESET_SECRET?.trim();
        if (!secret || secret.length < 32) throw new Error("UPSTREAM_NOT_CONFIGURED");
        if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
            throw new Error("DIRECT_RESET_REQUIRES_HTTPS");
        }
        headers["X-Demo-Direct-Reset-Secret"] = secret;
    }
    if (portalToken) {
        if (url.protocol !== "https:" && !["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) {
            throw new Error("PORTAL_SESSION_REQUIRES_HTTPS");
        }
        headers.Cookie = "pf_docs_session=" + portalToken;
    }
    if (idempotencyKey) {
        headers["Idempotency-Key"] = idempotencyKey;
    }
    const trace = beginUpstreamTrace(path, method, body);
    let response;
    try {
        Object.assign(headers, await cloudRunHeaders(url, process.env.PERFECT_FLOW_API_CLOUD_RUN_AUDIENCE));
        response = await fetch(url, Object.assign({}, {
            method,
            headers
        }, body === undefined ? {} : {
            body: JSON.stringify(body)
        }, {
            signal: AbortSignal.timeout(timeoutMs),
            redirect: "error"
        }));
        const text = await response.text();
        if (Buffer.byteLength(text, "utf8") > 10_000_000) {
            throw new Error("INVALID_UPSTREAM_RESPONSE");
        }
        let data;
        try {
            data = JSON.parse(text);
        } catch {
            throw new Error("INVALID_UPSTREAM_RESPONSE");
        }
        if (!data || typeof data !== "object" || data instanceof Array) {
            throw new Error("INVALID_UPSTREAM_RESPONSE");
        }
        const result = {
            status: response.status,
            data,
            headers: response.headers
        };
        finishUpstreamTrace(trace, result);
        return result;
    } catch (error) {
        if (error.message === "INVALID_UPSTREAM_RESPONSE" && response) {
            console.error("PERFECT_FLOW_INVALID_RESPONSE", {
                origin: url.origin,
                path: url.pathname,
                status: response.status,
                requestId: response.headers.get("X-Request-Id")
            });
        }
        finishUpstreamTrace(trace, null, error);
        throw error;
    }
};

/**
 * Propaga la respuesta de Perfect Flow conservando su contrato HTTP.
  */
export const applyResponseHeaders = (res, result) => {
    for (const name of ["X-Request-Id", "Retry-After"]) {
        const value = result.headers.get(name);
        if (value) {
            res.setHeader(name, value);
        }
    }
};

/** Conserva el cuerpo y el estado de la API para los adaptadores existentes. */

// Si la API no responde, no existe una respuesta de negocio que podamos reenviar.

/**
 * Construye la respuesta de transporte sin afirmar un resultado que no se recibió.
  */

/**
 * Obtiene el contexto de cliente utilizado por el Demo.
  */
export const demoCustomer = (req) => {
    if (req?.demoScenario) {
        const { websiteUsernameId, customerName } = req.demoScenario;
        return { websiteUsernameId, customerName };
    }
    const websiteUsernameId = (process.env.DEMO_WEBSITE_USERNAME_ID || process.env.DEMO_WEB_SITE_ID)?.trim();
    const customerName = process.env.DEMO_CUSTOMER_NAME?.trim();
    if (!websiteUsernameId || !customerName) {
        throw new Error("UPSTREAM_NOT_CONFIGURED");
    }
    return {
        websiteUsernameId,
        customerName
    };
};

/** Contacto del jugador que el comercio remite al registrar su perfil. No se sustituye por el correo de acceso al portal. */
export const demoProfileContact = req => {
    const phone = req.demoScenario?.phone || (!req.demoScenario ? process.env.DEMO_CUSTOMER_PHONE?.trim() : "") || "";
    const email = req.demoScenario?.email || (!req.demoScenario ? process.env.DEMO_CUSTOMER_EMAIL?.trim() : "") || "";
    return { phone, email };
};