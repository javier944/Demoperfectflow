/** Controlador interno (Enterprise) para consultar y actualizar la política comercial por comercio. */
import { readMerchantProductPolicy, saveMerchantProductPolicy } from "../services/merchantProductPolicy.service.js";
import { readSessionCompositionOverview } from "../services/sessionCatalog.service.js";
import { getPldPolicy, withdrawalPldEnabled } from "../services/withdrawalPld.service.js";

/** Consulta la política comercial vigente y la composición de sesiones del comercio. */
export const getMerchantProducts = async (req, res) => {
    try {
        const clientId = String(req.query?.clientId || "").trim();
        const policy = await readMerchantProductPolicy(clientId);
        const composition = await readSessionCompositionOverview(clientId);
        const pldRisk = await getPldPolicy(clientId);
        const pldRiskEnabled = withdrawalPldEnabled() && pldRisk?.pldEnabled === true;
        const payload = {
            success: true,
            code: "OK",
            data: { policy, pldRiskEnabled, ...composition },
            message: "Política comercial consultada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = { success: true, code: "OK", version: policy.version };
        }
        return res.status(200).json(payload);
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("MERCHANT_PRODUCT_POLICY_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        const payload = {
            success: false,
            code: controlled ? error.code : "MERCHANT_PRODUCT_POLICY_ERROR",
            message: controlled ? error.message : "No fue posible procesar la política comercial del comercio.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = payload;
        }
        return res.status(controlled ? error.status : 500).json(payload);
    }
};

/** Guarda la política comercial, modalidad de cobro y composición KYC del comercio. */
export const putMerchantProducts = async (req, res) => {
    try {
        const clientId = String(req.body?.clientId || req.query?.clientId || "").trim();
        const actor = req.body?.actor || null;
        const saved = await saveMerchantProductPolicy(clientId, req.body, actor, { requestId: req.requestId });
        const composition = await readSessionCompositionOverview(clientId);
        const pldRisk = await getPldPolicy(clientId);
        const pldRiskEnabled = withdrawalPldEnabled() && pldRisk?.pldEnabled === true;
        const payload = {
            success: true,
            code: "MERCHANT_PRODUCT_POLICY_UPDATED",
            data: { policy: saved, pldRiskEnabled, ...composition },
            message: "Política comercial guardada correctamente.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = { success: true, code: payload.code, version: saved.version };
        }
        return res.status(200).json(payload);
    } catch (error) {
        const controlled =
            Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error?.code === "string";
        if (!controlled) {
            console.error("MERCHANT_PRODUCT_POLICY_ERROR", { requestId: req.requestId, type: error?.name || "Error" });
        }
        const payload = {
            success: false,
            code: controlled ? error.code : "MERCHANT_PRODUCT_POLICY_ERROR",
            message: controlled ? error.message : "No fue posible procesar la política comercial del comercio.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = payload;
        }
        return res.status(controlled ? error.status : 500).json(payload);
    }
};
