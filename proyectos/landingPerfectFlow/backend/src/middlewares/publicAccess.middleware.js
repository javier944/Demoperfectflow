import { createHash, timingSafeEqual } from "node:crypto";

/** Comprueba la credencial administrativa antes de consultar solicitudes comerciales. */
export const requireAdmin = (req, res, next) => {
    try {
        const expected = process.env.LEADS_ADMIN_TOKEN || "";
        if (expected.length < 32) {
            return res.status(503).json({
                success: false,
                code: "ADMIN_NOT_CONFIGURED",
                message: "El acceso administrativo no está configurado.",
                requestId: res.locals.requestId,
                source: "perfect-flow-landing"
            });
        }
        const actual = req.get("Authorization") || "";
        const receivedHash = createHash("sha256").update(actual).digest();
        const expectedHash = createHash("sha256").update(`Bearer ${expected}`).digest();
        if (!timingSafeEqual(receivedHash, expectedHash)) {
            return res.status(401).json({
                success: false,
                code: "UNAUTHORIZED",
                message: "Se requiere una credencial administrativa válida.",
                requestId: res.locals.requestId,
                source: "perfect-flow-landing"
            });
        }
        return next();
    } catch (error) {
        console.error("LANDING_ADMIN_CHECK_FAILED", {
            requestId: res.locals.requestId,
            name: error.name
        });
        return res.status(500).json({
            success: false,
            code: "INTERNAL_ERROR",
            message: "No fue posible comprobar el acceso administrativo.",
            requestId: res.locals.requestId,
            source: "perfect-flow-landing"
        });
    }
};

/** Limita la frecuencia por dirección y conserva el encabezado Retry-After. */
export const rateLimit = ({
    maximum = 20,
    windowMs = 600_000
} = {}) => {
    const visits = new Map();
    return (req, res, next) => {
        const now = Date.now();
        for (const [key, item] of visits) {
            if (item.until <= now) visits.delete(key);
        }
        const key = req.ip || "unknown";
        if (!visits.has(key)) {
            if (visits.size >= 10_000) {
                return res.status(503).json({
                    success: false,
                    code: "TEMPORARILY_UNAVAILABLE",
                    message: "Intenta de nuevo más tarde.",
                    requestId: res.locals.requestId,
                    source: "perfect-flow-landing"
                });
            }
            visits.set(key, {
                count: 0,
                until: now + windowMs
            });
        }
        const item = visits.get(key);
        item.count += 1;
        if (item.count > maximum) {
            res.set("Retry-After", String(Math.ceil((item.until - now) / 1000)));
            return res.status(429).json({
                success: false,
                code: "RATE_LIMITED",
                message: "Se alcanzó el límite de solicitudes. Intenta más tarde.",
                requestId: res.locals.requestId,
                source: "perfect-flow-landing"
            });
        }
        return next();
    };
};
