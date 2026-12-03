import { createHmac, timingSafeEqual } from "node:crypto";
import VerificamexWebhook from "../models/VerificamexWebhook.js";
import ProviderBillingAttempt from "../models/ProviderBillingAttempt.js";

const fail = (status, code, message) => Object.assign(new Error(message), { status, code });

/** Standard Webhooks: verificar exactamente los bytes recibidos antes de interpretar JSON. */
export function verifySignedVerificamexEvent(body, headers, secret = process.env.VERIFICAMEX_WEBHOOK_SECRET, now = Date.now()) {
    if (typeof secret !== "string" || !/^whsec_[A-Za-z0-9+/]+={0,2}$/.test(secret)) {
        throw fail(503, "VERIFICAMEX_WEBHOOK_NOT_CONFIGURED", "La firma de Verificamex no está configurada.");
    }
    const key = Buffer.from(secret.slice(6), "base64");
    if (!key.length) throw fail(503, "VERIFICAMEX_WEBHOOK_NOT_CONFIGURED", "La firma de Verificamex no está configurada.");
    const id = headers["webhook-id"];
    const timestamp = headers["webhook-timestamp"];
    const signatures = headers["webhook-signature"];
    if (!Buffer.isBuffer(body) || typeof id !== "string" || !/^[A-Za-z0-9._:-]{1,250}$/.test(id) ||
        typeof timestamp !== "string" || !/^\d{1,12}$/.test(timestamp) ||
        Math.abs(Math.floor(now / 1000) - Number(timestamp)) > 300 ||
        typeof signatures !== "string" || signatures.length > 2048) {
        throw fail(401, "VERIFICAMEX_WEBHOOK_INVALID", "No se pudo verificar la notificación.");
    }
    const expected = createHmac("sha256", key).update(id + "." + timestamp + ".").update(body).digest();
    const valid = signatures.split(/\s+/).some(signature => {
        if (!/^v1,[A-Za-z0-9+/]{43}=$/.test(signature)) return false;
        const received = Buffer.from(signature.slice(3), "base64");
        return received.length === expected.length && timingSafeEqual(received, expected);
    });
    if (!valid) throw fail(401, "VERIFICAMEX_WEBHOOK_INVALID", "No se pudo verificar la notificación.");
    let event;
    try { event = JSON.parse(body.toString("utf8")); }
    catch { throw fail(400, "VERIFICAMEX_WEBHOOK_INVALID_JSON", "Notificación inválida."); }
    return { event, eventId: id };
}

export function verifyVerificamexWebhook(body, headers, secret, now) {
    const { event, eventId: id } = verifySignedVerificamexEvent(body, headers, secret, now);
    const data = event?.data || event;
    const trackingCode = data?.uuid || data?.trackingCode;
    if (data?.object && data.object !== "PennyTest" || typeof trackingCode !== "string" ||
        !/^[A-Za-z0-9._:-]{1,200}$/.test(trackingCode)) {
        throw fail(400, "VERIFICAMEX_WEBHOOK_INVALID_EVENT", "Notificación de Penny Test inválida.");
    }
    return { eventId: id, trackingCode };
}

/** El aviso autenticado acelera una consulta GET existente; no concede ninguna aprobación bancaria. */
export async function scheduleVerificamexWebhook(event, models = { VerificamexWebhook, ProviderBillingAttempt }) {
    const now = new Date();
    try {
        await models.VerificamexWebhook.updateOne({ eventId: event.eventId }, {
            $setOnInsert: { eventId: event.eventId, trackingCode: event.trackingCode, receivedAt: now }
        }, { upsert: true, runValidators: true });
    } catch (error) {
        if (error.code !== 11000) throw error;
    }
    const receipt = await models.VerificamexWebhook.findOne({ eventId: event.eventId }).lean();
    if (!receipt || receipt.trackingCode !== event.trackingCode || receipt.scheduledAt) return;
    const scheduled = await models.ProviderBillingAttempt.updateOne({
        bankProvider: "verificamex", trackingCode: event.trackingCode,
        orderAccepted: true, providerEvidenceAppliedAt: null
    }, { $min: { providerNextQueryAt: now } });
    if (scheduled.matchedCount) await models.VerificamexWebhook.updateOne({ eventId: event.eventId, scheduledAt: null }, { $set: { scheduledAt: now } });
}