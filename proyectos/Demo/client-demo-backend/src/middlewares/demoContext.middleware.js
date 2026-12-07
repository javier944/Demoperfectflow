import { createHash } from "node:crypto";
import { defaultScenarioId, isCustomScenarioId, selectDemoScenario } from "../config/demoScenarios.js";

/**
 * Identifica la combinación API/comercio/usuario efectiva del backend.
 * Devuelve una referencia pública de aislamiento; nunca una credencial ni autorización.
 * La clave API no participa: rotarla no cambia al propietario de una sesión.
 */
export const demoSessionContext = (scenario, includeScenario = true) => {
    const previousUser = (process.env.DEMO_WEBSITE_USERNAME_ID || process.env.DEMO_WEB_SITE_ID)?.trim();
    const selected = scenario || (!previousUser ? selectDemoScenario() : null);
    const values = [process.env.PERFECT_FLOW_API_URL?.trim().replace(/\/+$/, ""), process.env.PERFECT_FLOW_CLIENT_ID?.trim(), selected?.websiteUsernameId || previousUser || "new-real-profile"];
    if (values.some(value => !value)) return null;
    if (selected && includeScenario) values.push(selected.id);
    return createHash("sha256").update(JSON.stringify(values)).digest("hex");
};

/**
 * Detiene una petición del navegador anterior al cambio de cliente antes de enviarla a Perfect Flow.
 * Las solicitudes sin este header conservan su contrato; la API mantiene sus controles de acceso.
 */
export const requireCurrentDemoContext = (req, res, next) => {
    const id = req.get("X-Demo-Scenario");
    if (id) {
        req.demoScenario = selectDemoScenario(id);
        if (!req.demoScenario || (req.demoScenario.custom && req.demoScenario.operatorId !== req.demoPortalOperatorId)) {
            res.setHeader("Cache-Control", "no-store");
            if (isCustomScenarioId(id)) {
                return res.status(409).json({ success: false, code: "DEMO_SCENARIO_EXPIRED", message: "La captura del laboratorio expiró. Vuelve a guardar los datos." });
            }
            return res.status(400).json({ success: false, code: "DEMO_SCENARIO_INVALID", message: "Elige un escenario disponible del laboratorio." });
        }
    } else if (!process.env.DEMO_WEBSITE_USERNAME_ID && !process.env.DEMO_WEB_SITE_ID) {
        req.demoScenario = selectDemoScenario(defaultScenarioId);
    }
    const expected = req.get("X-Demo-Context");
    const readsConfig = req.method === "GET" && req.path === "/demo/config";
    const requiresContext = req.demoScenario?.custom && !readsConfig;
    if ((expected || requiresContext) && (!expected || expected !== demoSessionContext(req.demoScenario))) {
        res.setHeader("Cache-Control", "no-store");
        let response = {
            success: false,
            code: "DEMO_CONTEXT_CHANGED",
            message: "El escenario o su conexión cambiaron. Selecciona el escenario de nuevo para continuar."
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
        return res.status(409).json(response);
    }
    return next();
};
