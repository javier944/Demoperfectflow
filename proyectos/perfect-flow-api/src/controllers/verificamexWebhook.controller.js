import { receivePldIdentityEvent } from "./pld.controller.js";
import { verifyVerificamexWebhook, verifySignedVerificamexEvent, scheduleVerificamexWebhook } from "../services/verificamexWebhook.service.js";

export const receiveVerificamexWebhook = async (req, res) => {
    try {
        const signed = verifySignedVerificamexEvent(req.body, req.headers);
        if (signed.event?.data?.object === "VerificationSession") await receivePldIdentityEvent(signed.event);
        else await scheduleVerificamexWebhook(verifyVerificamexWebhook(req.body, req.headers));
        return res.status(200).json({ success: true, code: "VERIFICAMEX_WEBHOOK_RECEIVED", requestId: req.requestId });
    } catch (error) {
        const status = error.status || 503;
        const code = error.status ? error.code : "VERIFICAMEX_WEBHOOK_UNAVAILABLE";
        return res.status(status).json({ success: false, code, message: status === 503 ? "No fue posible procesar la notificación." : error.message, requestId: req.requestId });
    }
};