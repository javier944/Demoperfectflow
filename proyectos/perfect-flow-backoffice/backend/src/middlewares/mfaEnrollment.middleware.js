const attempts = new Map();
/** Limita a diez solicitudes de vinculación por usuario cada quince minutos en este proceso.
 * Se ejecuta antes de bcrypt. En varias réplicas debe sustituirse por un contador compartido.
 */
export const limitMfaSetup = (req, res, next) => {
    try {
        const now = Date.now();
        for (const [key, entry] of attempts) {
            if (entry.until <= now) {
                attempts.delete(key);
            }
        }
        const key = req.user.id;
        if (!attempts.has(key) && attempts.size >= 10000) {
            return res.status(503).json({
                success: false,
                code: "MFA_BUSY",
                message: "Intenta más tarde.",
                data: null,
                requestId: req.requestId
            });
        }
        const entry = attempts.get(key) || {
            count: 0,
            until: now + 15 * 60_000
        };
        if (entry.count >= 10) {
            return res.status(429).json({
                success: false,
                code: "MFA_RATE_LIMITED",
                message: "Espera quince minutos antes de volver a vincular.",
                data: null,
                requestId: req.requestId
            });
        }
        entry.count += 1;
        attempts.set(key, entry);
        next();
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
