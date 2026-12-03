/**
 * Middleware rateLimit.js.
 * Comprueba las condiciones de acceso o entrada antes de ejecutar el controlador.
  */

// Límite por proceso. En despliegues con varias réplicas, añadir un límite
// compartido en el gateway; este mapa no sustituye Redis ni un API gateway.

/**
 * Limita solicitudes según la clave, ventana y cantidad configuradas.
  */
export const rateLimit = ({
    limit = 120,
    windowMs = 60_000
} = {}) => {
    const buckets = new Map();
    return (req, res, next) => {
        const now = Date.now();
        const key = req.ip || req.socket.remoteAddress || "unknown";
        for (const [id, bucket] of buckets) {
            if (bucket.expiresAt <= now) {
                buckets.delete(id);
            }
        }
        if (buckets.size >= 10_000 && !buckets.has(key)) {
            const response = {
                success: false,
                code: "SERVICE_BUSY",
                message: "El servicio está ocupado. Intenta nuevamente más tarde.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(503).json(response);
        }
        const bucket = buckets.get(key) || {
            count: 0,
            expiresAt: now + windowMs
        };
        bucket.count += 1;
        buckets.set(key, bucket);
        if (bucket.count > limit) {
            res.setHeader("Retry-After", Math.ceil((bucket.expiresAt - now) / 1000));
            const response = {
                success: false,
                code: "RATE_LIMIT_EXCEEDED",
                message: "Se alcanzó el límite de solicitudes. Intenta nuevamente más tarde.",
                requestId: req.requestId,
                source: "perfect-flow"
            };
            if (res.locals) {
                res.locals.processResult = response;
            }
            return res.status(429).json(response);
        }
        next();
    };
};
