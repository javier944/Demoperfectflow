import { callPerfectFlow, demoCustomer, applyResponseHeaders } from "../services/perfectFlowClient.js";

/**
 * Comprueba si la funcionalidad está habilitada por la configuración.
  */
const enabled = res => {
    res.setHeader("Cache-Control", "no-store");
    if (process.env.DEMO_TRACE_ENABLED === "true") {
        return true;
    }
    let response = {
        success: false,
        code: "DEMO_TRACE_DISABLED",
        message: "La trazabilidad de demostración está deshabilitada."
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
    res.status(404).json(response);
    return false;
};

/**
 * Informa que el tablero general fue retirado, sin hacer consultas externas.
  */
export const getDemoTraceability = async (req, res) => {
    if (!enabled(res)) {
        return;
    }
    try {
        // Esta pantalla general se retiró. No llamar una ruta que la API ya no monta.
        // Conservar el contrato de error de filtros para clientes heredados.
        for (const key of ["page", "limit", "eventType"]) {
            const value = req.query[key];
            if (value !== undefined && typeof value !== "string") {
                let response2 = {
                    success: false,
                    code: "INVALID_TRACE_FILTER",
                    message: "Filtro de consulta inválido."
                };
                if (res.locals?.demoTrace) {
                    res.setHeader("Cache-Control", "no-store");
                    response2 = {
                        ...response2,
                        demoTrace: {
                            ...res.locals.demoTrace,
                            redacted: false
                        }
                    };
                }
                return res.status(400).json(response2);
            }
        }
        let response = {
            success: false,
            code: "DEMO_TRACE_RETIRED",
            message: "La consulta general de trazabilidad fue retirada. Consulta el estado de la operación existente."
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
        return res.status(410).json(response);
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
 * Consulta la evidencia asociada a la sesión manual conocida por el Demo.
  */
export const getManualSessionTrace = async (req, res) => {
    // El seguimiento de una sesión existente es operativo, no un panel de auditoría.
    // El comercio/jugador se obtiene de la configuración del Demo, nunca del navegador.
    res.setHeader("Cache-Control", "no-store");
    try {
        const {
            websiteUsernameId
        } = demoCustomer(req);
        const sessionId = String(req.params.sessionId || "");
        if (!/^[A-Za-z0-9_-]{1,128}$/.test(sessionId)) {
            let response5 = {
                success: false,
                code: "INVALID_SESSION_ID",
                message: "Identificador de sesión inválido."
            };
            if (res.locals?.demoTrace) {
                res.setHeader("Cache-Control", "no-store");
                response5 = {
                    ...response5,
                    demoTrace: {
                        ...res.locals.demoTrace,
                        redacted: false
                    }
                };
            }
            return res.status(400).json(response5);
        }
        const path = `/api/v1/accounts/verification-session/${encodeURIComponent(sessionId)}`;
        const result = await callPerfectFlow(path);

        // El API key aísla el comercio. El Demo limita además la respuesta a su jugador.
        // No exponer cuentas de otro jugador porque alguien cambie el sessionId en la URL.
        if (result.status >= 200 && result.status < 300) {
            if (typeof result.data?.status !== "string" || !result.data?.websiteUsernameId) {
                throw new Error("INVALID_UPSTREAM_RESPONSE");
            }
            if (result.data.websiteUsernameId !== websiteUsernameId) {
                let response6 = {
                    success: false,
                    code: "CUSTOMER_CONTEXT_MISMATCH",
                    message: "La sesión no corresponde al jugador de esta demostración."
                };
                if (res.locals?.demoTrace) {
                    res.setHeader("Cache-Control", "no-store");
                    response6 = {
                        ...response6,
                        demoTrace: {
                            ...res.locals.demoTrace,
                            redacted: false
                        }
                    };
                }
                return res.status(403).json(response6);
            }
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
