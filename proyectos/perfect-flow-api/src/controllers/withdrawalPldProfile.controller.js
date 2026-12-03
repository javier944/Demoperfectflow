import { recordWithdrawalPldProfile } from "../services/pldWithdrawalProfile.service.js";

export async function completeWithdrawalPldProfile(req, res) {
    try {
        const portal = req.withdrawalPldPortal;
        // Un formulario combinado puede repetir datos idénticos si falló otro paso.
        if (!portal?.state.required ||
            portal.state.pending.some(step => ["identity", "domicile", "domicile_review", "merchant_contact_required"].includes(step)))
            throw Object.assign(new Error("Completa los pasos anteriores del expediente."), { status: 409, code: "PLD_PROFILE_STAGE_REQUIRED" });
        const { session } = portal;
        const data = await recordWithdrawalPldProfile({ owner: { clientId: session.clientId, websiteUsernameId: session.websiteUsernameId },
            session, body: req.body || {}, requestId: req.requestId });
        return res.status(200).json({ success: true, code: "OK", data, requestId: req.requestId, source: "perfect-flow" });
    } catch (error) {
        if (!error.status) console.error("PLD_PROFILE_RECORD_ERROR", { requestId: req.requestId, type: error.name });
        return res.status(error.status || 500).json({ success: false, code: error.status ? error.code : "PLD_OPERATION_ERROR", data: null,
            message: error.status ? error.message : "No fue posible conservar tus datos.", requestId: req.requestId, source: "perfect-flow" });
    }
}