import { callPerfectFlow } from "../services/perfectFlow.service.js";

/** Consulta la bandeja informativa del comercio autenticado. */
export const getBankIncidents = async (req, res) => {
    try {
        const query = new URLSearchParams();
        if (typeof req.query.state === "string" && ["unread", "pending", "attended", "all"].includes(req.query.state))
            query.set("state", req.query.state);
        if (typeof req.query.page === "string" && /^\d{1,4}$/.test(req.query.page))
            query.set("page", req.query.page);
        query.set("clientId", String(process.env.BACKOFFICE_CLIENT_ID || "").trim());
        const result = await callPerfectFlow(`/monitor/bank-incidents?${query}`);
        return res.status(200).json({ success: true, code: "BANK_INCIDENTS", message: "Incidentes bancarios.",
            data: result.data, requestId: req.requestId });
    } catch (error) {
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 502;
        return res.status(status).json({ success: false, code: error.code || "BANK_INCIDENTS_UNAVAILABLE",
            message: status >= 500 ? "No fue posible consultar las notificaciones bancarias." : error.message,
            requestId: req.requestId });
    }
};

/** Reconocer un incidente no modifica la CLABE, el retiro ni su conciliación. */
export const updateBankIncident = async (req, res) => {
    try {
        if (!["acknowledge", "attend"].includes(req.params.action))
            return res.status(400).json({ success: false, code: "INVALID_INCIDENT_ACTION", message: "Acción no permitida." });
        const result = await callPerfectFlow(
            `/monitor/bank-incidents/${encodeURIComponent(req.params.eventId)}/${req.params.action}`,
            {
                method: "PATCH",
                body: {
                    clientId: String(process.env.BACKOFFICE_CLIENT_ID || "").trim(),
                    operatorId: String(req.user.id),
                    operator: req.user.username
                }
            }
        );
        return res.status(200).json({ success: true, code: "BANK_INCIDENT_UPDATED", message: "Atención registrada.",
            data: result.data, requestId: req.requestId });
    } catch (error) {
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status < 600 ? error.status : 502;
        return res.status(status).json({ success: false, code: error.code || "BANK_INCIDENT_UPDATE_FAILED",
            message: status >= 500 ? "No fue posible registrar la atención." : error.message,
            requestId: req.requestId });
    }
};
