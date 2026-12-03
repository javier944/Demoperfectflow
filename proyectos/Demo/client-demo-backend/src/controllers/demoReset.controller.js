import { callPerfectFlow, demoCustomer } from "../services/perfectFlowClient.js";
import { demoSessionContext } from "../middlewares/demoContext.middleware.js";
import { clearCustomScenariosForCustomer } from "../config/demoScenarios.js";

/** El navegador no elige comercio ni usuario. La credencial se queda en el backend. */
export const resetDemoCustomer = async (req, res) => {
    res.set("Cache-Control", "no-store");
    const context = demoSessionContext(req.demoScenario);
    if (!context || req.get("X-Demo-Context") !== context) {
        return res.status(409).json({ success: false, code: "DEMO_CONTEXT_CHANGED", message: "Recarga el demo antes de reiniciar los datos del cliente seleccionado." });
    }
    if (req.body?.confirm !== true) {
        return res.status(400).json({ success: false, code: "DEMO_RESET_CONFIRM_REQUIRED", message: "Confirma el reinicio del cliente demo." });
    }
    try {
        const customer = demoCustomer(req);
        const result = await callPerfectFlow("/api/v1/demo-lab/customer/reset", {
            method: "POST", directReset: true, body: { websiteUsernameId: customer.websiteUsernameId, confirm: true }
        });
        if (result.status === 200 && result.data.success === true && result.data.code === "DEMO_CUSTOMER_RESET") {
            clearCustomScenariosForCustomer(customer.websiteUsernameId);
            if (req.demoScenario?.custom) result.data.data = { ...result.data.data, scenarioCleared: true };
        }
        return res.status(result.status).json(result.data);
    } catch {
        return res.status(502).json({ success: false, code: "DEMO_RESET_UNAVAILABLE",
            message: "No se pudo confirmar el reinicio con PerfectFlow. Puedes consultar el estado y volver a intentarlo." });
    }
};
