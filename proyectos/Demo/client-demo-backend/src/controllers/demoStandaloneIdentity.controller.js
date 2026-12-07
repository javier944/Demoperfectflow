import { callPerfectFlow, demoCustomer, applyResponseHeaders } from "../services/perfectFlowClient.js";

const base = "/api/v1/identity-services";
const documentServices = new Set(["ine_ocr_front", "ine_ocr_back"]);
const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const allowedKeys = (body, keys) => body && !Array.isArray(body) && typeof body === "object" &&
    Object.keys(body).length === keys.length && keys.every(key => Object.hasOwn(body, key));

const reply = (res, status, code, message) => res.status(status).json({ success: false, code, message });

function validPortal(value, sessionId, prefix = "/identity-liveness/") {
    try {
        const url = new URL(value);
        return !url.username && !url.password && !url.search &&
            (url.protocol === "https:" || url.protocol === "http:" && ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname)) &&
            url.pathname === prefix + sessionId && /^#token=[a-f0-9]{64}$/.test(url.hash);
    } catch { return false; }
}

/** Solo un cliente del Demo; no se observa el contenido sensible ni se decide el resultado del proveedor aquí. */
export function createDemoIdentityHandlers({ send = callPerfectFlow, customer = demoCustomer } = {}) {
    const relay = async (req, res, path, body, live = false) => {
        res.setHeader("Cache-Control", "no-store");
        if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
            return reply(res, 403, "DEMO_CONTEXT_REQUIRED", "Confirma tu sesión y el cliente activo.");
        }
        const idempotencyKey = req.get("Idempotency-Key");
        if (req.method === "POST" && !/^[A-Za-z0-9_.:-]{1,128}$/.test(idempotencyKey || "")) {
            return reply(res, 400, "IDEMPOTENCY_KEY_REQUIRED", "Envía una referencia para evitar repetir el servicio.");
        }
        try {
            const { websiteUsernameId } = customer(req);
            const result = await send(base + path, {
                method: req.method,
                ...(body !== undefined ? { body: { ...body, websiteUsernameId }, idempotencyKey } : {}),
                timeoutMs: 115000
            });
            const payload = result.data;
            if (payload?.success === true && payload.data?.websiteUsernameId !== websiteUsernameId) {
                return reply(res, 404, "IDENTITY_OPERATION_NOT_FOUND", "No se encontró la operación del cliente activo.");
            }
            if (live && payload?.success === true && payload.data?.portalUrl != null &&
                (!uuid.test(payload.data.sessionId || "") || !validPortal(payload.data.portalUrl, payload.data.sessionId))) {
                return reply(res, 502, "INVALID_CAPTURE_URL", "No se recibió un enlace de captura válido.");
            }
            applyResponseHeaders(res, result);
            return res.status(result.status).json(payload);
        } catch {
            return reply(res, 502, "IDENTITY_TRANSPORT_UNCONFIRMED", "No se recibió un resultado confirmado. No repitas el servicio con una referencia nueva.");
        }
    };
    return {
        ocr(req, res) {
            const service = req.params.serviceId;
            if (!documentServices.has(service)) return reply(res, 404, "DEMO_IDENTITY_SERVICE_UNKNOWN", "Servicio no disponible en este panel.");
            if (!allowedKeys(req.body, ["image", "consent"]) || req.body.consent !== true ||
                !req.body.image || !allowedKeys(req.body.image, ["mimeType", "base64"])) {
                return reply(res, 400, "DEMO_DOCUMENT_REQUIRED", "Captura el documento y confirma la autorización.");
            }
            return relay(req, res, "/" + service, { consent: true, image: req.body.image });
        },
        operation(req, res) {
            return uuid.test(req.params.operationId || "")
                ? relay(req, res, "/operations/" + req.params.operationId)
                : reply(res, 404, "IDENTITY_OPERATION_NOT_FOUND", "No se encontró la operación.");
        },
        createLiveness(req, res) {
            if (!allowedKeys(req.body, [])) return reply(res, 400, "INVALID_CAPTURE_REQUEST", "No se reciben fotos para la prueba de vida.");
            return relay(req, res, "/liveness/session", {}, true);
        },
        liveness(req, res) {
            return uuid.test(req.params.sessionId || "")
                ? relay(req, res, "/liveness/session/" + req.params.sessionId, undefined, true)
                : reply(res, 404, "IDENTITY_OPERATION_NOT_FOUND", "No se encontró la sesión.");
        },
        async createIdentitySession(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return reply(res, 403, "DEMO_CONTEXT_REQUIRED", "Confirma tu sesión y el cliente activo.");
            }
            const idempotencyKey = req.get("Idempotency-Key");
            if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(idempotencyKey || "")) {
                return reply(res, 400, "IDEMPOTENCY_KEY_REQUIRED", "Envía una referencia de 8 a 128 caracteres.");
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
                if (payload?.success === true && payload.data?.portalUrl != null &&
                    (!uuid.test(payload.data.sessionId || "") || !validPortal(payload.data.portalUrl, payload.data.sessionId, "/identity-session/"))) {
                    return reply(res, 502, "INVALID_CAPTURE_URL", "No se recibió un enlace válido para la sesión compuesta.");
                }
                applyResponseHeaders(res, result);
                return res.status(result.status).json(payload);
            } catch {
                return reply(res, 502, "IDENTITY_TRANSPORT_UNCONFIRMED", "No fue posible confirmar la sesión de identidad.");
            }
        },
        async getIdentitySession(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return reply(res, 403, "DEMO_CONTEXT_REQUIRED", "Confirma tu sesión y el cliente activo.");
            }
            if (!uuid.test(req.params.sessionId || "")) {
                return reply(res, 404, "IDENTITY_SESSION_NOT_FOUND", "No se encontró la sesión de identidad.");
            }
            try {
                const { websiteUsernameId } = customer(req);
                const result = await send("/api/v1/identity-sessions/" + encodeURIComponent(req.params.sessionId), { method: "GET", timeoutMs: 25000 });
                if (result.data?.success === true && result.data?.data?.websiteUsernameId !== websiteUsernameId) {
                    return reply(res, 404, "IDENTITY_SESSION_NOT_FOUND", "No se encontró la sesión del cliente activo.");
                }
                if (result.data?.success === true && result.data?.data?.portalUrl != null &&
                    !validPortal(result.data.data.portalUrl, result.data.data.sessionId, "/identity-session/")) {
                    return reply(res, 502, "INVALID_CAPTURE_URL", "No se recibió un enlace válido para la sesión compuesta.");
                }
                applyResponseHeaders(res, result);
                return res.status(result.status).json(result.data);
            } catch {
                return reply(res, 502, "IDENTITY_TRANSPORT_UNCONFIRMED", "No fue posible consultar la sesión de identidad.");
            }
        },
        async runIdentitySessionStep(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return reply(res, 403, "DEMO_CONTEXT_REQUIRED", "Confirma tu sesión y el cliente activo.");
            }
            if (!uuid.test(req.params.sessionId || "")) {
                return reply(res, 404, "IDENTITY_SESSION_NOT_FOUND", "No se encontró la sesión de identidad.");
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
                return reply(res, 502, "IDENTITY_TRANSPORT_UNCONFIRMED", "No fue posible confirmar el paso de identidad.");
            }
        },
        async closeIdentitySession(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return reply(res, 403, "DEMO_CONTEXT_REQUIRED", "Confirma tu sesión y el cliente activo.");
            }
            if (!uuid.test(req.params.sessionId || "")) {
                return reply(res, 404, "IDENTITY_SESSION_NOT_FOUND", "No se encontró la sesión de identidad.");
            }
            try {
                const result = await send(`/api/v1/identity-sessions/${encodeURIComponent(req.params.sessionId)}/close`, { method: "POST", body: {}, timeoutMs: 25000 });
                applyResponseHeaders(res, result);
                return res.status(result.status).json(result.data);
            } catch {
                return reply(res, 502, "IDENTITY_TRANSPORT_UNCONFIRMED", "No fue posible cerrar la sesión de identidad.");
            }
        },
        async evaluateRisk(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return reply(res, 403, "DEMO_CONTEXT_REQUIRED", "Confirma tu sesión y el cliente activo.");
            }
            const idempotencyKey = req.get("Idempotency-Key");
            if (!/^[A-Za-z0-9_.:-]{8,128}$/.test(idempotencyKey || "")) {
                return reply(res, 400, "IDEMPOTENCY_KEY_REQUIRED", "Envía Idempotency-Key de 8 a 128 caracteres.");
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
                return reply(res, 502, "RISK_TRANSPORT_UNCONFIRMED", "No fue posible completar la evaluación de riesgo.");
            }
        }
    };
}
export const demoIdentityServices = createDemoIdentityHandlers();