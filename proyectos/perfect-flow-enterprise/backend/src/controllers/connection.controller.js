import { callPerfectFlow } from "../services/perfectFlow.service.js";

/** Comprueba con las credenciales que cargó este servidor su enlace real a PerfectFlow. Solo lectura. */
export async function checkApiBridge(req, res, next) {
    try {
        const result = await callPerfectFlow("/connection", { clientId: typeof req.query.clientId === "string" ? req.query.clientId : undefined });
        if (result.code !== "BRIDGE_CONNECTED" || result.data?.scope !== "infrastructure") {
            return res.status(502).json({
                success: false,
                code: "WRONG_BRIDGE_SCOPE",
                message: "La clave no corresponde al alcance de este servicio.",
                data: null,
                requestId: req.requestId
            });
        }
        return res.status(200).json({
            success: true,
            code: "BRIDGE_CONFIRMED",
            message: "Conexión autenticada comprobada.",
            data: null,
            requestId: req.requestId
        });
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
}
