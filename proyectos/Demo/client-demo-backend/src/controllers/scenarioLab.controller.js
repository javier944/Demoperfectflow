import { callPerfectFlow, applyResponseHeaders } from "../services/perfectFlowClient.js";

const demoRiskAvailable = req => process.env.DEMO_LAB_RISK_ENABLED === "true" &&
    (Boolean(req.demoScenario) || process.env.DEMO_SANDBOX_KYC === "true");

const sendDisabled = res => res.status(404).json({
    success: false,
    code: "DEMO_LAB_DISABLED",
    message: "El laboratorio de pruebas está deshabilitado.",
});

export const readScenarioRiskPolicy = async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!demoRiskAvailable(req)) return sendDisabled(res);
    return forwardDemoRisk(res, "/api/v1/demo-lab/risk/policy");
};

/**
 * Envía el escenario al cálculo REAL de riesgo en PerfectFlow API.
 *
 * La configuración y los operadores se cargan desde la política guardada
 * por Backoffice. Este controlador no permite cambiar reglas ni seleccionar
 * otro comercio y no expone credenciales al frontend del Demo.
 */
export const previewScenarioRisk = async (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!demoRiskAvailable(req)) return sendDisabled(res);

    if (!req.body || typeof req.body !== "object" || Array.isArray(req.body) ||
        Object.keys(req.body).some(key => key !== "sample")) {
        return res.status(400).json({
            success: false,
            code: "DEMO_LAB_READ_ONLY",
            message: "Las configuraciones solo pueden cambiarse en Backoffice.",
        });
    }

    return forwardDemoRisk(res, "/api/v1/demo-lab/risk/preview", {
        method: "POST",
        body: { sample: req.body.sample },
    });
};

async function forwardDemoRisk(res, path, options) {
    try {
        const result = await callPerfectFlow(path, options);
        applyResponseHeaders(res, result);
        const response = res.locals?.demoTrace
            ? { ...result.data, demoTrace: { ...res.locals.demoTrace, redacted: false } }
            : result.data;
        return res.status(result.status).json(response);
    } catch (error) {
        console.error("DEMO_LAB_TRANSPORT_ERROR", {
            name: error.name,
            code: error.code,
            causeCode: error.cause?.code,
        });
        const timeout = ["TimeoutError", "AbortError"].includes(error.name) || error.code === "ETIMEDOUT";
        const unconfigured = error.message === "UPSTREAM_NOT_CONFIGURED";
        return res.status(unconfigured ? 503 : timeout ? 504 : 502).json({
            success: false,
            source: "client-demo-transport",
            code: unconfigured ? "UPSTREAM_NOT_CONFIGURED" : timeout ? "UPSTREAM_TIMEOUT" : "UPSTREAM_UNAVAILABLE",
            message: "No se recibió un resultado confirmado de PerfectFlow. Revisa su estado.",
        });
    }
}

// Ejemplo del cajero: sólo ilustra el escenario seleccionado. No registra
// evidencia, no crea movimientos, no contacta a bancos ni autoriza retiros.
export const previewScenarioDeposit = (req, res) => {
    res.setHeader("Cache-Control", "no-store");
    if (!req.demoScenario) return sendDisabled(res);
    if (!req.body || typeof req.body.amount !== "number" ||
        !Number.isFinite(req.body.amount) || req.body.amount <= 0 ||
        req.body.amount > 100000000 || Object.keys(req.body).some(key => key !== "amount")) {
        return res.status(400).json({ success: false, code: "DEMO_AMOUNT_INVALID", message: "Introduce un monto válido." });
    }
    const exampleConfirmedData = req.demoScenario.exampleConfirmedData === true;
    return res.status(200).json({
        success: true, code: "DEMO_DEPOSIT_PREVIEW", source: "client-demo",
        preview: true, amount: req.body.amount, exampleConfirmedData,
        depositRecorded: false, bankVerified: false, canWithdraw: false,
        message: exampleConfirmedData
            ? "Ejemplo de depósito con datos bancarios confirmados por el procesador. No se registró dinero ni evidencia bancaria."
            : "Ejemplo de depósito que requiere validación bancaria. No se registró dinero ni se contactó al banco."
    });
};