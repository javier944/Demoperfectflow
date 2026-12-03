import { demoDeviceEvidence } from "../services/demoDeviceEvidence.js";
import { demoCustomer, callPerfectFlow, applyResponseHeaders } from "../services/perfectFlowClient.js";
import { processDeposit, scenarioDeposit } from "../services/demoDeposit.service.js";

/** Envía un depósito con la identidad configurada en el servidor; conserva la idempotencia de la operación. */
export const createDeposit = async (req, res) => {
    try {
        const customer = demoCustomer(req);
        const optionalSignals = demoDeviceEvidence(req);
        const {
            transactionId,
            paymentProcessor,
            amount,
            currency,
            beneficiaryName,
            clabe,
            email,
            rfc,
            confirmedData
        } = req.body || {};
        const result = await callPerfectFlow("/api/v1/deposits", {
            method: "POST",
            body: req.demoScenario ? { ...scenarioDeposit(req.demoScenario, { amount, transactionId }), ...optionalSignals } : {
                websiteUsernameId: customer.websiteUsernameId,
                customerName: customer.customerName,
                transactionId,
                paymentProcessor,
                amount,
                currency: currency || "MXN",
                beneficiaryName,
                clabe,
                email: email || null,
                rfc: rfc || null,
                confirmedData,
                ...optionalSignals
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

/** Registra la cuenta declarada como verificada en el entorno de demostración. */
export const registerVerifiedDepositAccount = async (req, res) => {
    try {
        const result = await callPerfectFlow("/api/v1/accounts/verified", {
            method: "POST",
            body: req.demoScenario ? scenarioDeposit(req.demoScenario, req.body || {})
                : Object.assign(Object.create(null), req.body, demoCustomer(req))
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

/** Solicita la validación bancaria existente para el depósito sin certeza. */
export const validateUnconfirmedDepositAccount = async (req, res) => {
    try {
        const body = req.demoScenario ? {
            ...scenarioDeposit(req.demoScenario, req.body || {}),
            retryValidation: req.body?.retryValidation,
            retryRequestId: req.body?.retryRequestId
        } : Object.assign(Object.create(null), req.body, demoCustomer(req));
        const result = await callPerfectFlow("/api/v1/accounts/validation", {
            method: "POST",
            body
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

/** Mantiene la simulación permitida y devuelve la evidencia con el estado real de PerfectFlow. */
export const simulateNormalizedDeposit = async (req, res) => {
    try {
        const result = await processDeposit(req.body, false, req.get?.("Idempotency-Key"), req);
        if (result.headers) applyResponseHeaders(res, result);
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

/** Registra evidencia sin certeza y conserva la referencia enviada por el cajero para evitar duplicados. */
export const registerUnconfirmedDeposit = async (req, res) => {
    try {
        const operationId = req.get("Idempotency-Key");
        if (operationId && !/^[a-zA-Z0-9_-]{8,80}$/.test(operationId)) {
            let response10 = {
                success: false,
                code: "INVALID_OPERATION_ID",
                message: "La referencia del depósito no es válida."
            };
            if (res.locals?.demoTrace) {
                res.setHeader("Cache-Control", "no-store");
                response10 = {
                    ...response10,
                    demoTrace: {
                        ...res.locals.demoTrace,
                        redacted: false
                    }
                };
            }
            return res.status(400).json(response10);
        }
        const result = await processDeposit(req.body, true, operationId, req);
        if (result.headers) applyResponseHeaders(res, result);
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
