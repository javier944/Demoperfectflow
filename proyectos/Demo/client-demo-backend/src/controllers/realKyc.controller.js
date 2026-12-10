import { callPerfectFlow, demoCustomer, demoProfileContact, applyResponseHeaders } from "../services/perfectFlowClient.js";
import { demoRegistrationEvidence } from "../services/demoDeviceEvidence.js";

const UUID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;

function isValidRealKycPortal(value) {
    try {
        const url = new URL(value);
        return (
            url.protocol === "https:" &&
            !url.username &&
            !url.password &&
            ["kyc.verificamex.com", "validacionidentidad.com"].includes(url.hostname)
        );
    } catch {
        return false;
    }
}

function buildPublicRealKycSession(result) {
    const item = result?.data?.data;
    if (
        !UUID_PATTERN.test(item?.sessionId || "") ||
        typeof item.status !== "string" ||
        (item.verificationUrl && !isValidRealKycPortal(item.verificationUrl))
    ) {
        return null;
    }
    return {
        success: true,
        code: result.data.code,
        data: {
            sessionId: item.sessionId,
            status: item.status,
            verified:
                item.verified === true &&
                item.status === "verified" &&
                item.providerValidated === true &&
                item.evidenceStatus === "complete",
            evidenceStatus: item.evidenceStatus || null,
            reason: item.reason || null,
            ...(item.verificationUrl ? { verificationUrl: item.verificationUrl } : {})
        }
    };
}

/** Exclusivamente la sesión real de Perfect Flow. Nunca acepta KYC declarado aprobado. */
export function createRealKycHandlers(send = callPerfectFlow) {
    return {
        async consent(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return res.status(403).json({
                    success: false,
                    code: "DEMO_CONTEXT_REQUIRED",
                    message: "Confirma la sesión y el cliente real."
                });
            }
            try {
                const customer = demoCustomer(req);
                const contact = demoProfileContact(req);
                if (!customer.websiteUsernameId || !customer.customerName || !contact.phone || !contact.email) {
                    return res.status(428).json({
                        success: false,
                        code: "REAL_CUSTOMER_REQUIRED",
                        message: "Captura los datos reales del cliente antes de verificar."
                    });
                }
                const result = await send("/api/v1/pld/consent");
                applyResponseHeaders(res, result);
                return res.status(result.status).json(result.data);
            } catch {
                return res.status(503).json({
                    success: false,
                    code: "REAL_KYC_UNAVAILABLE",
                    message: "No se confirmó la operación real. Consulta la misma sesión antes de repetirla."
                });
            }
        },

        async create(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return res.status(403).json({
                    success: false,
                    code: "DEMO_CONTEXT_REQUIRED",
                    message: "Confirma la sesión y el cliente real."
                });
            }
            try {
                const customer = demoCustomer(req);
                const contact = demoProfileContact(req);
                if (!customer.websiteUsernameId || !customer.customerName || !contact.phone || !contact.email) {
                    return res.status(428).json({
                        success: false,
                        code: "REAL_CUSTOMER_REQUIRED",
                        message: "Captura los datos reales del cliente antes de verificar."
                    });
                }
                const body = req.body;
                const key = req.get("Idempotency-Key");
                if (
                    !body ||
                    Array.isArray(body) ||
                    Object.keys(body).some((k) => !["biometricConsent", "consentVersion"].includes(k)) ||
                    body.biometricConsent !== true ||
                    typeof body.consentVersion !== "string" ||
                    !body.consentVersion ||
                    body.consentVersion.length > 100 ||
                    !/^[A-Za-z0-9_.:-]{8,128}$/.test(key || "")
                ) {
                    return res.status(400).json({
                        success: false,
                        code: "REAL_KYC_CONSENT_REQUIRED",
                        message: "Acepta el consentimiento vigente e indica una referencia de operación."
                    });
                }
                const profile = await send("/api/v1/accounts/profile", {
                    method: "POST",
                    body: { ...customer, ...contact, ...demoRegistrationEvidence(req) }
                });
                if (profile.status >= 400) {
                    applyResponseHeaders(res, profile);
                    return res.status(profile.status).json(profile.data);
                }
                const result = await send("/api/v1/kyc/session", {
                    method: "POST",
                    body: { ...customer, biometricConsent: true, consentVersion: body.consentVersion },
                    idempotencyKey: key,
                    timeoutMs: 90000
                });
                applyResponseHeaders(res, result);
                if (result.status < 300 && result.data?.success === true) {
                    const publicPayload = buildPublicRealKycSession(result);
                    if (!publicPayload) {
                        return res.status(502).json({
                            success: false,
                            code: "REAL_KYC_RESPONSE_INVALID",
                            message: "PerfectFlow no devolvió una sesión real válida."
                        });
                    }
                    return res.status(result.status).json(publicPayload);
                }
                return res.status(result.status).json(result.data);
            } catch {
                return res.status(503).json({
                    success: false,
                    code: "REAL_KYC_UNAVAILABLE",
                    message: "No se confirmó la operación real. Consulta la misma sesión antes de repetirla."
                });
            }
        },

        async status(req, res) {
            res.setHeader("Cache-Control", "no-store");
            if (!req.demoPortalOperatorId || !req.get("X-Demo-Context")) {
                return res.status(403).json({
                    success: false,
                    code: "DEMO_CONTEXT_REQUIRED",
                    message: "Confirma la sesión y el cliente real."
                });
            }
            try {
                const customer = demoCustomer(req);
                const contact = demoProfileContact(req);
                if (!customer.websiteUsernameId || !customer.customerName || !contact.phone || !contact.email) {
                    return res.status(428).json({
                        success: false,
                        code: "REAL_CUSTOMER_REQUIRED",
                        message: "Captura los datos reales del cliente antes de verificar."
                    });
                }
                if (!UUID_PATTERN.test(req.params.sessionId || "")) {
                    return res.status(404).json({
                        success: false,
                        code: "REAL_KYC_SESSION_NOT_FOUND",
                        message: "Sesión no encontrada."
                    });
                }
                const result = await send(
                    "/api/v1/kyc/session/" +
                        req.params.sessionId +
                        "?websiteUsernameId=" +
                        encodeURIComponent(customer.websiteUsernameId),
                    { timeoutMs: 90000 }
                );
                applyResponseHeaders(res, result);
                if (result.status < 300 && result.data?.success === true) {
                    const publicPayload = buildPublicRealKycSession(result);
                    if (!publicPayload) {
                        return res.status(502).json({
                            success: false,
                            code: "REAL_KYC_RESPONSE_INVALID",
                            message: "PerfectFlow no devolvió una sesión real válida."
                        });
                    }
                    return res.status(result.status).json(publicPayload);
                }
                return res.status(result.status).json(result.data);
            } catch {
                return res.status(503).json({
                    success: false,
                    code: "REAL_KYC_UNAVAILABLE",
                    message: "No se confirmó la operación real. Consulta la misma sesión antes de repetirla."
                });
            }
        }
    };
}

export const realKyc = createRealKycHandlers();
