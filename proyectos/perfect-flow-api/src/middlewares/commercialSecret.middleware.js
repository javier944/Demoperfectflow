import { createHash, timingSafeEqual } from "node:crypto";

/** Comprueba el secreto comercial antes de permitir una consulta o sincronización de facturación. */
export const requireCommercialSecret = (req, res, next) => {
    const configured = process.env.PERFECT_FLOW_COMMERCIAL_BILLING_SECRET || "";
    if (configured.length < 32) {
        const response = {
            success: false,
            code: "BILLING_CHANNEL_DISABLED",
            message: "El canal de facturación comercial no está configurado.",
            requestId: req.requestId,
            source: "perfect-flow",
        };
        if (res.locals) res.locals.processResult = response;
        return res.status(503).json(response);
    }
    const supplied = req.get("X-Enterprise-Billing-Secret") || "";
    const configuredHash = createHash("sha256").update(configured).digest();
    const suppliedHash = createHash("sha256").update(supplied).digest();
    if (!supplied || !timingSafeEqual(configuredHash, suppliedHash)) {
        const response = {
            success: false,
            code: "BILLING_CHANNEL_DENIED",
            message: "Canal comercial no autorizado.",
            requestId: req.requestId,
            source: "perfect-flow",
        };
        if (res.locals) res.locals.processResult = response;
        return res.status(401).json(response);
    }
    next();
};
