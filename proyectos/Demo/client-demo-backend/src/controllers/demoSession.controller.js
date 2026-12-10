import { applyResponseHeaders, callPerfectFlow, demoCustomer } from "../services/perfectFlowClient.js";
import { savedKycStatus } from "../services/perfectFlow.service.js";
import { demoDeviceEvidence } from "../services/demoDeviceEvidence.js";

/**
 * Crea la sesión de retiro con el contexto del cliente y las comprobaciones existentes.
  */
export const createWithdrawalSession = async (req, res) => {
    try {
        const customer = demoCustomer(req);
        const kyc = await savedKycStatus(customer.websiteUsernameId, customer.customerName);

        // Los errores de Perfect Flow se devuelven tal como fueron recibidos.
        if (kyc.status < 200 || kyc.status >= 300) {
            applyResponseHeaders(res, kyc);
            let response = kyc.data;
            if (res.locals?.demoTrace) {
                res.setHeader("Cache-Control", "no-store");
                response = {
                    ...response,
                    demoTrace: {
                        ...res.locals.demoTrace,
                        redacted: false
                    }
                };
            }
            return res.status(kyc.status).json(response);
        }

        // El nombre legal proviene del KYC aprobado en Perfect Flow, no del
        // archivo .env si este quedó desactualizado. La decisión sigue en la API.
        const verifiedName = kyc.data.webSiteKycStatus === "verified" ? kyc.data.customerName : null;
        const withdrawalBody = {
            websiteUsernameId: customer.websiteUsernameId,
            customerName: verifiedName || customer.customerName,
            ...demoDeviceEvidence(req)
        };
        if (req.body?.previousIntentKey) withdrawalBody.previousIntentKey = req.body.previousIntentKey;
        if (Object.hasOwn(req.body || {}, "withdrawalAmount")) withdrawalBody.withdrawalAmount = req.body.withdrawalAmount;
        if (Object.hasOwn(req.body || {}, "paymentMethod")) withdrawalBody.paymentMethod = req.body.paymentMethod;
        if (Object.hasOwn(req.body || {}, "currency")) withdrawalBody.currency = req.body.currency;
        const result = await callPerfectFlow("/api/v1/withdrawals/session", {
            method: "POST",
            body: withdrawalBody,
            idempotencyKey: req.get?.("Idempotency-Key")
        });
        applyResponseHeaders(res, result);
        let response = result.data;
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(result.status).json(response);
    } catch (error) {
        console.error("PERFECT FLOW WITHDRAWAL SESSION ERROR:", error.code || error.message);
        console.error("PERFECT_FLOW_TRANSPORT_ERROR", {
            name: error.name,
            code: error.code,
            causeCode: error.cause?.code
        });
        let status = 502;
        let code = "UPSTREAM_UNAVAILABLE";
        let message = "No se recibió una respuesta válida de Perfect Flow. No se confirmó el resultado de la operación.";
        if (error.message === "UPSTREAM_NOT_CONFIGURED") {
            status = 503;
            code = "UPSTREAM_NOT_CONFIGURED";
            message = "El backend de ejemplo no tiene configurada la conexión con Perfect Flow.";
        } else if (["TimeoutError", "AbortError"].includes(error.name) || error.code === "ETIMEDOUT") {
            status = 504;
            code = "UPSTREAM_TIMEOUT";
        }
        let response = {
            success: false,
            source: "client-demo-transport",
            code,
            message
        };
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(status).json(response);
    }
};

/**
 * Consulta la sesión de retiro y devuelve su estado y los datos disponibles de la cuenta.
  */
export const getWithdrawalSession = async (req, res) => {
    try {
        const result = await callPerfectFlow(`/api/v1/withdrawals/session/${encodeURIComponent(req.params.sessionId)}?websiteUsernameId=${encodeURIComponent(demoCustomer(req).websiteUsernameId)}`);
        applyResponseHeaders(res, result);
        let response = result.data;
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(result.status).json(response);
    } catch (error) {
        console.error("PERFECT_FLOW_TRANSPORT_ERROR", {
            name: error.name,
            code: error.code,
            causeCode: error.cause?.code
        });
        let status = 502;
        let code = "UPSTREAM_UNAVAILABLE";
        let message = "No se recibió una respuesta válida de Perfect Flow. No se confirmó el resultado de la operación.";
        if (error.message === "UPSTREAM_NOT_CONFIGURED") {
            status = 503;
            code = "UPSTREAM_NOT_CONFIGURED";
            message = "El backend de ejemplo no tiene configurada la conexión con Perfect Flow.";
        } else if (["TimeoutError", "AbortError"].includes(error.name) || error.code === "ETIMEDOUT") {
            status = 504;
            code = "UPSTREAM_TIMEOUT";
        }
        let response = {
            success: false,
            source: "client-demo-transport",
            code,
            message
        };
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(status).json(response);
    }
};

/**
 * Abre una sesión para verificar una cuenta con los datos y permisos del cliente.
  */
