import { createClosing, listClosings } from "../services/commercialBilling.service.js";
import { getAccountStatement, markClosingPaid } from "../services/commercialLedger.service.js";
import { recoverClosingAudit } from "../services/billingAuditRecovery.service.js";
/** Lista cierres del comercio indicado después de la autorización de la ruta. */
export const getBillingClosings = async (req, res, next) => {
    try {
        const data = await listClosings(req.params.clientId);
        return res.json({
            success: true,
            data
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
/** Crea un cierre mensual. Un reintento devuelve el mismo identificador sin reservar eventos otra vez. */
export const closeBillingMonth = async (req, res, next) => {
    try {
        const data = await createClosing({
            clientId: req.params.clientId,
            month: req.body?.month,
            startDate: req.body?.startDate,
            endDate: req.body?.endDate,
            operator: req.user.username,
            requestId: req.requestId
        });
        // El resultado comercial ya está guardado. Una caída del log no convierte el pago en fallo.
        data.auditStatus = await recoverClosingAudit(data);
        return res.status(data.alreadyRegistered ? 200 : 201).json({
            success: true,
            data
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
/** Devuelve totales y cierres, sin la capa anterior de documentos comerciales. */
export const getBillingAccount = async (req, res, next) => {
    try {
        const data = await getAccountStatement(req.params.clientId);
        return res.json({
            success: true,
            data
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
/** Registra la confirmación del pago total. No puede modificar otros comercios ni el importe cerrado. */
export const payBillingClosing = async (req, res, next) => {
    try {
        const data = await markClosingPaid({
            clientId: req.params.clientId,
            closingId: req.params.closingId,
            reference: req.body?.reference,
            operator: req.user.username,
            requestId: req.requestId
        });
        // El resultado comercial ya está guardado. Una caída del log no convierte el pago en fallo.
        data.auditStatus = await recoverClosingAudit(data);
        return res.json({
            success: true,
            data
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

/** Mantiene las rutas retiradas para que una integración antigua reciba JSON y no registre pagos duplicados. */
export const rejectLegacyCommercialOperation = (req, res, next) => {
    try {
        return res.status(410).json({
            success: false,
            code: "COMMERCIAL_FLOW_SIMPLIFIED",
            message: "Utiliza el cierre mensual y POST /api/companies/:clientId/billing-closings/:closingId/paid. No se emiten documentos adicionales.",
            data: null,
            requestId: req.requestId
        });
    } catch (error) {
        if (res.headersSent) {
            return next(error);
        }
        console.error(
            "RETIRED_COMMERCIAL_ROUTE_FAILED",
            {
                requestId: req.requestId,
                name: error?.name
            },
        );
        return res.status(500).json({
            success: false,
            code: "INTERNAL_ERROR",
            message: "No fue posible completar la operación.",
            data: null,
            requestId: req.requestId
        });
    }
};
