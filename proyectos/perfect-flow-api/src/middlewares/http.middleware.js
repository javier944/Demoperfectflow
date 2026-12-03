/**
 * Aplica las cabeceras de seguridad antes de servir respuestas.
 * @param {import("express").Request} req Solicitud recibida.
 * @param {import("express").Response} res Respuesta del servicio.
  */
export const securityHeaders = (req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    // Los portales sólo cargan scripts, estilos y consultas del mismo origen.
    res.setHeader("Content-Security-Policy", "default-src 'self'; script-src 'self'; style-src 'self'; img-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'self'; frame-ancestors 'none'");
    next();
};
/** Limita la presentación de páginas de sesión a los sitios configurados por el operador. */
export const allowSessionFraming = (req, res, next) => {
    const setting = [process.env.PERFECT_FLOW_PORTAL_EMBED_ORIGINS,
        process.env.PERFECT_FLOW_DEPLOYMENT_CLIENT_ID === "1" ? process.env.DEMO_PORTAL_EMBED_ORIGIN : ""].filter(Boolean).join(",");
    const origins = new Set();
    for (const item of (setting || "").split(",")) {
        const value = item.trim();
        if (!value) continue;
        try {
            const url = new URL(value);
            const local = ["localhost", "127.0.0.1", "[::1]"].includes(url.hostname);
            const schemeAllowed = url.protocol === "https:" || url.protocol === "http:" && local;
            if (schemeAllowed && !url.hostname.includes("*") && value === url.origin) origins.add(url.origin);
        } catch {
            // Un valor mal formado no recibe permiso para enmarcar una sesión.
        }
    }
    if (origins.size) {
        const policy = res.getHeader("Content-Security-Policy");
        res.setHeader("Content-Security-Policy", policy.replace("frame-ancestors 'none'", "frame-ancestors " + Array.from(origins).join(" ")));
        res.removeHeader("X-Frame-Options");
    }
    next();
};
/** La captura biometrica se presenta solo dentro del portal de retiro. */
export const allowWithdrawalCapture = (req, res, next) => {
    const policy = res.getHeader("Content-Security-Policy");
    res.setHeader("Content-Security-Policy", policy + "; frame-src https://validacionidentidad.com https://kyc.verificamex.com");
    res.setHeader("Permissions-Policy", 'camera=(self "https://validacionidentidad.com" "https://kyc.verificamex.com"), microphone=(self "https://validacionidentidad.com" "https://kyc.verificamex.com")');
    next();
};
/**
 * Rechaza cuerpos con un tipo distinto de JSON antes de entrar al controlador.
 * @param {import("express").Request} req Solicitud recibida.
 * @param {import("express").Response} res Respuesta del servicio.
  */
export const requireJsonBody = (req, res, next) => {
    const hasBody = Number(req.get("Content-Length")) > 0 || Boolean(req.get("Transfer-Encoding"));
    if (hasBody && !req.is("application/json")) {
        const response = {
            code: "UNSUPPORTED_MEDIA_TYPE",
            message: "El cuerpo de la solicitud debe usar Content-Type: application/json.",
            success: false,
            requestId: req.requestId,
            source: "perfect-flow"
        };
        if (res.locals) {
            res.locals.processResult = response;
        }
        return res.status(415).json(response);
    }
    next();
};