export const createAccountVerificationSession = async (req, res) => {
    try {
        const customer = demoCustomer(req);
        // La apertura de una verificación nueva exige identidad persistida verificada.
        // Un seguimiento explícito de una operación previa conserva su acceso de lectura.
        const tracking = req.body?.trackingCode;
        if (typeof tracking !== "string" || !tracking.trim()) {
            const kyc = await savedKycStatus(customer.websiteUsernameId, customer.customerName);
            if (kyc.status < 200 || kyc.status >= 300) {
                applyResponseHeaders(res, kyc);
                return res.status(kyc.status).json(kyc.data);
            }
            if (kyc.data?.success !== true || kyc.data.websiteUsernameId !== customer.websiteUsernameId ||
                typeof kyc.data.alreadyVerified !== "boolean") {
                return res.status(502).json({
                    success: false,
                    code: "KYC_STATUS_UNAVAILABLE",
                    message: "No se pudo confirmar el estado de identidad.",
                });
            }
            if (!kyc.data.alreadyVerified || kyc.data.webSiteKycStatus !== "verified") {
                return res.status(403).json({
                    success: false,
                    code: "CUSTOMER_IDENTITY_REQUIRED",
                    message: "Verificar cuenta está disponible únicamente para clientes con identidad verificada.",
                });
            }
        }
        const result = await callPerfectFlow("/api/v1/accounts/verification-session", {
            method: "POST",
            body: {
                websiteUsernameId: customer.websiteUsernameId,
                customerName: customer.customerName,
                ...(req.body?.trackingCode !== undefined ? { trackingCode: req.body.trackingCode } : {}),
                ...(req.body?.useRecentValidation !== undefined ? { useRecentValidation: req.body.useRecentValidation } : {})
            },
            idempotencyKey: req.get?.("Idempotency-Key")
        });
        applyResponseHeaders(res, result);
        let response = result.data;
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(result.status).json(response);
    } catch (error) {
        console.error("PERFECT_FLOW_TRANSPORT_ERROR", {
            name: error.name,
            code: error.code,
            causeCode: error.cause?.code
        });
        let status = 502;
        let code = "UPSTREAM_UNAVAILABLE";
        let message = "No se recibió una respuesta válida de Perfect Flow. No se confirmó el resultado de la operación.";
        if (error.message === "UPSTREAM_NOT_CONFIGURED") {
            status = 503;
            code = "UPSTREAM_NOT_CONFIGURED";
            message = "El backend de ejemplo no tiene configurada la conexión con Perfect Flow.";
        } else if (["TimeoutError", "AbortError"].includes(error.name) || error.code === "ETIMEDOUT") {
            status = 504;
            code = "UPSTREAM_TIMEOUT";
        }
        let response = {
            success: false,
            source: "client-demo-transport",
            code,
            message
        };
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(status).json(response);
    }
};

/**
 * Procesa la solicitud de verificación manual con el contrato actual del endpoint.
  */
export const manualVerificationAccountButton = async (req, res) => {
    try {
        const customer = demoCustomer(req);
        const result = await callPerfectFlow("/api/v1/accounts/manual-verification", {
            method: "POST",
            body: {
                websiteUsernameId: customer.websiteUsernameId,
                customerName: customer.customerName,
                clabe: req.body?.clabe
            },
            idempotencyKey: req.get?.("Idempotency-Key")
        });
        applyResponseHeaders(res, result);
        let response = result.data;
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(result.status).json(response);
    } catch (error) {
        console.error("PERFECT_FLOW_TRANSPORT_ERROR", {
            name: error.name,
            code: error.code,
            causeCode: error.cause?.code
        });
        let status = 502;
        let code = "UPSTREAM_UNAVAILABLE";
        let message = "No se recibió una respuesta válida de Perfect Flow. No se confirmó el resultado de la operación.";
        if (error.message === "UPSTREAM_NOT_CONFIGURED") {
            status = 503;
            code = "UPSTREAM_NOT_CONFIGURED";
            message = "El backend de ejemplo no tiene configurada la conexión con Perfect Flow.";
        } else if (["TimeoutError", "AbortError"].includes(error.name) || error.code === "ETIMEDOUT") {
            status = 504;
            code = "UPSTREAM_TIMEOUT";
        }
        let response = {
            success: false,
            source: "client-demo-transport",
            code,
            message
        };
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(status).json(response);
    }
};

/**
 * Consulta el estado de la validación identificada por su código de seguimiento.
  */
export const getAccountValidation = async (req, res) => {
    try {
        const path = "/api/v1/accounts/validation/" + encodeURIComponent(req.params.trackingCode);
        const { websiteUsernameId } = demoCustomer(req);
        const query = new URLSearchParams({ websiteUsernameId });
        const result = await callPerfectFlow(path + "?" + query);
        applyResponseHeaders(res, result);
        let response = result.data;
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(result.status).json(response);
    } catch (error) {
        console.error("PERFECT_FLOW_TRANSPORT_ERROR", {
            name: error.name,
            code: error.code,
            causeCode: error.cause?.code
        });
        let status = 502;
        let code = "UPSTREAM_UNAVAILABLE";
        let message = "No se recibió una respuesta válida de Perfect Flow. No se confirmó el resultado de la operación.";
        if (error.message === "UPSTREAM_NOT_CONFIGURED") {
            status = 503;
            code = "UPSTREAM_NOT_CONFIGURED";
            message = "El backend de ejemplo no tiene configurada la conexión con Perfect Flow.";
        } else if (["TimeoutError", "AbortError"].includes(error.name) || error.code === "ETIMEDOUT") {
            status = 504;
            code = "UPSTREAM_TIMEOUT";
        }
        let response = {
            success: false,
            source: "client-demo-transport",
            code,
            message
        };
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(status).json(response);
    }
};

