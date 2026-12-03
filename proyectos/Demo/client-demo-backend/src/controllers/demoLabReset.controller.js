import { applyResponseHeaders, callPerfectFlow } from "../services/perfectFlowClient.js";
import { demoSessionContext } from "../middlewares/demoContext.middleware.js";
import { clearCustomScenarios } from "../config/demoScenarios.js";

let resetInFlight = false;
const resetPath = "/api/v1/demo-lab/reset";

/** Consulta el alcance que PerfectFlow autoriza para el comercio configurado. */
export async function readDemoLabReset(req, res) {
    res.set("Cache-Control", "no-store");
    try {
        const result = await callPerfectFlow(resetPath, { directReset: true });
        applyResponseHeaders(res, result);
        return res.status(result.status).json(result.data);
    } catch {
        return res.status(502).json({ success: false, code: "DEMO_RESET_UNAVAILABLE",
            message: "No se pudo consultar el alcance de reinicio en PerfectFlow." });
    }
}

/** Transmite el reinicio autorizado al comercio configurado. */
export const resetAllDemoTests = async (req, res) => {
    res.set("Cache-Control", "no-store");
    const context = demoSessionContext(req.demoScenario);
    if (!context || req.get("X-Demo-Context") !== context) {
        return res.status(409).json({ success: false, code: "DEMO_CONTEXT_CHANGED",
            message: "Selecciona de nuevo un escenario antes de reiniciar los datos de prueba." });
    }
    const confirmation = req.body?.confirmation;
    const clientId = process.env.PERFECT_FLOW_CLIENT_ID?.trim();
    if (confirmation !== "REINICIAR PRUEBAS" &&
        (!clientId || confirmation !== "BORRAR HISTORIAL COMERCIO " + clientId)) {
        return res.status(400).json({ success: false, code: "DEMO_RESET_CONFIRM_REQUIRED",
            message: "Escribe la frase de confirmación indicada en el laboratorio." });
    }
    if (resetInFlight) {
        return res.status(409).json({ success: false, code: "DEMO_RESET_IN_PROGRESS",
            message: "Ya se está reiniciando el laboratorio." });
    }
    resetInFlight = true;
    try {
        const result = await callPerfectFlow(resetPath, {
            method: "POST", directReset: true, body: { confirmation },
            timeoutMs: confirmation === "REINICIAR PRUEBAS" ? undefined : 120_000
        });
        if (result.status === 200 && result.data.success === true && result.data.code === "DEMO_LAB_RESET") {
            clearCustomScenarios();
        }
        applyResponseHeaders(res, result);
        return res.status(result.status).json(result.data);
    } catch {
        return res.status(502).json({ success: false, code: "DEMO_RESET_UNAVAILABLE",
            message: "No se pudo confirmar el reinicio general con PerfectFlow." });
    } finally {
        resetInFlight = false;
    }
};
