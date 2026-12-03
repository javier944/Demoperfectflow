import { callPerfectFlow } from "../services/perfectFlow.service.js";

/** El rol, ID y comercio se obtienen del usuario autenticado; nunca del formulario Demo. */
export const previewMonitorDeletion = async (req, res) => {
    try {
        const clientId = String(process.env.BACKOFFICE_CLIENT_ID || "");
        if (req.body?.clientId !== clientId) return res.status(403).json({ success: false, code: "TENANT_MISMATCH", message: "Esta sesión de Backoffice no pertenece al comercio del Demo." });
        const result = await callPerfectFlow("/monitor/events/delete-preview", { method: "POST", body: {
            clientId, websiteUsernameId: req.body.websiteUsernameId, startDate: req.body.startDate, endDate: req.body.endDate, reason: req.body.reason,
            operator: req.user.username, operatorId: String(req.user.id), operatorRole: req.user.role
        } });
        return res.status(200).json(result);
    } catch (error) {
        console.error("MONITOR_DELETE_PREVIEW_ERROR", { requestId: req.requestId, code: error.code, message: error.message });
        return res.status(error.status || 500).json({ success: false, code: error.code || "MONITOR_DELETE_ERROR", message: error.status ? error.message : "No se pudo preparar el borrado.", requestId: req.requestId });
    }
};
export const deleteMonitorEvents = async (req, res) => {
    try {
        const result = await callPerfectFlow("/monitor/events", { method: "DELETE", body: {
            clientId: String(process.env.BACKOFFICE_CLIENT_ID || ""), planId: req.body?.planId, confirm: req.body?.confirm,
            operator: req.user.username, operatorId: String(req.user.id), operatorRole: req.user.role
        } });
        return res.status(200).json(result);
    } catch (error) {
        console.error("MONITOR_DELETE_ERROR", { requestId: req.requestId, code: error.code, message: error.message });
        return res.status(error.status || 500).json({ success: false, code: error.code || "MONITOR_DELETE_ERROR", message: error.status ? error.message : "No se pudo borrar el historial.", requestId: req.requestId });
    }
};
