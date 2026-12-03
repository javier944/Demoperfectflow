import { AsyncLocalStorage } from "node:async_hooks";
import { randomUUID } from "node:crypto";

// Observación por solicitud. No comparte evidencias entre solicitudes concurrentes.
const requestContext = new AsyncLocalStorage();


/** Conserva la evidencia de la demo, sin divulgar el correo ni el teléfono del titular. */
const redactContact = (value, key = "") => {
    if (/^(phone|telephone|telefono|teléfono|email|customerPhone|customerEmail|registrationDeviceMac|deviceMac|registrationIp|gameIp|clientIp)$/i.test(key)) {
        return value == null ? value : "[dato personal]";
    }
    if (Array.isArray(value)) return value.map(item => redactContact(item));
    if (value && typeof value === "object" && Object.getPrototypeOf(value) === Object.prototype) {
        return Object.fromEntries(Object.entries(value).map(([name, child]) => [name, redactContact(child, name)]));
    }
    return value;
};
export const sanitizeTrace = value => redactContact(structuredClone(value ?? null));

/** Solo la demo recibe el detalle. El contrato del depósito con certeza no cambia. */
export const captureDemoTrace = (req, res, next) => {
    const enabled = process.env.DEMO_TRACE_ENABLED === "true";
    const confirmedDeposit = req.path === "/deposits/simulate" && req.body?.confirmedData === true;
    const fiscalCapture = req.path.startsWith("/kyc/") && req.body?.nombres !== undefined;
    if (!enabled || confirmedDeposit || req.demoScenario?.custom || fiscalCapture || req.path.startsWith("/traceability")) {
        return next();
    }
    const trace = {
        id: randomUUID(),
        observedAt: new Date().toISOString(),
        steps: [],
        omittedSteps: 0
    };
    // El controlador añade el detalle de forma explícita al construir su JSON.
    res.locals.demoTrace = trace;
    return requestContext.run(trace, next);
};

/**
 * Registra el inicio observado de la llamada al servidor de origen.
  */
export const beginUpstreamTrace = (path, method, body) => {
    try {
        const trace = requestContext.getStore();
        if (!trace) {
            return null;
        }
        const step = {
            number: trace.steps.length + 1,
            method,
            path,
            startedAt: new Date().toISOString(),
            request: sanitizeTrace(body ?? null),
            state: "sent"
        };
        trace.steps.push(step);
        return step;
    } catch {
        return null;
    }
};

/**
 * Añade la respuesta o el fallo observado a la llamada registrada.
  */
export const finishUpstreamTrace = (step, result, error = null) => {
    if (!step) {
        return;
    }
    try {
        step.finishedAt = new Date().toISOString();
        step.durationMs = Math.max(0, Date.parse(step.finishedAt) - Date.parse(step.startedAt));
        if (error) {
            step.state = "unconfirmed";
            // Conserva el fallo observado para poder inspeccionarlo en la demo.
            step.error = {
                name: error.name || "Error",
                message: error.message ?? null,
                code: error.code || "TRANSPORT_ERROR"
            };
            return;
        }
        step.state = "responded";
        step.httpStatus = result.status;
        step.requestId = result.data?.requestId || result.headers?.get?.("X-Request-Id") || null;
        step.response = sanitizeTrace(result.data);
    } catch {
        step.state = "trace_unavailable";
    }
};