/**
 * Consulta las CLABEs compartidas que permite el contexto autenticado.
  */
export const sharedDepositClabes = async (req, res) => {
    try {
        const result = await callPerfectFlow("/api/v1/accounts/shared-deposit-clabes");
        applyResponseHeaders(res, result);
        let response = result.data;
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(result.status).json(response);
    } catch (error) {
        console.error("PERFECT_FLOW_TRANSPORT_ERROR", {
            name: error.name,
            code: error.code,
            causeCode: error.cause?.code
        });
        let status = 502;
        let code = "UPSTREAM_UNAVAILABLE";
        let message = "No se recibió una respuesta válida de Perfect Flow. No se confirmó el resultado de la operación.";
        if (error.message === "UPSTREAM_NOT_CONFIGURED") {
            status = 503;
            code = "UPSTREAM_NOT_CONFIGURED";
            message = "El backend de ejemplo no tiene configurada la conexión con Perfect Flow.";
        } else if (["TimeoutError", "AbortError"].includes(error.name) || error.code === "ETIMEDOUT") {
            status = 504;
            code = "UPSTREAM_TIMEOUT";
        }
        let response = {
            success: false,
            source: "client-demo-transport",
            code,
            message
        };
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(status).json(response);
    }
};

/** Notifica el cierre usando el propietario configurado en el backend del comercio. */
async function notifySessionClose(resource, req) {
    const customer = demoCustomer(req);
    const id = encodeURIComponent(req.params.sessionId);
    return callPerfectFlow("/api/v1/" + resource + "/" + id + "/close", {
        method: "POST",
        body: {
            websiteUsernameId: customer.websiteUsernameId,
            portalKey: req.body?.portalKey
        }
    });
}

/** Comunica el cierre de la sesión al servicio responsable en PerfectFlow. */
export const closeWithdrawalSession = async (req, res) => {
    try {
        const result = await notifySessionClose("withdrawals/session", req);
        applyResponseHeaders(res, result);
        let response = result.data;
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(result.status).json(response);
    } catch (error) {
        console.error("PERFECT_FLOW_TRANSPORT_ERROR", {
            name: error.name,
            code: error.code,
            causeCode: error.cause?.code
        });
        let status = 502;
        let code = "UPSTREAM_UNAVAILABLE";
        let message = "No se recibió una respuesta válida de Perfect Flow. No se confirmó el resultado de la operación.";
        if (error.message === "UPSTREAM_NOT_CONFIGURED") {
            status = 503;
            code = "UPSTREAM_NOT_CONFIGURED";
            message = "El backend de ejemplo no tiene configurada la conexión con Perfect Flow.";
        } else if (["TimeoutError", "AbortError"].includes(error.name) || error.code === "ETIMEDOUT") {
            status = 504;
            code = "UPSTREAM_TIMEOUT";
        }
        let response = {
            success: false,
            source: "client-demo-transport",
            code,
            message
        };
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(status).json(response);
    }
};
/** Comunica el cierre de la sesión al servicio responsable en PerfectFlow. */
export const closeVerificationSession = async (req, res) => {
    try {
        const result = await notifySessionClose("accounts/verification-session", req);
        applyResponseHeaders(res, result);
        let response = result.data;
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(result.status).json(response);
    } catch (error) {
        console.error("PERFECT_FLOW_TRANSPORT_ERROR", {
            name: error.name,
            code: error.code,
            causeCode: error.cause?.code
        });
        let status = 502;
        let code = "UPSTREAM_UNAVAILABLE";
        let message = "No se recibió una respuesta válida de Perfect Flow. No se confirmó el resultado de la operación.";
        if (error.message === "UPSTREAM_NOT_CONFIGURED") {
            status = 503;
            code = "UPSTREAM_NOT_CONFIGURED";
            message = "El backend de ejemplo no tiene configurada la conexión con Perfect Flow.";
        } else if (["TimeoutError", "AbortError"].includes(error.name) || error.code === "ETIMEDOUT") {
            status = 504;
            code = "UPSTREAM_TIMEOUT";
        }
        let response = {
            success: false,
            source: "client-demo-transport",
            code,
            message
        };
        if (res.locals?.demoTrace) {
            res.setHeader("Cache-Control", "no-store");
            response = {
                ...response,
                demoTrace: {
                    ...res.locals.demoTrace,
                    redacted: false
                }
            };
        }
        return res.status(status).json(response);
    }
};
