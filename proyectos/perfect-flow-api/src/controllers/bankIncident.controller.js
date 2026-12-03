import { readBankIncidents, attendBankIncident } from "../services/processEvent.service.js";

/** Consulta las notificaciones técnicas del comercio autenticado. */
export const listBankIncidents = async (req, res) => {
    try {
        const data = await readBankIncidents(req.backofficeClientId, req.query);
        const response = { success: true, code: "BANK_INCIDENTS", message: "Incidentes bancarios del comercio.", data,
            requestId: req.requestId, source: "perfect-flow" };
        res.locals.processResult = response;
        return res.status(200).json(response);
    } catch (error) {
        console.error("BANK_INCIDENTS_READ_ERROR", { requestId: req.requestId, code: error.code || error.name });
        return res.status(500).json({ success: false, code: "BANK_INCIDENTS_READ_ERROR", message: "No fue posible consultar los incidentes.", requestId: req.requestId });
    }
};

/** Marcar un incidente como atendido no cambia pagos, cuentas ni conciliaciones. */
export const markBankIncident = async (req, res) => {
    try {
        const data = await attendBankIncident(req.backofficeClientId, req.params.eventId,
            req.params.action, String(req.body?.operatorId || ""));
        const response = { success: true, code: "BANK_INCIDENT_UPDATED", message: "Atención administrativa registrada.", data,
            requestId: req.requestId, source: "perfect-flow" };
        res.locals.processResult = response;
        return res.status(200).json(response);
    } catch (error) {
        const status = Number.isInteger(error.status) && error.status >= 400 && error.status <= 499 ? error.status : 500;
        if (status === 500) console.error("BANK_INCIDENT_UPDATE_ERROR", { requestId: req.requestId, code: error.code || error.name });
        const response = { success: false, code: status === 500 ? "BANK_INCIDENT_UPDATE_ERROR" : error.code,
            message: status === 500 ? "No fue posible actualizar el incidente." : error.message, requestId: req.requestId };
        res.locals.processResult = response;
        return res.status(status).json(response);
    }
};
