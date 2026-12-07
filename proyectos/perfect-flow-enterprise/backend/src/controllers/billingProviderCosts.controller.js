import { getProviderCostReport, saveProviderRate, applyProviderReferences } from "../services/billingProviderCosts.service.js";

/** Consulta estrictamente administrativa; no se incluye en los reportes comerciales del cliente. */
export const getBillingProviderCosts = async (req, res) => {
    try {
        return res.json({ success: true, data: await getProviderCostReport(req.query) });
    } catch (error) {
        const allowed = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599;
        if (!allowed) console.error("PROVIDER_COST_REPORT_FAILED", { requestId: req.requestId, code: error.code });
        return res.status(allowed ? error.status : 503).json({
            success: false, code: allowed ? error.code : "PROVIDER_COST_REPORT_UNAVAILABLE",
            message: allowed ? error.message : "No fue posible consultar costos internos.", data: null, requestId: req.requestId
        });
    }
};

export const updateBillingProviderRate = async (req, res) => {
    try {
        const data = await saveProviderRate(req.body, req.user.username);
        return res.json({ success: true, data });
    } catch (error) {
        const allowed = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599;
        if (!allowed) console.error("PROVIDER_COST_RATE_FAILED", { requestId: req.requestId, code: error.code });
        return res.status(allowed ? error.status : 503).json({
            success: false, code: allowed ? error.code : "PROVIDER_COST_RATE_UNAVAILABLE",
            message: allowed ? error.message : "No fue posible guardar la tarifa interna.", data: null, requestId: req.requestId
        });
    }
};


/** Operación administrativa explícita: completa sólo tarifas nunca configuradas. */
export const applyBillingProviderReferences = async (req, res) => {
    try {
        const data = await applyProviderReferences(req.body, req.user.username);
        return res.json({ success: true, data });
    } catch (error) {
        const allowed = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599;
        if (!allowed) console.error("PROVIDER_REFERENCE_RATES_FAILED", { requestId: req.requestId, code: error.code });
        return res.status(allowed ? error.status : 503).json({
            success: false, code: allowed ? error.code : "PROVIDER_COST_RATE_UNAVAILABLE",
            message: allowed ? error.message : "No fue posible aplicar las referencias.", data: null, requestId: req.requestId
        });
    }
};
