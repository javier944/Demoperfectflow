import { recordProcessEvent } from "../services/processEvent.service.js";

/** Captura también los errores respondidos directamente por un controlador; no registra secretos del body. */
export const captureProcessResult = (req, res, next) => {
    const startedAt = Date.now();
    // Cada controlador deja explícitamente el resultado público para la auditoría.
    // finish observa la respuesta terminada; no reemplaza res.json ni modifica su contrato.
    res.once("finish", () => {
        const body = res.locals.processResult;
        const quietRead = req.method === "GET" && res.statusCode < 400;
        const isMonitor = req.path.includes("/monitor/events") || req.path.includes("/reports/errors");
        const completedDemoReset = res.statusCode === 200 &&
            ["/demo-lab/customer/reset", "/demo-lab/reset", "/demo-lab/public/customer/reset", "/demo-lab/public/reset"].includes(req.route?.path);
        if (!quietRead && !isMonitor && !completedDemoReset) {
            const safePath = req.route?.path || req.path.replace(/[a-f0-9-]{24,}/gi, "[id]");
            const payload = body?.data || body || {};
            const context = req.perfectFlowCustomer || req.customerProfile || {};
            const data = {
                eventId: `http:${req.requestId}`,
                requestId: req.requestId,
                clientId: req.perfectFlowClientId || req.backofficeClientId || req.monitorClientId || null,
                websiteUsernameId: context.websiteUsernameId || req.monitorCustomerId || null,
                operationId: payload.accountVerificationId || payload.transactionId || req.params?.verificationId || null,
                sessionId: payload.sessionId || req.params?.sessionId || null,
                process: `${req.method} ${safePath}`,
                phase: "response",
                status: payload.status || (res.statusCode >= 400 ? "error" : "completed"),
                code: body?.code || (res.statusCode >= 400 ? "REQUEST_ERROR" : "OK"),
                message: body?.message || (res.statusCode >= 400 ? "No fue posible completar la solicitud." : "Solicitud procesada."),
                provider: String(body?.code || "").startsWith("STP_") ? "stp" : null,
                httpStatus: res.statusCode,
                severity: res.statusCode >= 400 ? "error" : "info",
                durationMs: Date.now() - startedAt
            };
            // No sustituye el resultado del negocio si MongoDB falla. El log seguro permite alertar al operador.
            void recordProcessEvent(data).catch(error => console.error("PROCESS_EVENT_PERSISTENCE_ERROR", {
                eventId: data.eventId,
                requestId: data.requestId,
                code: data.code,
                errorType: error.name
            }));
        }
    });
    next();
};
