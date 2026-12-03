import { timingSafeEqual } from "node:crypto";
import { readDemoLabResetScope, resetDemoCustomerData, resetDemoLabData } from "../services/demoCustomerReset.service.js";

function allowDirectReset(req, res) {
    const secret = process.env.DEMO_DIRECT_RESET_SECRET || "";
    const received = Buffer.from(req.get("X-Demo-Direct-Reset-Secret") || "");
    const expected = Buffer.from(secret);
    if (process.env.DEMO_DIRECT_RESET_ENABLED === "true" && secret.length >= 32 &&
        received.length === expected.length && timingSafeEqual(received, expected)) return true;
    res.status(403).json({ success: false, code: "DEMO_DIRECT_RESET_FORBIDDEN",
        message: "El reinicio directo requiere autorización del operador.", requestId: req.requestId, source: "perfect-flow" });
    return false;
}

export const resetDemoCustomer = async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!allowDirectReset(req, res)) return;
    if (req.body?.confirm !== true) {
        return res.status(400).json({ success: false, code: "DEMO_RESET_CONFIRM_REQUIRED", message: "Confirma el reinicio de los datos del cliente demo.", requestId: req.requestId, source: "perfect-flow" });
    }
    try {
        const data = await resetDemoCustomerData(req.perfectFlowClientId, req.body?.websiteUsernameId);
        return res.status(200).json({ success: true, code: "DEMO_CUSTOMER_RESET", data,
            message: "Datos del cliente demo eliminados. Configuraciones, reglas y credenciales conservadas.", requestId: req.requestId, source: "perfect-flow" });
    } catch (error) {
        const status = error.status || 500;
        return res.status(status).json({ success: false, code: error.code || "DEMO_RESET_FAILED",
            message: status === 500 ? "No se pudo completar el reinicio. No se confirmó el borrado." : error.message, requestId: req.requestId, source: "perfect-flow" });
    }
};

export function getDemoLabResetScope(req, res) {
    res.set("Cache-Control", "no-store");
    if (!allowDirectReset(req, res)) return;
    const clientId = req.perfectFlowClientId;
    const scope = readDemoLabResetScope(clientId);
    if (!scope) {
        return res.status(403).json({ success: false, code: "DEMO_LAB_RESET_DISABLED",
            message: "El comercio, la base o el alcance de reinicio no coinciden con la configuración de PerfectFlow.",
            requestId: req.requestId, source: "perfect-flow" });
    }
    return res.status(200).json({ success: true, code: "DEMO_LAB_RESET_SCOPE", data: { scope, clientId },
        requestId: req.requestId, source: "perfect-flow" });
}

/** Aplica el alcance fijado por la configuración y la credencial autenticada. */
export const resetDemoLab = async (req, res) => {
    res.set("Cache-Control", "no-store");
    if (!allowDirectReset(req, res)) return;
    const clientId = req.perfectFlowClientId;
    const scope = readDemoLabResetScope(clientId);
    const confirmation = scope === "merchant_operational" ? "BORRAR HISTORIAL COMERCIO " + clientId : "REINICIAR PRUEBAS";
    if (req.body?.confirmation == null || (scope && req.body.confirmation !== confirmation)) {
        return res.status(400).json({ success: false, code: "DEMO_RESET_CONFIRM_REQUIRED",
            message: "Escribe " + confirmation + " para confirmar el reinicio general." });
    }
    try {
        const data = await resetDemoLabData(clientId, scope);
        const messages = {
            merchant_operational: "Borrado del historial operativo del comercio confirmado.",
            registered_test_users: "Reinicio de los clientes de prueba registrados procesado.",
            dedicated_test_merchant: "Datos operativos del comercio de pruebas eliminados. Configuración y acceso conservados.",
        };
        return res.status(200).json({ success: true, code: "DEMO_LAB_RESET", data, message: messages[data.scope],
            requestId: req.requestId, source: "perfect-flow" });
    } catch (error) {
        const status = error.status || 500;
        return res.status(status).json({ success: false, code: error.code || "DEMO_RESET_FAILED",
            message: status === 500 ? "PerfectFlow no pudo confirmar el reinicio general." : error.message,
            requestId: req.requestId, source: "perfect-flow" });
    }
};
