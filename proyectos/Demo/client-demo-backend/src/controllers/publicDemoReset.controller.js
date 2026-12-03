import { applyResponseHeaders, callPerfectFlow, demoCustomer } from "../services/perfectFlowClient.js";
import { demoSessionContext } from "../middlewares/demoContext.middleware.js";
import { clearCustomScenariosForCustomer } from "../config/demoScenarios.js";
import { cloudRunHeaders } from "../services/cloudRunIdentity.js";

const cookieName = "pf_demo_session";
const cookieOptions = { httpOnly: true, secure: true, sameSite: "lax", path: "/client-api" };
const portalUnavailable = res => res.status(503).json({ success: false, code: "DEMO_PORTAL_UNAVAILABLE",
    message: "No se pudo comprobar el acceso al portal de documentación." });
const sessionRequired = res => res.set("X-Demo-Session", "required").status(401).json({ success: false, code: "DEMO_PORTAL_REQUIRED",
    message: "Inicia sesión con una cuenta aprobada del portal de documentación." });

function validRetryAfter(value) {
    if (!value) return false;
    if (/^\d+$/.test(value)) return Number.isSafeInteger(Number(value) * 1000);
    return /^(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)/.test(value) && Number.isFinite(Date.parse(value));
}

function validRequestId(value) {
    return typeof value === "string" && /^[\w.-]{1,128}$/.test(value) ? value : undefined;
}

/** Conserva el límite del portal sin iniciar otro intento ni asumir que la sesión está vencida. */
async function portalFailure(response, res) {
    const result = await response.json().catch(() => null);
    const rateLimited = response.status === 429;
    if (!result && !rateLimited) return portalUnavailable(res);
    const requestId = validRequestId(response.headers.get("X-Request-Id")) || validRequestId(result?.requestId);
    if (requestId) res.set("X-Request-Id", requestId);
    const retryAfter = response.headers.get("Retry-After");
    if (rateLimited && validRetryAfter(retryAfter)) res.set("Retry-After", retryAfter);
    return res.status(response.status).json({
        success: false,
        code: result?.code || (rateLimited ? "RATE_LIMITED" : "INVALID_CREDENTIALS"),
        message: result?.message || (rateLimited
            ? "Demasiadas solicitudes. Intenta más tarde."
            : "No se pudo comprobar el acceso al portal."),
        ...(requestId && { requestId })
    });
}

function portalSession(req) {
    return /(?:^|;\s*)pf_demo_session=([\w.-]+)(?=;|$)/.exec(req.get("Cookie") || "")?.[1];
}

function portalUrl(action) {
    const localPortal = process.env.K_SERVICE ? "" : "http://127.0.0.1:3001";
    const base = new URL(process.env.DEMO_PORTAL_API_URL || localPortal);
    if (base.username || base.password || (base.protocol !== "https:" &&
        !(base.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(base.hostname)))) {
        throw new Error("Invalid portal API URL");
    }
    return new URL("/portal-api/" + action, base);
}

async function callDemoPortal(action, options) {
    const url = portalUrl(action);
    const identity = await cloudRunHeaders(url, process.env.DEMO_PORTAL_CLOUD_RUN_AUDIENCE);
    return fetch(url, { ...options, headers: { ...options.headers, ...identity }, redirect: "error" });
}

/** El navegador debe enviar este encabezado desde el mismo origen del Demo. */
export function requireDemoPortalRequest(req, res, next) {
    res.set("Cache-Control", "no-store");
    if (!["GET", "HEAD", "OPTIONS"].includes(req.method) && req.get("X-Demo-Portal") !== "1") {
        return res.status(403).json({ success: false, code: "DEMO_PORTAL_REQUEST_FORBIDDEN",
            message: "Usa esta operación desde la página del Demo." });
    }
    return next();
}

export async function signInDemoPortal(req, res) {
    const { email, password } = req.body || {};
    if (typeof email !== "string" || !email.trim() || email.length > 254 ||
        typeof password !== "string" || !password || password.length > 128) {
        return res.status(400).json({ success: false, code: "INVALID_CREDENTIALS",
            message: "Ingresa tu correo y contraseña del portal de documentación." });
    }
    try {
        const response = await callDemoPortal("login", {
            method: "POST", headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ email, password }), signal: AbortSignal.timeout(20_000)
        });
        if ([400, 401, 403, 429].includes(response.status)) {
            return await portalFailure(response, res);
        }
        const token = /^pf_docs_session=([\w.-]+)(?=;|$)/.exec(response.headers.get("Set-Cookie") || "")?.[1];
        const payload = await response.json();
        if (!response.ok || !payload.success || !token) return portalUnavailable(res);
        res.cookie(cookieName, token, { ...cookieOptions, maxAge: 2 * 60 * 60 * 1000 });
        return res.json({ success: true });
    } catch {
        return portalUnavailable(res);
    }
}

