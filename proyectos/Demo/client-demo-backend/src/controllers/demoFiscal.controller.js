import { applyResponseHeaders, callPerfectFlow, demoCustomer } from "../services/perfectFlowClient.js";
import { savedKycStatus } from "../services/perfectFlow.service.js";

/**
 * Envía los datos al cálculo de RFC de Perfect Flow y devuelve su respuesta.
  */
export const calculateRfc = async (req, res) => {
    try {
        const result = await callPerfectFlow("/api/v1/rfc/calculate", {
            method: "POST",
            body: Object.assign(Object.create(null), req.body, demoCustomer(req)),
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
 * Consulta el estado de identidad utilizado por la demostración.
  */
export const getSandboxKycStatus = async (req, res) => {
    res.set("Cache-Control", "no-store");
    try {
        const customer = demoCustomer(req);
        const result = await savedKycStatus(customer.websiteUsernameId, customer.customerName);
        if (result.status === 200 && result.data?.alreadyVerified === false) {
            result.data.simulationEnabled = Boolean(req.demoScenario) || process.env.DEMO_SANDBOX_KYC === "true";
            result.data.sandboxEnabled = result.data.simulationEnabled;
        }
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
