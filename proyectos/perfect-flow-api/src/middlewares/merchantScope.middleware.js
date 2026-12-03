/**
 * Convierte el valor a texto con la normalización utilizada por el módulo.
  */

/** Comprueba que la solicitud del Backoffice individual corresponde al comercio autenticado. */
export const enforceMerchantScope = (req, res, next) => {
    if (req.backofficeAuthScope === "infrastructure") {
        return next();
    }
    const own = req.backofficeClientId;
    const requested = [req.body?.clientId, req.query?.clientId].filter(value => value !== undefined).map(value => String(value ?? "").trim());
    if (!own || !requested.length || requested.some(value => value !== own)) {
        const response = {
            code: "CLIENT_SCOPE_FORBIDDEN",
            message: "Este Backoffice solo puede consultar su propio comercio.",
            success: false,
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
