/** Tramita el alta del operador con rol superadmin en el Backoffice de destino. */
import { callCompanyBackoffice } from "../services/backofficeProvisioning.service.js";
import { recordAudit } from "../services/audit.service.js";

/** Consulta al Backoffice real, no a una copia de su base desde Enterprise. */
export const getBackofficeSuperadmin = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        const result = await callCompanyBackoffice({
            clientId,
            operator: req.user.username
        });
        return res.status(200).json({
            success: true,
            code: "SUPERADMIN_STATUS",
            message: "Estado del superadmin.",
            data: result.data,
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
};
/** Crea una sola cuenta de máxima administración para el Backoffice del cliente. */
export const createBackofficeSuperadmin = async (req, res, next) => {
    try {
        const clientId = String(req.params.clientId ?? "").trim();
        const username = String(req.body?.username ?? "").trim().toLowerCase();
        const password = req.body?.password;
        if (!/^[a-z0-9._-]{3,60}$/.test(username)) {
            return res.status(400).json({
                success: false,
                code: "INVALID_USERNAME",
                message: "Usuario de 3 a 60 caracteres válido.",
                data: null,
                requestId: req.requestId
            });
        }
        if (typeof password !== "string" || password.length < 14 || password.length > 128) {
            return res.status(400).json({
                success: false,
                code: "INVALID_PASSWORD",
                message: "La contraseña debe tener entre 14 y 128 caracteres.",
                data: null,
                requestId: req.requestId
            });
        }
        const result = await callCompanyBackoffice({
            clientId,
            method: "POST",
            body: {
                username,
                password
            },
            operator: req.user.username
        });
        await recordAudit({
            req,
            action: "backoffice_superadmin_created",
            target: clientId,
            details: {
                username
            }
        });
        return res.status(201).json({
            success: true,
            code: "SUPERADMIN_CREATED",
            message: "Superadmin creado en el Backoffice del comercio.",
            data: result.data,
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
};
