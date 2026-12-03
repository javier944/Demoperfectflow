/**
 * Reserva las decisiones operativas al Backoffice del comercio.
 * Enterprise conserva la lectura de reportes, pero su credencial de infraestructura no decide.
  */
export const requireMerchantAction = (req, res, next) => {
    if (req.backofficeAuthScope !== "merchant" || !req.backofficeClientId) {
        const response = {
            success: false,
            code: "MERCHANT_BACKOFFICE_ONLY",
            message: "Esta acción corresponde exclusivamente al Backoffice del comercio. Enterprise puede consultar su reporte.",
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(403).json(response);
    }
    next();
};
