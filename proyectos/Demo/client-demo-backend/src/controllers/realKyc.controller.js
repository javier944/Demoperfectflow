import { callPerfectFlow, demoCustomer, demoProfileContact, applyResponseHeaders } from "../services/perfectFlowClient.js";
import { demoRegistrationEvidence } from "../services/demoDeviceEvidence.js";

const uuid = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const validPortal = value => {
    try {
        const url = new URL(value);
        return url.protocol === "https:" && !url.username && !url.password &&
            ["kyc.verificamex.com", "validacionidentidad.com"].includes(url.hostname);
    } catch { return false; }
};
const fail = (res, status, code, message) => res.status(status).json({ success: false, code, message });

/** Exclusivamente la sesión real de Perfect Flow. Nunca acepta KYC declarado aprobado. */
export function createRealKycHandlers(send = callPerfectFlow) {
    const reply = (res, result, includeSession = false) => {
        applyResponseHeaders(res, result);
        if (includeSession && result.status < 300 && result.data?.success === true) {
            const item = result.data.data;
            if (!uuid.test(item?.sessionId || "") || typeof item.status !== "string" ||
                (item.verificationUrl && !validPortal(item.verificationUrl))) {
                return fail(res, 502, "REAL_KYC_RESPONSE_INVALID", "PerfectFlow no devolvió una sesión real válida.");
            }
            return res.status(result.status).json({
                success: true, code: result.data.code,
                data: { sessionId: item.sessionId, status: item.status,
                    verified: item.verified === true && item.status === "verified" &&
                        item.providerValidated === true && item.evidenceStatus === "complete",
                    evidenceStatus: item.evidenceStatus || null, reason: item.reason || null,
                    ...(item.verificationUrl ? { verificationUrl: item.verificationUrl } : {}) }
            });
        }
        return res.status(result.status).json(result.data);
    };
    const run = handler => async (req, res) => {
        res.setHeader("Cache-Control", "no-store");
        if (!req.demoPortalOperatorId || !req.get("X-Demo-Context"))
            return fail(res, 403, "DEMO_CONTEXT_REQUIRED", "Confirma la sesión y el cliente real.");
        try {
            const customer = demoCustomer(req);
            const contact = demoProfileContact(req);
            if (!customer.websiteUsernameId || !customer.customerName || !contact.phone || !contact.email)
                return fail(res, 428, "REAL_CUSTOMER_REQUIRED", "Captura los datos reales del cliente antes de verificar.");
            return await handler(req, res);
        } catch {
            return fail(res, 503, "REAL_KYC_UNAVAILABLE", "No se confirmó la operación real. Consulta la misma sesión antes de repetirla.");
        }
    };
    return {
        consent: run(async (req, res) => reply(res, await send("/api/v1/pld/consent"))),
        create: run(async (req, res) => {
            const body = req.body;
            const key = req.get("Idempotency-Key");
            if (!body || Array.isArray(body) || Object.keys(body).some(k => !["biometricConsent", "consentVersion"].includes(k)) ||
                body.biometricConsent !== true || typeof body.consentVersion !== "string" || !body.consentVersion ||
                body.consentVersion.length > 100 || !/^[A-Za-z0-9_.:-]{8,128}$/.test(key || "")) {
                return fail(res, 400, "REAL_KYC_CONSENT_REQUIRED", "Acepta el consentimiento vigente e indica una referencia de operación.");
            }
            const customer = demoCustomer(req);
            const profile = await send("/api/v1/accounts/profile", {
                method: "POST", body: { ...customer, ...demoProfileContact(req), ...demoRegistrationEvidence(req) }
            });
            if (profile.status >= 400) return reply(res, profile);
            return reply(res, await send("/api/v1/kyc/session", {
                method: "POST", body: { ...customer, biometricConsent: true, consentVersion: body.consentVersion },
                idempotencyKey: key, timeoutMs: 90000
            }), true);
        }),
        status: run(async (req, res) => {
            if (!uuid.test(req.params.sessionId || "")) return fail(res, 404, "REAL_KYC_SESSION_NOT_FOUND", "Sesión no encontrada.");
            const customer = demoCustomer(req);
            return reply(res, await send("/api/v1/kyc/session/" + req.params.sessionId +
                "?websiteUsernameId=" + encodeURIComponent(customer.websiteUsernameId), { timeoutMs: 90000 }), true);
        })
    };
}
export const realKyc = createRealKycHandlers();
