/** Controlador Enterprise para consultar y actualizar la contratación de servicios y sesiones por comercio. */
import { callPerfectFlow } from "../services/perfectFlow.service.js";
import { recordAudit } from "../services/audit.service.js";

const CLIENT_ID_PATTERN = /^[A-Za-z0-9._:-]{1,128}$/;

/** Consulta la contratación comercial, sesiones y composición KYC de un comercio. */
export const getMerchantProducts = async (req, res) => {
    try {
        const rawClientId = req.query?.clientId;
        if (typeof rawClientId !== "string" || !CLIENT_ID_PATTERN.test(rawClientId.trim())) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT_ID",
                message: "Selecciona un comercio válido.",
                requestId: req.requestId
            });
        }
        const clientId = rawClientId.trim();
        const result = await callPerfectFlow("/merchant-products?clientId=" + encodeURIComponent(clientId), { clientId });
        return res.status(200).json({
            success: true,
            code: result.code || "OK",
            data: result.data,
            message: result.message || "Contratación comercial consultada correctamente.",
            requestId: req.requestId,
            upstreamRequestId: result.requestId
        });
    } catch (error) {
        console.error("MERCHANT_PRODUCTS_ERROR", { requestId: req.requestId, code: error?.code });
        const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
        return res.status(status).json({
            success: false,
            code: error?.code || "MERCHANT_PRODUCTS_UNAVAILABLE",
            message: error?.code ? error.message : "No fue posible consultar la contratación comercial del comercio.",
            requestId: req.requestId,
            upstreamRequestId: error?.upstreamRequestId
        });
    }
};

/** Guarda la política comercial de servicios, sesiones y composición KYC (solo administrador). */
export const saveMerchantProducts = async (req, res) => {
    try {
        if (req.user?.role !== "admin") {
            return res.status(403).json({
                success: false,
                code: "ROLE_FORBIDDEN",
                message: "Sólo un administrador puede modificar contratación y sesiones.",
                requestId: req.requestId
            });
        }
        const clientId = String(req.query?.clientId || req.body?.clientId || "").trim();
        if (!CLIENT_ID_PATTERN.test(clientId)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_CLIENT_ID",
                message: "Selecciona un comercio válido.",
                requestId: req.requestId
            });
        }
        const {
            expectedVersion,
            changeId,
            reason,
            services,
            sessions,
            sessionBillingModes,
            sessionCompositions
        } = req.body || {};
        const result = await callPerfectFlow("/merchant-products?clientId=" + encodeURIComponent(clientId), {
            clientId,
            method: "PUT",
            body: {
                clientId,
                expectedVersion,
                changeId,
                reason,
                services,
                sessions,
                ...(sessionBillingModes !== undefined ? { sessionBillingModes } : {}),
                ...(sessionCompositions !== undefined ? { sessionCompositions } : {}),
                actor: {
                    userId: String(req.user.id || req.user.username || "admin"),
                    username: String(req.user.username || "admin"),
                    role: req.user.role
                }
            }
        });
        try {
            await recordAudit({
                req,
                action: "merchant_products_updated",
                target: clientId,
                details: { version: result.data?.policy?.version ?? null }
            });
        } catch {
            // Conserva la actualización confirmada por la API.
        }
        return res.status(200).json({
            success: true,
            code: result.code || "MERCHANT_PRODUCT_POLICY_UPDATED",
            data: result.data,
            message: result.message || "Contratación y sesiones guardadas correctamente.",
            requestId: req.requestId,
            upstreamRequestId: result.requestId
        });
    } catch (error) {
        console.error("MERCHANT_PRODUCTS_ERROR", { requestId: req.requestId, code: error?.code });
        const status = Number.isInteger(error?.status) && error.status >= 400 && error.status <= 599 ? error.status : 502;
        return res.status(status).json({
            success: false,
            code: error?.code || "MERCHANT_PRODUCTS_UNAVAILABLE",
            message: error?.code ? error.message : "No fue posible consultar la contratación comercial del comercio.",
            requestId: req.requestId,
            upstreamRequestId: error?.upstreamRequestId
        });
    }
};
