import { callPerfectFlow, demoCustomer, applyResponseHeaders } from "../services/perfectFlowClient.js";

const BASE_PATH = "/api/v1/identity-services";
const DOCUMENT_SERVICES = new Set(["ine_ocr_front", "ine_ocr_back"]);
const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const IDEMPOTENCY_PATTERN = /^[A-Za-z0-9_.:-]{1,128}$/;
const SESSION_IDEMPOTENCY_PATTERN = /^[A-Za-z0-9_.:-]{8,128}$/;

function hasExactKeys(body, keys) {
    return (
        Boolean(body) &&
        !Array.isArray(body) &&
        typeof body === "object" &&
        Object.keys(body).length === keys.length &&
        keys.every((key) => Object.hasOwn(body, key))
    );
}

function isValidPortalUrl(value, sessionId, prefix = "/identity-liveness/") {
    try {
        const url = new URL(value);
        const allowedProtocol =
            url.protocol === "https:" ||
            (url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname));
        return (
            !url.username &&
            !url.password &&
            !url.search &&
            allowedProtocol &&
            url.pathname === prefix + sessionId &&
            /^#token=[a-f0-9]{64}$/.test(url.hash)
        );
    } catch {
        return false;
    }
}

/** Solo un cliente del Demo; no se observa el contenido sensible ni se decide el resultado del proveedor aquí. */
export function createDemoIdentityHandlers({ send = callPerfectFlow, customer = demoCustomer } = {}) {
    return {
        async ocr(req, res) {
            res.setHeader("Cache-Control", "no-store");
            const service = req.params.serviceId;
            if (!DOCUMENT_SERVICES.has(service)) {
                return res.status(404).json({
                    success: false,
                    code: "DEMO_IDENTITY_SERVICE_UNKNOWN",
                    message: "Servicio no disponible en este panel."
                });
            }
            if (
                !hasExactKeys(req.body, ["image", "consent"]) ||
                req.body.consent !== true ||
                !req.body.image ||
                !hasExactKeys(req.body.image, ["mimeType", "base64"])
            ) {
                return res.status(400).json({
                    success: false,
                    code: "DEMO_DOCUMENT_REQUIRED",
                    message: "Captura el documento y confirma la autorización."
                });
            }
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return res.status(403).json({
                    success: false,
                    code: "DEMO_CONTEXT_REQUIRED",
                    message: "Confirma tu sesión y el cliente activo."
                });
            }
            const idempotencyKey = req.get("Idempotency-Key");
            if (!IDEMPOTENCY_PATTERN.test(idempotencyKey || "")) {
                return res.status(400).json({
                    success: false,
                    code: "IDEMPOTENCY_KEY_REQUIRED",
                    message: "Envía una referencia para evitar repetir el servicio."
                });
            }
            try {
                const { websiteUsernameId } = customer(req);
                const result = await send(BASE_PATH + "/" + service, {
                    method: "POST",
                    body: { consent: true, image: req.body.image, websiteUsernameId },
                    idempotencyKey,
                    timeoutMs: 115000
                });
                const payload = result.data;
                if (payload?.success === true && payload.data?.websiteUsernameId !== websiteUsernameId) {
                    return res.status(404).json({
                        success: false,
                        code: "IDENTITY_OPERATION_NOT_FOUND",
                        message: "No se encontró la operación del cliente activo."
                    });
                }
                applyResponseHeaders(res, result);
                return res.status(result.status).json(payload);
            } catch {
                return res.status(502).json({
                    success: false,
                    code: "IDENTITY_TRANSPORT_UNCONFIRMED",
                    message: "No se recibió un resultado confirmado. No repitas el servicio con una referencia nueva."
                });
            }
        },

        async operation(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!UUID_PATTERN.test(req.params.operationId || "")) {
                return res.status(404).json({
                    success: false,
                    code: "IDENTITY_OPERATION_NOT_FOUND",
                    message: "No se encontró la operación."
                });
            }
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return res.status(403).json({
                    success: false,
                    code: "DEMO_CONTEXT_REQUIRED",
                    message: "Confirma tu sesión y el cliente activo."
                });
            }
            try {
                const { websiteUsernameId } = customer(req);
                const result = await send(BASE_PATH + "/operations/" + req.params.operationId, {
                    method: "GET",
                    timeoutMs: 115000
                });
                const payload = result.data;
                if (payload?.success === true && payload.data?.websiteUsernameId !== websiteUsernameId) {
                    return res.status(404).json({
                        success: false,
                        code: "IDENTITY_OPERATION_NOT_FOUND",
                        message: "No se encontró la operación del cliente activo."
                    });
                }
                applyResponseHeaders(res, result);
                return res.status(result.status).json(payload);
            } catch {
                return res.status(502).json({
                    success: false,
                    code: "IDENTITY_TRANSPORT_UNCONFIRMED",
                    message: "No se recibió un resultado confirmado. No repitas el servicio con una referencia nueva."
                });
            }
        },

        async createLiveness(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!hasExactKeys(req.body, [])) {
                return res.status(400).json({
                    success: false,
                    code: "INVALID_CAPTURE_REQUEST",
                    message: "No se reciben fotos para la prueba de vida."
                });
            }
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return res.status(403).json({
                    success: false,
                    code: "DEMO_CONTEXT_REQUIRED",
                    message: "Confirma tu sesión y el cliente activo."
                });
            }
            const idempotencyKey = req.get("Idempotency-Key");
            if (!IDEMPOTENCY_PATTERN.test(idempotencyKey || "")) {
                return res.status(400).json({
                    success: false,
                    code: "IDEMPOTENCY_KEY_REQUIRED",
                    message: "Envía una referencia para evitar repetir el servicio."
                });
            }
            try {
                const { websiteUsernameId } = customer(req);
                let result = await send(BASE_PATH + "/liveness/session", {
                    method: "POST",
                    body: { websiteUsernameId },
                    idempotencyKey,
                    timeoutMs: 115000
                });
                let payload = result.data;
                // Si quedó un borrador prepared sin iniciar captura, cancelarlo y reintentar una sola vez.
                if (
                    result.status === 409 &&
                    payload?.code === "LIVENESS_SESSION_ACTIVE" &&
                    payload?.data?.status === "prepared" &&
                    UUID_PATTERN.test(payload?.data?.sessionId || "")
                ) {
                    const closed = await send(BASE_PATH + "/liveness/session/" + payload.data.sessionId + "/close", {
                        method: "POST",
                        body: { websiteUsernameId },
                        timeoutMs: 15000
                    });
                    if (closed.status === 200 && closed.data?.success === true && closed.data?.data?.closed === true) {
                        result = await send(BASE_PATH + "/liveness/session", {
                            method: "POST",
                            body: { websiteUsernameId },
                            idempotencyKey,
                            timeoutMs: 115000
                        });
                        payload = result.data;
                    } else if (closed.status === 200 && closed.data?.success === true && closed.data?.data?.sessionId) {
                        payload = { ...payload, data: closed.data.data };
                    }
                }
                if (payload?.success === true && payload.data?.websiteUsernameId !== websiteUsernameId) {
                    return res.status(404).json({
                        success: false,
                        code: "IDENTITY_OPERATION_NOT_FOUND",
                        message: "No se encontró la operación del cliente activo."
                    });
                }
                if (
                    payload?.success === true &&
                    payload.data?.portalUrl != null &&
                    (!UUID_PATTERN.test(payload.data.sessionId || "") ||
                        !isValidPortalUrl(payload.data.portalUrl, payload.data.sessionId))
                ) {
                    return res.status(502).json({
                        success: false,
                        code: "INVALID_CAPTURE_URL",
                        message: "No se recibió un enlace de captura válido."
                    });
                }
                applyResponseHeaders(res, result);
                return res.status(result.status).json(payload);
            } catch {
                return res.status(502).json({
                    success: false,
                    code: "IDENTITY_TRANSPORT_UNCONFIRMED",
                    message: "No se recibió un resultado confirmado. No repitas el servicio con una referencia nueva."
                });
            }
        },

        async liveness(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!UUID_PATTERN.test(req.params.sessionId || "")) {
                return res.status(404).json({
                    success: false,
                    code: "IDENTITY_OPERATION_NOT_FOUND",
                    message: "No se encontró la sesión."
                });
            }
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return res.status(403).json({
                    success: false,
                    code: "DEMO_CONTEXT_REQUIRED",
                    message: "Confirma tu sesión y el cliente activo."
                });
            }
            try {
                const { websiteUsernameId } = customer(req);
                const result = await send(BASE_PATH + "/liveness/session/" + req.params.sessionId, {
                    method: "GET",
                    timeoutMs: 115000
                });
                const payload = result.data;
                if (payload?.success === true && payload.data?.websiteUsernameId !== websiteUsernameId) {
                    return res.status(404).json({
                        success: false,
                        code: "IDENTITY_OPERATION_NOT_FOUND",
                        message: "No se encontró la operación del cliente activo."
                    });
                }
                if (
                    payload?.success === true &&
                    payload.data?.portalUrl != null &&
                    (!UUID_PATTERN.test(payload.data.sessionId || "") ||
                        !isValidPortalUrl(payload.data.portalUrl, payload.data.sessionId))
                ) {
                    return res.status(502).json({
                        success: false,
                        code: "INVALID_CAPTURE_URL",
                        message: "No se recibió un enlace de captura válido."
                    });
                }
                applyResponseHeaders(res, result);
                return res.status(result.status).json(payload);
            } catch {
                return res.status(502).json({
                    success: false,
                    code: "IDENTITY_TRANSPORT_UNCONFIRMED",
                    message: "No se recibió un resultado confirmado. No repitas el servicio con una referencia nueva."
                });
            }
        },

        async closeLiveness(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!UUID_PATTERN.test(req.params.sessionId || "")) {
                return res.status(404).json({
                    success: false,
                    code: "IDENTITY_OPERATION_NOT_FOUND",
                    message: "No se encontró la sesión."
                });
            }
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return res.status(403).json({
                    success: false,
                    code: "DEMO_CONTEXT_REQUIRED",
                    message: "Confirma tu sesión y el cliente activo."
                });
            }
            try {
                const { websiteUsernameId } = customer(req);
                const result = await send(BASE_PATH + "/liveness/session/" + req.params.sessionId + "/close", {
                    method: "POST",
                    body: { websiteUsernameId },
                    timeoutMs: 25000
                });
                const payload = result.data;
                if (payload?.success === true && payload.data?.websiteUsernameId !== websiteUsernameId) {
                    return res.status(404).json({
                        success: false,
                        code: "IDENTITY_OPERATION_NOT_FOUND",
                        message: "No se encontró la operación del cliente activo."
                    });
                }
                applyResponseHeaders(res, result);
                return res.status(result.status).json(payload);
            } catch {
                return res.status(502).json({
                    success: false,
                    code: "IDENTITY_TRANSPORT_UNCONFIRMED",
                    message: "No fue posible cerrar la sesión de prueba de vida."
                });
            }
        },

        async createIdentitySession(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return res.status(403).json({
                    success: false,
                    code: "DEMO_CONTEXT_REQUIRED",
                    message: "Confirma tu sesión y el cliente activo."
                });
            }
            const idempotencyKey = req.get("Idempotency-Key");
            if (!SESSION_IDEMPOTENCY_PATTERN.test(idempotencyKey || "")) {
                return res.status(400).json({
                    success: false,
                    code: "IDEMPOTENCY_KEY_REQUIRED",
                    message: "Envía una referencia de 8 a 128 caracteres."
                });
            }
            try {
                const { websiteUsernameId } = customer(req);
                const result = await send("/api/v1/identity-sessions", {
                    method: "POST",
                    body: {
                        websiteUsernameId,
                        ...(Array.isArray(req.body?.requiredServices) ? { requiredServices: req.body.requiredServices } : {}),
                        ...(Array.isArray(req.body?.conditionalServices) ? { conditionalServices: req.body.conditionalServices } : {}),
                        ...(typeof req.body?.reuseValidSteps === "boolean" ? { reuseValidSteps: req.body.reuseValidSteps } : {}),
                        ...(Number.isInteger(req.body?.expiresInMinutes) ? { expiresInMinutes: req.body.expiresInMinutes } : {}),
                        ...(req.body?.externalReference ? { externalReference: String(req.body.externalReference).slice(0, 120) } : {})
                    },
                    idempotencyKey,
                    timeoutMs: 30000
                });
                const payload = result.data;
                if (
                    payload?.success === true &&
                    payload.data?.portalUrl != null &&
                    (!UUID_PATTERN.test(payload.data.sessionId || "") ||
                        !isValidPortalUrl(payload.data.portalUrl, payload.data.sessionId, "/identity-session/"))
                ) {
                    return res.status(502).json({
                        success: false,
                        code: "INVALID_CAPTURE_URL",
                        message: "No se recibió un enlace válido para la sesión compuesta."
                    });
                }
                applyResponseHeaders(res, result);
                return res.status(result.status).json(payload);
            } catch {
                return res.status(502).json({
                    success: false,
                    code: "IDENTITY_TRANSPORT_UNCONFIRMED",
                    message: "No fue posible confirmar la sesión de identidad."
                });
            }
        },

        async getIdentitySession(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return res.status(403).json({
                    success: false,
                    code: "DEMO_CONTEXT_REQUIRED",
                    message: "Confirma tu sesión y el cliente activo."
                });
            }
            if (!UUID_PATTERN.test(req.params.sessionId || "")) {
                return res.status(404).json({
                    success: false,
                    code: "IDENTITY_SESSION_NOT_FOUND",
                    message: "No se encontró la sesión de identidad."
                });
            }
            try {
                const { websiteUsernameId } = customer(req);
                const result = await send("/api/v1/identity-sessions/" + encodeURIComponent(req.params.sessionId), {
                    method: "GET",
                    timeoutMs: 25000
                });
                if (result.data?.success === true && result.data?.data?.websiteUsernameId !== websiteUsernameId) {
                    return res.status(404).json({
                        success: false,
                        code: "IDENTITY_SESSION_NOT_FOUND",
                        message: "No se encontró la sesión del cliente activo."
                    });
                }
                if (
                    result.data?.success === true &&
                    result.data?.data?.portalUrl != null &&
                    !isValidPortalUrl(result.data.data.portalUrl, result.data.data.sessionId, "/identity-session/")
                ) {
                    return res.status(502).json({
                        success: false,
                        code: "INVALID_CAPTURE_URL",
                        message: "No se recibió un enlace válido para la sesión compuesta."
                    });
                }
                applyResponseHeaders(res, result);
                return res.status(result.status).json(result.data);
            } catch {
                return res.status(502).json({
                    success: false,
                    code: "IDENTITY_TRANSPORT_UNCONFIRMED",
                    message: "No fue posible consultar la sesión de identidad."
                });
            }
        },

        async runIdentitySessionStep(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return res.status(403).json({
                    success: false,
                    code: "DEMO_CONTEXT_REQUIRED",
                    message: "Confirma tu sesión y el cliente activo."
                });
            }
            if (!UUID_PATTERN.test(req.params.sessionId || "")) {
                return res.status(404).json({
                    success: false,
                    code: "IDENTITY_SESSION_NOT_FOUND",
                    message: "No se encontró la sesión de identidad."
                });
            }
            try {
                const serviceId = encodeURIComponent(String(req.params.serviceId || "").trim());
                const result = await send(`/api/v1/identity-sessions/${encodeURIComponent(req.params.sessionId)}/steps/${serviceId}`, {
                    method: "POST",
                    body: req.body || {},
                    timeoutMs: 115000
                });
                applyResponseHeaders(res, result);
                return res.status(result.status).json(result.data);
            } catch {
                return res.status(502).json({
                    success: false,
                    code: "IDENTITY_TRANSPORT_UNCONFIRMED",
                    message: "No fue posible confirmar el paso de identidad."
                });
            }
        },

        async closeIdentitySession(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return res.status(403).json({
                    success: false,
                    code: "DEMO_CONTEXT_REQUIRED",
                    message: "Confirma tu sesión y el cliente activo."
                });
            }
            if (!UUID_PATTERN.test(req.params.sessionId || "")) {
                return res.status(404).json({
                    success: false,
                    code: "IDENTITY_SESSION_NOT_FOUND",
                    message: "No se encontró la sesión de identidad."
                });
            }
            try {
                const result = await send(`/api/v1/identity-sessions/${encodeURIComponent(req.params.sessionId)}/close`, {
                    method: "POST",
                    body: {},
                    timeoutMs: 25000
                });
                applyResponseHeaders(res, result);
                return res.status(result.status).json(result.data);
            } catch {
                return res.status(502).json({
                    success: false,
                    code: "IDENTITY_TRANSPORT_UNCONFIRMED",
                    message: "No fue posible cerrar la sesión de identidad."
                });
            }
        },

        async evaluateRisk(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return res.status(403).json({
                    success: false,
                    code: "DEMO_CONTEXT_REQUIRED",
                    message: "Confirma tu sesión y el cliente activo."
                });
            }
            const idempotencyKey = req.get("Idempotency-Key");
            if (!SESSION_IDEMPOTENCY_PATTERN.test(idempotencyKey || "")) {
                return res.status(400).json({
                    success: false,
                    code: "IDEMPOTENCY_KEY_REQUIRED",
                    message: "Envía Idempotency-Key de 8 a 128 caracteres."
                });
            }
            try {
                const { websiteUsernameId } = customer(req);
                const result = await send("/api/v1/risk-evaluations", {
                    method: "POST",
                    body: { websiteUsernameId, metrics: req.body?.metrics || {} },
                    idempotencyKey,
                    timeoutMs: 25000
                });
                applyResponseHeaders(res, result);
                return res.status(result.status).json(result.data);
            } catch {
                return res.status(502).json({
                    success: false,
                    code: "RISK_TRANSPORT_UNCONFIRMED",
                    message: "No fue posible completar la evaluación de riesgo."
                });
            }
        }
    };
}

export const demoIdentityServices = createDemoIdentityHandlers();
