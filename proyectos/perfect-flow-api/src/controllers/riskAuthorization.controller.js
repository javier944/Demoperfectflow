import RiskAuthorization from "../models/RiskAuthorization.js";
import { inTransaction } from "../utils/mongoTransaction.js";
import { prepareRiskLock, acquireRiskLock, refreshRiskDecision } from "../services/risk/withdrawalRisk.service.js";
import { revokeRiskAuthorization } from "../services/risk/riskAuthorization.service.js";

/** Revoca una excepción específica, sin cambiar retiros aprobados ni borrar evidencia. */
export const revokeCustomerRiskAuthorization = async (req, res) => {
    try {
        if (!["admin", "superadmin"].includes(req.body?.operatorRole) || !req.body?.operatorId) return res.status(403).json({ success: false, code: "ADMIN_REQUIRED", message: "Solo un administrador del comercio puede revocar una autorización." });
        const clientId = req.backofficeClientId;
        if (!/^[a-f0-9]{64}$/.test(req.params.id || "")) return res.status(400).json({ success: false, code: "INVALID_AUTHORIZATION", message: "Referencia de autorización inválida." });
        const original = await RiskAuthorization.findOne({ clientId, id: req.params.id }).select("websiteUsernameId").lean();
        if (!original) return res.status(404).json({ success: false, code: "AUTHORIZATION_NOT_FOUND", message: "Autorización no encontrada." });
        await prepareRiskLock(clientId, original.websiteUsernameId);
        const data = await inTransaction(async session => {
            await acquireRiskLock(clientId, original.websiteUsernameId, session);
            return revokeRiskAuthorization(clientId, req.params.id, { userId: req.body.operatorId, username: req.body.operator, role: req.body.operatorRole }, req.body.reason, session);
        });
        return res.status(200).json({ success: true, code: "RISK_AUTHORIZATION_REVOKED", data, requestId: req.requestId });
    } catch (error) {
        console.error("RISK_AUTHORIZATION_REVOKE_ERROR", { requestId: req.requestId, code: error.code, message: error.message });
        return res.status(error.status || 500).json({ success: false, code: error.code || "INTERNAL_ERROR", message: error.status ? error.message : "No fue posible revocar la autorización.", requestId: req.requestId });
    }
};

/** Solo actualiza el cálculo, no aprueba la cuenta ni ejecuta un pago. */
export const refreshCustomerWithdrawalRisk = async (req, res) => {
    try {
        if (!["admin", "superadmin", "moderator"].includes(req.body?.operatorRole) || !req.body?.operatorId) return res.status(403).json({ success: false, code: "REVIEW_ROLE_REQUIRED", message: "Tu rol no permite actualizar esta revisión." });
        const data = await refreshRiskDecision(req.backofficeClientId, req.params.sessionId, { username: req.body.operator, userId: req.body.operatorId, role: req.body.operatorRole });
        return res.status(200).json({ success: true, code: "RISK_EVALUATION_REFRESHED", data, requestId: req.requestId });
    } catch (error) {
        console.error("RISK_REFRESH_ERROR", { requestId: req.requestId, code: error.code, message: error.message });
        return res.status(error.status || 500).json({ success: false, code: error.code || "INTERNAL_ERROR", message: error.status ? error.message : "No se pudo actualizar la evaluación." });
    }
};
