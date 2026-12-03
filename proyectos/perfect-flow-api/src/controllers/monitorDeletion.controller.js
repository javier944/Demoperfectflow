import { prepareMonitorDeletion, executeMonitorDeletion } from "../services/monitorDeletion.service.js";

export const previewMonitorDeletion = async (req, res) => {
    try {
        const actor = { id: req.body?.operatorId, username: req.body?.operator, role: req.body?.operatorRole };
        const data = await prepareMonitorDeletion(req.backofficeClientId, req.body, actor, req.requestId);
        return res.status(200).json({ success: true, code: "MONITOR_DELETE_PREVIEW", data, requestId: req.requestId });
    } catch (error) {
        console.error("MONITOR_DELETE_PREVIEW_ERROR", { requestId: req.requestId, code: error.code, message: error.message });
        return res.status(error.status || 500).json({ success: false, code: error.code || "MONITOR_DELETE_ERROR", message: error.status ? error.message : "No se pudo preparar el borrado.", requestId: req.requestId });
    }
};
export const deleteMonitorEvents = async (req, res) => {
    try {
        const actor = { id: req.body?.operatorId, username: req.body?.operator, role: req.body?.operatorRole };
        const data = await executeMonitorDeletion(req.backofficeClientId, req.body, actor, req.requestId);
        return res.status(200).json({ success: true, code: "MONITOR_EVENTS_DELETED", data, requestId: req.requestId });
    } catch (error) {
        console.error("MONITOR_DELETE_ERROR", { requestId: req.requestId, code: error.code, message: error.message });
        return res.status(error.status || 500).json({ success: false, code: error.code || "MONITOR_DELETE_ERROR", message: error.status ? error.message : "No se pudo completar el borrado; no se autorizó una eliminación parcial.", requestId: req.requestId });
    }
};