export async function requireDemoPortalSession(req, res, next) {
    if (req.demoPortalOperatorId) return next();
    const token = portalSession(req);
    if (!token) return sessionRequired(res);
    try {
        const response = await callDemoPortal("me", {
            headers: { Cookie: "pf_docs_session=" + token }, signal: AbortSignal.timeout(8000)
        });
        if (response.status === 429) return await portalFailure(response, res);
        if (!response.headers.get("Content-Type")?.includes("application/json")) return portalUnavailable(res);
        if ([401, 403].includes(response.status)) return sessionRequired(res);
        const payload = await response.json();
        const { data } = payload;
        if (!response.ok || payload.success !== true || payload.code !== "ACCESS_GRANTED" || data?.status !== "approved" ||
            typeof data.id !== "string" || !data.id) {
            return portalUnavailable(res);
        }
        req.demoPortalOperatorId = data.id;
    } catch {
        return portalUnavailable(res);
    }
    return next();
}

/** El acceso al Demo no concede el permiso de reinicio administrativo. */
export function requireDirectDemoReset(req, res, next) {
    const secret = process.env.DEMO_DIRECT_RESET_SECRET?.trim();
    const operatorIds = (process.env.DEMO_DIRECT_RESET_OPERATOR_IDS || "").split(",").map(id => id.trim()).filter(Boolean);
    if (process.env.DEMO_DIRECT_RESET_ENABLED !== "true" || !secret || secret.length < 32 ||
        !operatorIds.includes(req.demoPortalOperatorId)) {
        return res.status(403).json({ success: false, code: "DEMO_LAB_RESET_DISABLED",
            message: "El operador no tiene habilitado el reinicio administrativo." });
    }
    return next();
}

export function getDemoPortalSession(req, res) {
    return requireDemoPortalSession(req, res, () => res.json({ success: true }));
}

export function signOutDemoPortal(req, res) {
    res.clearCookie(cookieName, cookieOptions);
    return res.json({ success: true });
}

export function handlePublicDemoReset(customer) {
    return async (req, res) => {
        const token = portalSession(req);
        if (!token) return sessionRequired(res);
        const context = demoSessionContext(req.demoScenario);
        if (!context || req.get("X-Demo-Context") !== context) {
            return res.status(409).json({ success: false, code: "DEMO_CONTEXT_CHANGED",
                message: "Selecciona de nuevo el escenario para consultar el alcance." });
        }
        try {
            const websiteUsernameId = customer ? demoCustomer(req).websiteUsernameId : undefined;
            const execute = req.method === "POST";
            const base = "/api/v1/demo-lab/public/" + (customer ? "customer/reset" : "reset");
            const target = !execute && customer ? base + "?websiteUsernameId=" + encodeURIComponent(websiteUsernameId) : base;
            const body = execute ? {
                ...(customer ? { websiteUsernameId, confirm: req.body?.confirm } : { confirmation: req.body?.confirmation }),
                scopeToken: req.body?.scopeToken
            } : undefined;
            const result = await callPerfectFlow(target, { method: req.method, body, portalToken: token, timeoutMs: 60_000 });
            if (execute && result.status === 200 && result.data.success === true) {
                if (customer) {
                    clearCustomScenariosForCustomer(websiteUsernameId);
                    if (req.demoScenario?.custom) result.data.data.scenarioCleared = true;
                } else {
                    for (const id of result.data.data.resetWebsiteUsernameIds || []) clearCustomScenariosForCustomer(id);
                }
            }
            if (result.data.code === "DEMO_PORTAL_REQUIRED") res.set("X-Demo-Session", "required");
            applyResponseHeaders(res, result);
            return res.status(result.status).json(result.data);
        } catch {
            return res.status(502).json({ success: false, code: "DEMO_RESET_UNAVAILABLE",
                message: "No se pudo confirmar el resultado del reinicio con Perfect Flow." });
        }
    };
}
