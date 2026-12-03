/**
 * Restringe reportes detallados por rol antes de ejecutar cualquier consulta.
 * @param {import("express").Request} req Solicitud y rol autenticado cuando corresponde.
 * @param {import("express").Response} res Respuesta uniforme de la API.
 * @param {import("express").NextFunction} [next] Continúa únicamente si el rol permite consultar.
 */
export const authorizeReport = (req, res, next) => {
    try {
        const reportName = req.params.name || req.path.split("/").filter(Boolean).at(-1);
        if (req.user.role === "marketing") {
            return res.status(403).json({
                success: false,
                code: "REPORT_FORBIDDEN",
                message: "Este rol solo puede consultar estadísticas agregadas.",
                data: null,
                requestId: req.requestId
            });
        }
        if (req.user.role === "user" && !["clients", "deposits", "withdrawals"].includes(reportName)) {
            return res.status(403).json({
                success: false,
                code: "REPORT_FORBIDDEN",
                message: "No tienes permiso para ese reporte.",
                data: null,
                requestId: req.requestId
            });
        }
        if (req.user.role === "systems" &&
            !["clients", "deposits", "validations", "withdrawals"].includes(reportName)) {
            return res.status(403).json({
                success: false,
                code: "REPORT_FORBIDDEN",
                message: "Este rol no tiene acceso a datos financieros sensibles.",
                data: null,
                requestId: req.requestId
            });
        }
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
