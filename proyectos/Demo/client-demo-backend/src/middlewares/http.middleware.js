/**
 * Aplica las cabeceras de seguridad antes de servir respuestas.
 * @param {import("express").Request} req Solicitud recibida.
 * @param {import("express").Response} res Respuesta del servicio.
 */
export const securityHeaders = (req, res, next) => {
    res.setHeader("X-Content-Type-Options", "nosniff");
    res.setHeader("Referrer-Policy", "no-referrer");
    res.setHeader("X-Frame-Options", "DENY");
    next();
};
