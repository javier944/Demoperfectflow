import { Schema, model } from "mongoose";

/** Conserva solo la referencia autenticada, no los datos bancarios del webhook. */
const schema = new Schema({
    eventId: { type: String, required: true, unique: true },
    trackingCode: { type: String, required: true },
    receivedAt: { type: Date, required: true, expires: 604800 },
    scheduledAt: Date
}, { collection: "verificamexwebhooks", versionKey: false, strict: "throw" });

export default model("VerificamexWebhook", schema);