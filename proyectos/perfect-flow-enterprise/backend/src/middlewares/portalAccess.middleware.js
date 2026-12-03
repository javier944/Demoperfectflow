// Límite básico de peticiones públicas (en producción usar Redis / gateway compartido).
const attempts = new Map();
/**
 * Aplica los límites existentes a las solicitudes de acceso.
 */
export const limitAccess = (req, res, next) => {
    try {
        const now = Date.now();
        const key = req.ip || "unknown";
        const previous = attempts.get(key);
        const entry = previous && previous.expires > now ? previous : {
            count: 0,
            expires: now + 15 * 60 * 1000
        };
        entry.count += 1;
        attempts.set(key, entry);
        if (attempts.size > 10000) {
            for (const [address, item] of attempts) {
                if (item.expires < now) {
                    attempts.delete(address);
                }
            }
        }
        if (entry.count > 15) {
            res.set("Retry-After", String(Math.max(1, Math.ceil((entry.expires - now) / 1000))));
            return res.status(429).json({
                success: false,
                code: "RATE_LIMITED",
                message: "Intenta de nuevo más tarde."
            });
        }
        return next();
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        let status = 500;
        let code = "INTERNAL_ERROR";
        let message = "No fue posible completar la operación.";
        const controlled = Number.isInteger(error?.status) &&
            error.status >= 400 &&
            error.status <= 599 &&
            typeof error.code === "string";
        if (controlled) {
            status = error.status;
            code = error.code;
            message = error.message;
        } else if (["ValidationError", "CastError"].includes(error?.name)) {
            status = 400;
            code = "INVALID_INPUT";
            message = "Hay datos inválidos en la solicitud.";
        } else if (error?.code === 11000) {
            status = 409;
            code = "DUPLICATE_RESOURCE";
            message = "El registro entra en conflicto con uno existente.";
        } else {
            console.error(
                "HTTP_OPERATION_FAILED",
                {
                    requestId: req.requestId,
                    name: error?.name,
                    code: error?.code
                },
            );
        }
        const response = {
            success: false,
            code,
            message,
            data: null,
            requestId: req.requestId
        };
        if (controlled && error.upstreamRequestId) {
            response.upstreamRequestId = error.upstreamRequestId;
        }
        if (controlled && error.details !== undefined) {
            response.details = error.details;
        }
        return res.status(status).json(response);
    }
};
