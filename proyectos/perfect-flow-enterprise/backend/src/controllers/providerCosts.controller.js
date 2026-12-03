import { readProviderCosts, saveProviderCost } from "../services/providerCosts.service.js";

const respondError = (req, res, error) => {
    const controlled = Number.isInteger(error.status) && error.status >= 400 && error.status <= 599
        && typeof error.code === "string";
    if (!controlled) console.error("PROVIDER_COSTS_ERROR", { requestId: req.requestId, name: error.name, code: error.code });
    return res.status(controlled ? error.status : 500).json({
        success: false, code: controlled ? error.code : "PROVIDER_COSTS_ERROR",
        message: controlled ? error.message : "No fue posible consultar o guardar el costo del proveedor.",
        data: null, requestId: req.requestId
    });
};

export const getProviderCosts = async (req, res) => {
    try {
        if (!["admin", "auditor"].includes(req.user?.role)) {
            return res.status(403).json({ success: false, code: "ROLE_FORBIDDEN", message: "Sin permiso para consultar costos.", requestId: req.requestId });
        }
        const data = await readProviderCosts(req.query);
        return res.status(200).json({ success: true, code: "PROVIDER_COSTS", data, requestId: req.requestId });
    } catch (error) { return respondError(req, res, error); }
};

export const saveProviderCostRate = async (req, res) => {
    try {
        const data = await saveProviderCost(req.body, req.user);
        return res.status(200).json({ success: true, code: "PROVIDER_COST_RATE_SAVED", data, requestId: req.requestId });
    } catch (error) { return respondError(req, res, error); }
};
